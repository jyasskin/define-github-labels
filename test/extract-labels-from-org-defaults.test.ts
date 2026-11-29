import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { extractLabelsFromOrgDefaultsHtml, runExtractLabelsCli } from '../src/extract-labels-from-org-defaults.ts';

function makeStream() {
  let text = '';
  return { stream: { write: (chunk: string) => { text += chunk; } }, text: () => text };
}

function makeLabelFormHtml(opts: {
  id: string;
  name: string;
  color: string;
  description: string;
}): string {
  return `
    <form class="label-edit d-none js-update-label js-label-form" id="edit_user_label_${opts.id}" data-label-id="${opts.id}" method="post">
      <input type="text" name="label[name]" value="${opts.name}">
      <input type="text" name="label[description]" value="${opts.description}">
      <input type="text" name="label[color]" value="${opts.color}">
      <form class="d-inline js-delete-label" method="post"></form>
    </form>
  `;
}

function makeLabelsPage(count: string | number, ...forms: string[]): string {
  return `<span class="js-labels-count">${count}</span>\n${forms.join('\n')}`;
}

describe('extractLabelsFromOrgDefaultsHtml', () => {
  it('decodes HTML character references and replaces &#0; with U+FFFD', () => {
    const html = makeLabelsPage(
      2,
      makeLabelFormHtml({
        id: '1',
        name: 'bug -&gt; triage',
        color: '#ABC',
        description: 'A &amp; B &#x1F41B;',
      }),
      makeLabelFormHtml({
        id: '2',
        name: 'nul-replacement',
        color: '#0075ca',
        description: 'keep &#0; safe',
      }),
    );
    assert.deepEqual(extractLabelsFromOrgDefaultsHtml([{ source: 'entities.html', html }]), [
      { name: 'bug -> triage', color: 'aabbcc', description: 'A & B 🐛' },
      { name: 'nul-replacement', color: '0075ca', description: 'keep \ufffd safe' },
    ]);
  });

  it('parses the sanitized single-page GitHub settings fixture', async () => {
    const fixtureUrl = new URL('./fixtures/repository-defaults-single-page.html', import.meta.url);
    const html = await readFile(fixtureUrl, 'utf8');
    const labels = extractLabelsFromOrgDefaultsHtml([{ source: 'fixture.html', html }]);

    assert.deepEqual(
      labels.map((label) => label.name),
      ['agenda+', 'bug', 'Meeting: Atlantic', 'triage'],
    );
    assert.deepEqual(labels[0], {
      name: 'agenda+',
      color: 'fba711',
      description: 'Add this item to the agenda.',
    });
  });

  it('ignores .js-update-label forms and .js-labels-count inside <template> blocks', () => {
    const html = `
      <template>
        ${makeLabelsPage(77, makeLabelFormHtml({ id: '77', name: 'spoofed-template', color: '#000000', description: 'No' }))}
      </template>
      ${makeLabelsPage(1, makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Real label' }))}
    `;
    assert.deepEqual(extractLabelsFromOrgDefaultsHtml([{ source: 'page.html', html }]), [
      { name: 'bug', color: 'd73a4a', description: 'Real label' },
    ]);
  });

  it('deduplicates identical labels across paginated HTML pages', () => {
    const page1 = makeLabelsPage(
      2,
      makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' }),
    );
    const page2 = makeLabelsPage(
      2,
      makeLabelFormHtml({ id: '1', name: 'bug', color: '#D73A4A', description: 'Broken' }),
      makeLabelFormHtml({ id: '2', name: 'docs', color: '#0075ca', description: '' }),
    );
    assert.deepEqual(
      extractLabelsFromOrgDefaultsHtml([
        { source: 'page1.html', html: page1 },
        { source: 'page2.html', html: page2 },
      ]),
      [
        { name: 'bug', color: 'd73a4a', description: 'Broken' },
        { name: 'docs', color: '0075ca', description: '' },
      ],
    );
  });

  it('rejects missing pages, conflicts, 0 labels, and login-page HTML', () => {
    const bugForm = makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' });
    const cases: Array<{ pages: Array<{ source: string; html: string }>; pattern: RegExp }> = [
      { pages: [{ source: 'page1.html', html: makeLabelsPage(3, bugForm) }], pattern: /reports 3.*page=2/i },
      { pages: [{ source: 'large.html', html: makeLabelsPage('1,234', bugForm) }], pattern: /reports 1234/ },
      {
        pages: [
          { source: 'page1.html', html: makeLabelsPage(1, makeLabelFormHtml({ id: '1', name: 'Bug', color: '#d73a4a', description: 'Broken' })) },
          { source: 'page2.html', html: makeLabelsPage(1, bugForm) },
        ],
        pattern: /Conflicting definitions for label "bug"/,
      },
      {
        pages: [
          { source: 'page1.html', html: makeLabelsPage(2, bugForm) },
          { source: 'page2.html', html: makeLabelsPage(5, makeLabelFormHtml({ id: '2', name: 'docs', color: '#0075ca', description: 'Docs' })) },
        ],
        pattern: /Conflicting \.js-labels-count values across pages: 2 \(page1\.html\) vs 5 \(page2\.html\)/,
      },
      { pages: [{ source: 'empty.html', html: '<span class="js-labels-count">0</span>' }], pattern: /reports 0 default labels/ },
      {
        pages: [{ source: 'login.html', html: '<html><head><title>Sign in to GitHub</title></head><form action="/session"></form></html>' }],
        pattern: /GitHub sign-in page/,
      },
    ];

    for (const { pages, pattern } of cases) {
      assert.throws(() => extractLabelsFromOrgDefaultsHtml(pages), pattern);
    }
  });
});

describe('runExtractLabelsCli', () => {
  it('writes parsed JSON to stdout from input file paths', async () => {
    const html = makeLabelsPage(
      1,
      makeLabelFormHtml({ id: '1', name: 'bug', color: '#d73a4a', description: 'Broken' }),
    );
    const stdout = makeStream();
    const stderr = makeStream();

    const code = await runExtractLabelsCli(['page1.html'], {
      stdout: stdout.stream,
      stderr: stderr.stream,
      readFile: async (path) => {
        assert.equal(path, 'page1.html');
        return html;
      },
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.deepEqual(JSON.parse(stdout.text()), [
      { name: 'bug', color: 'd73a4a', description: 'Broken' },
    ]);
  });

  it('returns exit code 1 when no HTML input files are given', async () => {
    const stdout = makeStream();
    const stderr = makeStream();

    const code = await runExtractLabelsCli([], {
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.text(), /At least one HTML input file is required/);
  });
});
