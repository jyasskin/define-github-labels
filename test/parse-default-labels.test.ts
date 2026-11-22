import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import {
  decodeHtmlEntities,
  parseDefaultLabelsHtml,
  parseTagAttributes,
  runParseCli,
} from '../src/parse-default-labels.ts';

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

function makeMemoryBuffer(): { stream: { write(chunk: string): boolean }; text(): string } {
  let content = '';
  return {
    stream: {
      write(chunk: string) {
        content += chunk;
        return true;
      },
    },
    text() {
      return content;
    },
  };
}

describe('decodeHtmlEntities', () => {
  it('decodes named, decimal, and hex entities in a single pass', () => {
    assert.equal(decodeHtmlEntities('Something isn&#39;t working'), "Something isn't working");
    assert.equal(decodeHtmlEntities('A &amp; B &lt; C &gt; D &quot;E&quot; &#x27;F&#x27;'), 'A & B < C > D "E" \'F\'');
    assert.equal(decodeHtmlEntities('&amp;#39;'), '&#39;');
    assert.equal(decodeHtmlEntities('Emoji &#x1F41B;'), 'Emoji 🐛');
  });
});

describe('parseTagAttributes', () => {
  it('handles multiline tags, order-independent attributes, and > inside quotes', () => {
    const attrs = parseTagAttributes(`
      <input
        required
        aria-describedby="label-1-color"
        value="a -> b &amp; c"
        name='label[description]'
        maxlength=100>
    `);
    assert.equal(attrs.get('required'), '');
    assert.equal(attrs.get('value'), 'a -> b & c');
    assert.equal(attrs.get('name'), 'label[description]');
    assert.equal(attrs.get('maxlength'), '100');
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

  it('fails fast when paginated pages are missing relative to .js-labels-count', () => {
    const page1 = `
      <span class="js-labels-count">3</span>
      ${makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' })}
    `;
    assert.throws(
      () => parseDefaultLabelsHtml([{ source: 'page1.html', html: page1 }]),
      /reports 3.*page=2/i,
    );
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
