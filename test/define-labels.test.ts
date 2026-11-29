import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Octokit } from 'octokit';
import { parseLabelSpecs } from '../src/label-types.ts';
import type { LabelSpec } from '../src/label-types.ts';
import {
  defineLabels,
  planRepoLabelChanges,
  readGitHubToken,
  runDefineLabelsCli,
  validateOrgName,
} from '../src/define-labels.ts';

function makeStream() {
  let text = '';
  return { stream: { write: (chunk: string) => { text += chunk; } }, text: () => text };
}

interface RecordedRequest {
  method: string;
  url: string;
  body: unknown;
}

function makeMockOctokit({
  repoPages,
  labelsByRepo = {},
  onPost,
}: {
  repoPages: Array<Array<{ name: string; archived?: boolean; disabled?: boolean; fork?: boolean }>>;
  labelsByRepo?: Record<string, Array<{ name: string; color: string; description: string | null }>>;
  onPost?: (url: string, body: unknown) => Response | void;
}): { octokit: Octokit; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, body });

    const parsed = new URL(url);
    if (method === 'GET' && /^\/orgs\/[^/]+\/repos$/.test(parsed.pathname)) {
      const pageNum = Number(parsed.searchParams.get('page') ?? '1');
      const page = repoPages[pageNum - 1] ?? [];
      const headers: Record<string, string> = {};
      if (pageNum < repoPages.length) {
        const nextUrl = new URL(url);
        nextUrl.searchParams.set('page', String(pageNum + 1));
        headers.link = `<${nextUrl.toString()}>; rel="next"`;
      }
      return Response.json(page, { headers });
    }

    const labelsMatch = /^\/repos\/[^/]+\/([^/]+)\/labels$/.exec(parsed.pathname);
    if (method === 'GET' && labelsMatch) {
      return Response.json(labelsByRepo[labelsMatch[1]!] ?? []);
    }

    if (method === 'POST' && labelsMatch) {
      const override = onPost?.(url, body);
      return override ?? Response.json(body, { status: 201 });
    }

    if (method === 'PATCH' && /^\/repos\/[^/]+\/[^/]+\/labels\/.+$/.test(parsed.pathname)) {
      return Response.json({ name: body?.new_name ?? 'updated' });
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  return {
    octokit: new Octokit({ auth: 'test-token', request: { fetch: mockFetch } }),
    requests,
  };
}

describe('parseLabelSpecs', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid colors', () => {
    assert.equal(parseLabelSpecs([{ name: 'bug', color: '#ABC' }])[0]?.color, 'aabbcc');
    assert.equal(parseLabelSpecs([{ name: 'bug', color: 'FBA711' }])[0]?.color, 'fba711');
    assert.throws(() => parseLabelSpecs([{ name: 'bug', color: '#12345' }]), /Invalid hex color/);
    assert.throws(() => parseLabelSpecs([{ name: 'bug', color: 'zzzzzz' }]), /Invalid hex color/);
    assert.throws(() => parseLabelSpecs([{ name: 'bug', color: ' FBA711 ' }]), /Invalid hex color/);
  });

  it('parses label specs, normalizes null descriptions, deduplicates, and rejects conflicts', () => {
    const parsed = parseLabelSpecs([
      { name: 'bug', color: '#D73A4A', description: null },
      { name: 'bug', color: 'd73a4a', description: '' },
    ]);
    assert.deepEqual(parsed, [{ name: 'bug', color: 'd73a4a', description: '' }]);

    const badCases: Array<[unknown, RegExp]> = [
      [[], />=1/],
      [{}, /expected array/],
      [[{ name: '.', color: 'd73a4a' }], /must not be "\." or "\.\."/],
      [[{ name: '..', color: 'd73a4a' }], /must not be "\." or "\.\."/],
      [
        [
          { name: 'bug', color: 'd73a4a', description: 'a' },
          { name: 'bug', color: '000000', description: 'a' },
        ],
        /Conflicting definitions/,
      ],
    ];
    for (const [input, pattern] of badCases) {
      assert.throws(() => parseLabelSpecs(input), pattern);
    }
  });

  it('strips extra metadata properties and defaults omitted descriptions to empty string', () => {
    const parsed = parseLabelSpecs([
      {
        name: 'tracker',
        description: 'Tracked item',
        color: 'F9C9FF',
        extraField: 'ignored',
        oldnames: ['legacy'],
      },
      {
        name: 'editorial',
        color: 'f4f995',
        longdesc: 'Ignored long description',
      },
    ]);

    assert.deepEqual(parsed, [
      { name: 'tracker', color: 'f9c9ff', description: 'Tracked item' },
      { name: 'editorial', color: 'f4f995', description: '' },
    ]);
  });

  it("rejects label names over 50 chars and descriptions over GitHub's 100-char limit", () => {
    assert.throws(
      () => parseLabelSpecs([{ name: 'wontfix', color: 'f9d0c4', description: 'x'.repeat(101) }]),
      /100-character limit/,
    );
    assert.throws(
      () => parseLabelSpecs([{ name: 'a'.repeat(51), color: 'f9d0c4', description: '' }]),
      /50-character limit/,
    );
  });
});

describe('input validators & readGitHubToken', () => {
  it('validates org names and rejects traversal, slash, or whitespace characters', () => {
    assert.equal(validateOrgName('w3ctag'), 'w3ctag');
    assert.equal(validateOrgName('a'), 'a');
    for (const badOrg of ['', ' w3ctag ', '..', '.', 'foo/bar', '-leading', 'trailing-', 'double--hyphen', 'a'.repeat(40)]) {
      assert.throws(() => validateOrgName(badOrg), /Invalid GitHub organization name/);
    }
  });

  it('reads GITHUB_TOKEN and rejects missing or malformed tokens without leaking secrets', () => {
    assert.equal(readGitHubToken({ GITHUB_TOKEN: 'github-tok' }), 'github-tok');
    assert.throws(() => readGitHubToken({}), /GITHUB_TOKEN/);
    assert.throws(() => readGitHubToken({ GITHUB_TOKEN: '' }), /GITHUB_TOKEN/);

    for (const badToken of ['   ', 'secret-token\n', 'secret token', 'secret\x1b[31m']) {
      assert.throws(
        () => readGitHubToken({ GITHUB_TOKEN: badToken }),
        (err: Error) => {
          assert.match(err.message, /must not contain whitespace or control characters/);
          assert.equal(err.message.includes('secret'), false);
          return true;
        },
      );
    }
  });
});

describe('planRepoLabelChanges', () => {
  it('plans creates, case-insensitive updates, empty-description preservation, and ignores extra repo labels', () => {
    const desired: LabelSpec[] = [
      { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
      { name: 'agenda+', color: 'fba711', description: 'Add to agenda' },
      { name: 'triage', color: '006b75', description: '' },
      { name: 'needs-review', color: '1d76db', description: '' },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature' },
    ];
    const existing: LabelSpec[] = [
      { name: 'Bug', color: 'd73a4a', description: "Something isn't working" },
      { name: 'triage', color: '006b75', description: 'Repo-specific triage description' },
      { name: 'Needs-Review', color: 'ff0000', description: 'Repo review notes' },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature' },
      { name: 'custom-repo-only', color: 'cccccc', description: 'Keep untouched' },
    ];

    assert.deepEqual(planRepoLabelChanges(desired, existing), [
      {
        action: 'update',
        name: 'Bug',
        new_name: 'bug',
        color: 'd73a4a',
        description: "Something isn't working",
        diff: 'name: "Bug" -> "bug"',
      },
      {
        action: 'create',
        name: 'agenda+',
        color: 'fba711',
        description: 'Add to agenda',
      },
      {
        action: 'update',
        name: 'Needs-Review',
        new_name: 'needs-review',
        color: '1d76db',
        description: 'Repo review notes',
        diff: 'name: "Needs-Review" -> "needs-review", color: #ff0000 -> #1d76db',
      },
    ]);
  });

  it('omits new_name when casing already matches', () => {
    assert.deepEqual(
      planRepoLabelChanges(
        [{ name: 'bug', color: 'd73a4a', description: 'Updated description' }],
        [{ name: 'bug', color: 'd73a4a', description: '' }],
      ),
      [
        {
          action: 'update',
          name: 'bug',
          color: 'd73a4a',
          description: 'Updated description',
          diff: 'description: "" -> "Updated description"',
        },
      ],
    );
  });
});

describe('defineLabels', () => {
  const desiredLabels: LabelSpec[] = [
    { name: 'bug', color: 'd73a4a', description: 'Broken' },
    { name: 'triage', color: '006b75', description: '' },
  ];

  it('runs in dry-run mode by default, paginates, sorts targets, and skips archived/disabled/fork repos', async () => {
    const { octokit, requests } = makeMockOctokit({
      repoPages: [
        [{ name: 'beta' }, { name: 'disabled-repo', disabled: true }],
        [{ name: 'alpha' }, { name: 'archived-repo', archived: true }, { name: 'fork-repo', fork: true }],
      ],
      labelsByRepo: {
        alpha: [
          { name: 'bug', color: 'd73a4a', description: 'Broken' },
          { name: 'triage', color: '006b75', description: 'Keep me' },
        ],
        beta: [{ name: 'Bug', color: '111111', description: null }],
      },
    });

    const logs: string[] = [];
    await defineLabels({
      org: 'w3ctag',
      labels: desiredLabels,
      octokit,
      log: (line) => logs.push(line),
    });

    assert.equal(requests.filter((r) => r.method === 'POST' || r.method === 'PATCH').length, 0);
    assert.deepEqual(
      requests
        .filter((r) => r.method === 'GET' && r.url.includes('/labels'))
        .map((r) => new URL(r.url).pathname),
      ['/repos/w3ctag/alpha/labels', '/repos/w3ctag/beta/labels'],
    );
    const output = logs.join('\n');
    assert.match(output, /\[DRY RUN\] Syncing 2 label\(s\) across 2 repository\(ies\) in w3ctag \(3 skipped\)/);
    assert.match(output, /1 create\(s\) and 1 update\(s\) across 1 of 2 repository\(ies\) \(1 already in sync, 3 skipped\)\. Re-run with --apply/);
  });

  it('applies creates and updates with percent-encoded special label names when apply=true', async () => {
    const { octokit, requests } = makeMockOctokit({
      repoPages: [[{ name: 'beta' }]],
      labelsByRepo: {
        beta: [
          { name: 'agenda+', color: '111111', description: 'Old' },
          { name: 'Meeting: Atlantic', color: '111111', description: 'Old' },
          { name: 'area/frontend', color: '111111', description: 'Old' },
        ],
      },
    });

    await defineLabels({
      org: 'w3ctag',
      labels: [
        { name: 'agenda+', color: 'fba711', description: 'Add to agenda' },
        { name: 'Meeting: Atlantic', color: 'c2e0c6', description: 'Atlantic meeting' },
        { name: 'Area/Frontend', color: '1d76db', description: 'Frontend work' },
        { name: 'triage', color: '006b75', description: '' },
      ],
      octokit,
      apply: true,
    });

    assert.deepEqual(
      requests.filter((r) => r.method === 'POST'),
      [
        {
          method: 'POST',
          url: 'https://api.github.com/repos/w3ctag/beta/labels',
          body: { name: 'triage', color: '006b75', description: '' },
        },
      ],
    );
    assert.deepEqual(
      requests.filter((r) => r.method === 'PATCH').map((r) => ({ url: r.url, body: r.body })),
      [
        {
          url: 'https://api.github.com/repos/w3ctag/beta/labels/agenda%2B',
          body: { color: 'fba711', description: 'Add to agenda' },
        },
        {
          url: 'https://api.github.com/repos/w3ctag/beta/labels/Meeting%3A%20Atlantic',
          body: { color: 'c2e0c6', description: 'Atlantic meeting' },
        },
        {
          url: 'https://api.github.com/repos/w3ctag/beta/labels/area%2Ffrontend',
          body: { new_name: 'Area/Frontend', color: '1d76db', description: 'Frontend work' },
        },
      ],
    );
  });

  it('fails fast on the first repository API error with repo context', async () => {
    const { octokit, requests } = makeMockOctokit({
      repoPages: [[{ name: 'alpha' }, { name: 'beta' }]],
      labelsByRepo: { alpha: [], beta: [] },
      onPost: (url) => {
        if (url.includes('/alpha/')) {
          return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
        }
      },
    });

    await assert.rejects(
      () => defineLabels({ org: 'w3ctag', labels: desiredLabels, octokit, apply: true }),
      /Failed on w3ctag\/alpha: Resource not accessible/,
    );
    assert.equal(requests.some((r) => r.url.includes('/beta/')), false);
  });
});

describe('runDefineLabelsCli', () => {
  it('reads labels JSON from positional <labels-file> and passes GITHUB_TOKEN and --apply', async () => {
    const labelsJson = JSON.stringify([
      { name: 'bug', color: '#D73A4A', description: 'Something broke' },
    ]);
    const stdout = makeStream();
    const stderr = makeStream();
    const { octokit, requests } = makeMockOctokit({
      repoPages: [[{ name: 'spec' }]],
      labelsByRepo: { spec: [] },
    });
    let receivedToken = '';

    const code = await runDefineLabelsCli(['--org', 'w3ctag', '--apply', 'labels.json'], {
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { GITHUB_TOKEN: 'secret-token' },
      readFile: async (path) => {
        assert.equal(path, 'labels.json');
        return labelsJson;
      },
      createOctokit: (token) => {
        receivedToken = token;
        return octokit;
      },
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.equal(receivedToken, 'secret-token');
    assert.match(stdout.text(), /\+ create "bug"/);
    assert.deepEqual(
      requests.filter((r) => r.method === 'POST'),
      [
        {
          method: 'POST',
          url: 'https://api.github.com/repos/w3ctag/spec/labels',
          body: { name: 'bug', color: 'd73a4a', description: 'Something broke' },
        },
      ],
    );
  });

  it('rejects invalid CLI inputs, missing <labels-file>, and extra positionals', async () => {
    const cases: Array<{ argv: string[]; pattern: RegExp }> = [
      { argv: ['--org', '../evil', 'labels.json'], pattern: /Invalid GitHub organization name/ },
      { argv: ['--org', 'w3ctag'], pattern: /Expected a single <labels-file> argument, got 0/ },
      { argv: ['--org', 'w3ctag', 'labels.json', 'extra.json'], pattern: /Expected a single <labels-file> argument, got 2/ },
    ];

    for (const { argv, pattern } of cases) {
      const stdout = makeStream();
      const stderr = makeStream();
      const code = await runDefineLabelsCli(argv, {
        stdout: stdout.stream,
        stderr: stderr.stream,
        env: { GITHUB_TOKEN: 'secret-token' },
      });
      assert.equal(code, 1);
      assert.match(stderr.text(), pattern);
    }
  });
});
