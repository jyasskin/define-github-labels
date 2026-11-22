import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import {
  decodeBasicHtmlEntities,
  parseDefaultLabelsHtml,
  parseOpeningTagAttributes,
  runParseCli,
} from '../src/parse-default-labels.ts';
import { makeMemoryBuffer } from '../test-helpers/memory-stream.ts';

function makeLabelFormHtml(opts: {
  id: string;
  name: string;
  color: string;
  description?: string;
  colorBeforeName?: boolean;
}): string {
  const colorAttr = opts.colorBeforeName
    ? `value="${opts.color}" name="label[color]"`
    : `name="label[color]" value="${opts.color}"`;
  const descInput =
    opts.description === undefined
      ? ''
      : `<input type="text" name="label[description]" value="${opts.description}">`;

  return `
    <form class="label-edit d-none js-update-label js-label-form" id="edit_user_label_${opts.id}" data-label-id="${opts.id}" method="post">
      <input type="text" name="label[name]" value="${opts.name}">
      ${descInput}
      <input type="text" ${colorAttr}>
      <!-- '"\` --></option></form><form class="d-inline js-delete-label" method="post"></form>
    </form>
  `;
}

describe('decodeBasicHtmlEntities', () => {
  it('decodes valid named, decimal, and hex entities in a single pass', () => {
    assert.equal(decodeBasicHtmlEntities('Something isn&#39;t working'), "Something isn't working");
    assert.equal(
      decodeBasicHtmlEntities('A &amp; B &lt; C &gt; D &quot;E&quot; &#x27;F&#x27;'),
      'A & B < C > D "E" \'F\'',
    );
    assert.equal(decodeBasicHtmlEntities('&AMP; &QUOT; &LT; &GT;'), '& " < >');
    assert.equal(decodeBasicHtmlEntities('&amp;#39;'), '&#39;');
    assert.equal(decodeBasicHtmlEntities('Emoji &#x1F41B;'), 'Emoji 🐛');
  });

  it('leaves NUL, C0/C1 control codes, and invalid-case entities undecoded', () => {
    assert.equal(decodeBasicHtmlEntities('&#0;'), '&#0;');
    assert.equal(decodeBasicHtmlEntities('&#27;[31m'), '&#27;[31m');
    assert.equal(decodeBasicHtmlEntities('&#x9b;31m'), '&#x9b;31m');
    assert.equal(decodeBasicHtmlEntities('&Amp; &APOS;'), '&Amp; &APOS;');
  });
});

describe('parseOpeningTagAttributes', () => {
  it('handles whitespace-padded multiline tags, order-independent attributes, and > inside quotes', () => {
    const attrs = parseOpeningTagAttributes(`
      <input
        required
        aria-describedby="label-1-color"
        value="a -> b &amp; c"
        name='label[description]'
        maxlength=100>
    `);
    assert.deepEqual(Object.fromEntries(attrs), {
      required: '',
      'aria-describedby': 'label-1-color',
      value: 'a -> b & c',
      name: 'label[description]',
      maxlength: '100',
    });
  });

  it('rejects non-tags and multi-tag strings', () => {
    assert.throws(() => parseOpeningTagAttributes('not a tag'), /single HTML opening tag/);
    assert.throws(() => parseOpeningTagAttributes('<div a="1"><span b="2">'), /single HTML opening tag/);
    assert.throws(() => parseOpeningTagAttributes('<input name="unclosed"'), /single HTML opening tag/);
  });
});

describe('parseDefaultLabelsHtml', () => {
  it('parses the sanitized single-page GitHub settings fixture', async () => {
    const fixtureUrl = new URL('./fixtures/repository-defaults-single-page.html', import.meta.url);
    const html = await readFile(fixtureUrl, 'utf8');
    const labels = parseDefaultLabelsHtml([{ source: 'fixture.html', html }]);

    assert.deepEqual(labels, [
      {
        name: 'agenda+',
        color: 'fba711',
        description: 'Add this item to the agenda.',
      },
      {
        name: 'bug',
        color: 'd73a4a',
        description: "Something isn't working",
      },
      {
        name: 'Meeting: Atlantic',
        color: 'aabbcc',
        description: 'A & B -> C',
      },
      {
        name: 'triage',
        color: '006b75',
        description: '',
      },
    ]);
  });

  it('extracts .js-labels-count even when wrapped inside another <span>', () => {
    const html = `
      <span class="outer-wrapper"><span class="Counter js-labels-count">1</span></span>
      ${makeLabelFormHtml({ id: '1', name: 'enhancement', color: '#a2eeef', description: 'New feature' })}
    `;
    const labels = parseDefaultLabelsHtml([{ source: 'wrapped.html', html }]);
    assert.deepEqual(labels, [
      { name: 'enhancement', color: 'a2eeef', description: 'New feature' },
    ]);
  });

  it('ignores .js-update-label forms and .js-labels-count inside comments and <script> blocks', () => {
    const html = `
      <!-- <span class="js-labels-count">99</span> -->
      <!-- ${makeLabelFormHtml({ id: '99', name: 'spoofed-comment', color: '#000000', description: 'No' })} -->
      <script type="application/json">
        {"html":"<span class=\\"js-labels-count\\">50</span><form class=\\"js-update-label\\"><input name=\\"label[name]\\" value=\\"spoofed-script\\"><input name=\\"label[color]\\" value=\\"#ffffff\\"></form>"}
      </script>
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Real label' })}
    `;
    const labels = parseDefaultLabelsHtml([{ source: 'page.html', html }]);
    assert.deepEqual(labels, [{ name: 'bug', color: 'd73a4a', description: 'Real label' }]);
  });

  it('deduplicates identical labels across paginated HTML pages', () => {
    const page1 = `
      <span class="js-labels-count">2</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    const page2 = `
      <span class="js-labels-count">2</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#D73A4A', description: 'Broken' })}
      ${makeLabelFormHtml({ id: '2', name: 'docs', color: '#0075ca', description: '' })}
    `;
    const labels = parseDefaultLabelsHtml([
      { source: 'page1.html', html: page1 },
      { source: 'page2.html', html: page2 },
    ]);
    assert.deepEqual(labels, [
      { name: 'bug', color: 'd73a4a', description: 'Broken' },
      { name: 'docs', color: '0075ca', description: '' },
    ]);
  });

  it('fails fast when paginated pages are missing relative to .js-labels-count (including comma-formatted counts)', () => {
    const page1 = `
      <span class="js-labels-count">3</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    assert.throws(
      () => parseDefaultLabelsHtml([{ source: 'page1.html', html: page1 }]),
      /reports 3.*page=2/i,
    );

    const largeOrg = `
      <span class="js-labels-count">1,234</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    assert.throws(
      () => parseDefaultLabelsHtml([{ source: 'large.html', html: largeOrg }]),
      /reports 1234/,
    );
  });

  it('rejects control characters in label names or descriptions', () => {
    const badName = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug\x1b[31m', color: '#d73a4a', description: 'Broken' })}
    `;
    assert.throws(() => parseDefaultLabelsHtml([{ source: 'bad-name.html', html: badName }]), /control characters/);

    const badDesc = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'line1&#10;line2' })}
    `;
    assert.throws(() => parseDefaultLabelsHtml([{ source: 'bad-desc.html', html: badDesc }]), /control characters/);
  });

  it('fails fast on conflicting label definitions across pages', () => {
    const page1 = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'Bug', color: '#d73a4a', description: 'Broken' })}
    `;
    const page2 = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    assert.throws(
      () =>
        parseDefaultLabelsHtml([
          { source: 'page1.html', html: page1 },
          { source: 'page2.html', html: page2 },
        ]),
      /Conflicting definitions for label "bug"/,
    );
  });

  it('fails fast on conflicting .js-labels-count values across pages', () => {
    const page1 = `
      <span class="js-labels-count">2</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    const page2 = `
      <span class="js-labels-count">5</span>
      ${makeLabelFormHtml({ id: '2', name: 'docs', color: '#0075ca', description: 'Docs' })}
    `;
    assert.throws(
      () =>
        parseDefaultLabelsHtml([
          { source: 'page1.html', html: page1 },
          { source: 'page2.html', html: page2 },
        ]),
      /Conflicting \.js-labels-count values across pages: 2 \(page1\.html\) vs 5 \(page2\.html\)/,
    );
  });

  it('fails on 0 labels and on login-page HTML', () => {
    assert.throws(
      () => parseDefaultLabelsHtml([{ source: 'empty.html', html: '<span class="js-labels-count">0</span>' }]),
      /reports 0 default labels/,
    );
    assert.throws(
      () =>
        parseDefaultLabelsHtml([
          {
            source: 'login.html',
            html: '<html><head><title>Sign in to GitHub</title></head><form action="/session"></form></html>',
          },
        ]),
      /GitHub sign-in page/,
    );
  });
});

describe('runParseCli', () => {
  it('writes parsed JSON to --output file from input file paths', async () => {
    const html = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken', colorBeforeName: true })}
    `;
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();
    const written = new Map<string, string>();

    const code = await runParseCli(['page1.html', '-o', 'labels.json'], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderr.stream,
      readFile: async (path) => {
        assert.equal(path, 'page1.html');
        return html;
      },
      writeFile: async (path, content) => {
        written.set(path, content);
      },
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.equal(stdout.text(), '');
    assert.deepEqual(JSON.parse(written.get('labels.json') ?? ''), [
      { name: 'bug', color: 'd73a4a', description: 'Broken' },
    ]);
  });

  it('reads HTML from stdin when no file arguments are provided', async () => {
    const html = `
      <span class="js-labels-count">1</span>
      ${makeLabelFormHtml({ id: '1', name: 'docs', color: '#0075ca', description: 'Documentation' })}
    `;
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();

    const code = await runParseCli([], {
      stdin: Object.assign(Readable.from([html]), { isTTY: false }),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.deepEqual(JSON.parse(stdout.text()), [
      { name: 'docs', color: '0075ca', description: 'Documentation' },
    ]);
  });

  it('returns exit code 1 when no files are given on a TTY', async () => {
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();

    const code = await runParseCli([], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.text(), /No HTML input files provided/);
  });
});
