import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { containsControlChars } from '../src/cli-utils.ts';
import { normalizeLabelSpec, parseLabelSpecs } from '../src/label-types.ts';
import type { LabelSpec } from '../src/label-types.ts';
import {
  planRepoLabelChanges,
  readGitHubToken,
  runSyncCli,
  selectTargetRepos,
  syncOrgLabels,
  validateApiBaseUrl,
  validateOrgName,
  validateRepoName,
} from '../src/sync-org-labels.ts';
import type {
  CreateLabelParams,
  GitHubLabelClient,
  RepoLabel,
  RepoSummary,
  UpdateLabelParams,
} from '../src/sync-org-labels.ts';
import { makeMemoryBuffer } from '../test-helpers/memory-stream.ts';

class MockGitHubClient implements GitHubLabelClient {
  repos: RepoSummary[];
  labelsByRepo: Map<string, RepoLabel[]>;
  created: CreateLabelParams[] = [];
  updated: UpdateLabelParams[] = [];
  listedRepos: string[] = [];
  listRepoLabelsHook?: (owner: string, repo: string) => void;
  createLabelHook?: (params: CreateLabelParams) => void;
  updateLabelHook?: (params: UpdateLabelParams) => void;

  constructor(repos: RepoSummary[], labelsByRepo: Record<string, RepoLabel[]>) {
    this.repos = repos;
    this.labelsByRepo = new Map(Object.entries(labelsByRepo));
  }

  async listOrgRepos(_org: string): Promise<RepoSummary[]> {
    return this.repos;
  }

  async listRepoLabels(owner: string, repo: string): Promise<RepoLabel[]> {
    this.listedRepos.push(repo);
    this.listRepoLabelsHook?.(owner, repo);
    return this.labelsByRepo.get(repo) ?? [];
  }

  async createLabel(params: CreateLabelParams): Promise<void> {
    this.createLabelHook?.(params);
    this.created.push(params);
  }

  async updateLabel(params: UpdateLabelParams): Promise<void> {
    this.updateLabelHook?.(params);
    this.updated.push(params);
  }
}

describe('normalizeLabelSpec & parseLabelSpecs', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid colors', () => {
    assert.equal(normalizeLabelSpec({ name: 'bug', color: '#ABC' }).color, 'aabbcc');
    assert.equal(normalizeLabelSpec({ name: 'bug', color: '  FBA711 ' }).color, 'fba711');
    assert.throws(() => normalizeLabelSpec({ name: 'bug', color: '#12345' }), /Invalid hex color/);
    assert.throws(() => normalizeLabelSpec({ name: 'bug', color: 'zzzzzz' }), /Invalid hex color/);
  });

  it('parses label specs, normalizes null descriptions, deduplicates, and rejects conflicts and control chars', () => {
    const parsed = parseLabelSpecs([
      { name: ' bug ', color: '#D73A4A', description: null },
      { name: 'bug', color: 'd73a4a', description: '' },
    ]);
    assert.deepEqual(parsed, [{ name: 'bug', color: 'd73a4a', description: '' }]);

    assert.throws(() => parseLabelSpecs([]), /empty/);
    assert.throws(() => parseLabelSpecs({}), /array/);
    assert.throws(
      () => parseLabelSpecs([{ name: 'bug\n', color: 'd73a4a', description: 'a' }]),
      /empty|control/,
    );
    assert.throws(
      () => parseLabelSpecs([{ name: 'bug\u009b', color: 'd73a4a', description: 'a' }]),
      /control characters/,
    );
    assert.throws(
      () => parseLabelSpecs([{ name: 'bug', color: 'd73a4a', description: 'bad\x1b[31m' }]),
      /control characters/,
    );
    assert.throws(
      () =>
        parseLabelSpecs([
          { name: 'bug', color: 'd73a4a', description: 'a' },
          { name: 'bug', color: '000000', description: 'a' },
        ]),
      /Conflicting definitions/,
    );
  });

  it('strips extra metadata properties and defaults omitted descriptions to empty string', () => {
    const parsed = parseLabelSpecs([
      {
        name: 'i18n-tracker',
        groupname: 'Internationalization',
        longdesc: 'The Internationalization (i18n) Group may add this label...',
        description:
          'Group bringing to attention of Internationalization, or tracked by i18n but not needing response.',
        color: 'F9C9FF',
        symbol: '🌐',
        repo: 'w3c/i18n-activity',
        'repo-request': 'w3c/i18n-request',
        group: 'wg/i18n-core',
        excludeGroups: [32113, 72665],
      },
      {
        name: 'tag-tracker',
        groupname: 'TAG',
        longdesc: 'The Technical Architecture Group (TAG) may add this label...',
        description:
          'Group bringing to attention of the TAG, or tracked by the TAG but not needing response.',
        color: '7fff00',
        symbol: '🗼',
        repo: 'w3ctag/tracking-issues',
        'repo-request': 'w3ctag/design-reviews',
        group: 'other/tag',
        excludeGroups: [34270],
      },
      {
        name: 'editorial',
        longdesc:
          'The reported issue can be addressed with an editorial change. This tag could be combined with others (except <code>substantive</code>).',
        color: 'f4f995',
      },
      {
        name: 'Closed Rejected as Invalid',
        oldnames: ['invalid'],
        description: 'This issue or pull request was declared out of scope.',
        color: 'f9d0c4',
      },
    ]);

    assert.deepEqual(parsed, [
      {
        name: 'i18n-tracker',
        color: 'f9c9ff',
        description:
          'Group bringing to attention of Internationalization, or tracked by i18n but not needing response.',
      },
      {
        name: 'tag-tracker',
        color: '7fff00',
        description:
          'Group bringing to attention of the TAG, or tracked by the TAG but not needing response.',
      },
      {
        name: 'editorial',
        color: 'f4f995',
        description: '',
      },
      {
        name: 'Closed Rejected as Invalid',
        color: 'f9d0c4',
        description: 'This issue or pull request was declared out of scope.',
      },
    ]);
  });

  it("rejects label names over 50 chars and descriptions over GitHub's 100-char limit", () => {
    assert.throws(
      () =>
        parseLabelSpecs([
          {
            name: 'Closed Rejected as Wontfix',
            oldnames: ['wontfix'],
            description:
              "This issue won't get addressed. Best is to combine this one with others, such as <code>invalid</code>.",
            color: 'f9d0c4',
          },
        ]),
      /100-character limit/,
    );
    assert.throws(
      () => parseLabelSpecs([{ name: 'a'.repeat(51), color: 'f9d0c4', description: '' }]),
      /50-character limit/,
    );
  });
});

describe('input validators & readGitHubToken', () => {
  it('validates org names and rejects traversal or slash characters', () => {
    assert.equal(validateOrgName(' w3ctag '), 'w3ctag');
    assert.equal(validateOrgName('a'), 'a');
    assert.throws(() => validateOrgName('..'), /Invalid GitHub organization name/);
    assert.throws(() => validateOrgName('.'), /Invalid GitHub organization name/);
    assert.throws(() => validateOrgName('foo/bar'), /Invalid GitHub organization name/);
    assert.throws(() => validateOrgName('-leading'), /Invalid GitHub organization name/);
    assert.throws(() => validateOrgName('trailing-'), /Invalid GitHub organization name/);
    assert.throws(() => validateOrgName('double--hyphen'), /Invalid GitHub organization name/);
  });

  it('validates repo names and rejects traversal or slash characters', () => {
    assert.equal(validateRepoName(' .github '), '.github');
    assert.throws(() => validateRepoName('.'), /Invalid GitHub repository name/);
    assert.throws(() => validateRepoName('..'), /Invalid GitHub repository name/);
    assert.throws(() => validateRepoName('...'), /Invalid GitHub repository name/);
    assert.throws(() => validateRepoName('a/b'), /Invalid GitHub repository name/);
  });

  it('validates API base URLs, requiring https:// with no credentials, query, or hash, and strips trailing /', () => {
    assert.equal(
      validateApiBaseUrl('https://github.example.com/api/v3///'),
      'https://github.example.com/api/v3',
    );
    assert.throws(() => validateApiBaseUrl('not-a-url'), /Invalid API base URL/);
    assert.throws(() => validateApiBaseUrl('http://github.example.com/api/v3'), /only https:\/\//);
    assert.throws(() => validateApiBaseUrl('file:///etc/passwd'), /only https:\/\//);
    assert.throws(() => validateApiBaseUrl('https://user:pass@github.example.com/api/v3'), /credentials/);
    assert.throws(() => validateApiBaseUrl('https://github.example.com/api/v3?x=1'), /query strings/);
    assert.throws(() => validateApiBaseUrl('https://github.example.com/api/v3#frag'), /fragments/);
  });

  it('prefers GH_TOKEN over GITHUB_TOKEN and rejects missing or malformed tokens without leaking secrets', () => {
    assert.equal(readGitHubToken({ GH_TOKEN: 'gh-tok', GITHUB_TOKEN: 'github-tok' }), 'gh-tok');
    assert.equal(readGitHubToken({ GITHUB_TOKEN: 'github-tok' }), 'github-tok');
    assert.throws(() => readGitHubToken({}), /GH_TOKEN or GITHUB_TOKEN/);
    assert.throws(() => readGitHubToken({ GH_TOKEN: '   ' }), /GH_TOKEN or GITHUB_TOKEN/);

    for (const badToken of ['secret-token\n', 'secret token', 'secret\x1b[31m']) {
      assert.throws(
        () => readGitHubToken({ GH_TOKEN: badToken }),
        (err: Error) => {
          assert.match(err.message, /must not contain whitespace or control characters/);
          assert.equal(err.message.includes('secret'), false);
          return true;
        },
      );
    }
  });
});

describe('selectTargetRepos', () => {
  const repoWithoutIssues = {
    name: 'repo-c-no-issues',
    archived: false,
    disabled: false,
    fork: false,
    has_issues: false,
  };
  const sampleRepos: RepoSummary[] = [
    { name: 'repo-b', archived: false, disabled: false, fork: false },
    { name: 'repo-archived', archived: true, disabled: false, fork: false },
    { name: 'repo-disabled', archived: false, disabled: true, fork: false },
    { name: 'repo-fork', archived: false, disabled: false, fork: true },
    { name: 'repo-a', archived: false, disabled: false, fork: false },
    repoWithoutIssues,
  ];

  it('skips archived, disabled, and fork repos by default (keeping repos with Issues disabled) and sorts targets', () => {
    const result = selectTargetRepos(sampleRepos, { org: 'w3ctag' });
    assert.deepEqual(
      result.targets.map((r) => r.name),
      ['repo-a', 'repo-b', 'repo-c-no-issues'],
    );
    assert.deepEqual(result.skipped, [
      { name: 'repo-archived', reason: 'archived' },
      { name: 'repo-disabled', reason: 'disabled' },
      { name: 'repo-fork', reason: 'fork' },
    ]);
  });

  it('includes forks with includeForks and respects repos / excludeRepos filters', () => {
    const warnings: string[] = [];
    const withForks = selectTargetRepos(sampleRepos, {
      org: 'w3ctag',
      includeForks: true,
      repos: ['w3ctag/repo-fork', 'repo-a', 'repo-b'],
      excludeRepos: ['w3ctag/repo-b'],
      warn: (msg) => warnings.push(msg),
    });
    assert.deepEqual(
      withForks.targets.map((r) => r.name),
      ['repo-a', 'repo-fork'],
    );
    assert.deepEqual(warnings, []);
  });

  it('warns when an explicitly requested repo is archived, disabled, or a skipped fork', () => {
    const warnings: string[] = [];
    const result = selectTargetRepos(sampleRepos, {
      org: 'w3ctag',
      repos: ['repo-archived', 'repo-fork'],
      warn: (msg) => warnings.push(msg),
    });
    assert.deepEqual(result.targets, []);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0] ?? '', /archived/);
    assert.match(warnings[1] ?? '', /fork/);
  });

  it('fails fast on unknown repos, different orgs, or unsafe repo names from API responses', () => {
    assert.throws(
      () => selectTargetRepos(sampleRepos, { org: 'w3ctag', repos: ['nonexistent'] }),
      /not found in organization/,
    );
    assert.throws(
      () => selectTargetRepos(sampleRepos, { org: 'w3ctag', repos: ['other-org/repo-a'] }),
      /does not match organization/,
    );
    assert.throws(
      () => selectTargetRepos([{ name: '../evil' }], { org: 'w3ctag' }),
      /Invalid GitHub repository name/,
    );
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
    const existing: RepoLabel[] = [
      { name: 'Bug', color: 'D73A4A', description: "Something isn't working" },
      { name: 'triage', color: '006B75', description: 'Repo-specific triage description' },
      { name: 'Needs-Review', color: 'ff0000', description: 'Repo review notes' },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature' },
      { name: 'custom-repo-only', color: 'cccccc', description: 'Keep untouched' },
    ];

    const changes = planRepoLabelChanges(desired, existing);
    assert.deepEqual(changes, [
      {
        action: 'update',
        currentName: 'Bug',
        newName: 'bug',
        color: 'd73a4a',
        description: "Something isn't working",
        existingColor: 'd73a4a',
        existingDescription: "Something isn't working",
      },
      {
        action: 'create',
        name: 'agenda+',
        color: 'fba711',
        description: 'Add to agenda',
      },
      {
        action: 'update',
        currentName: 'Needs-Review',
        newName: 'needs-review',
        color: '1d76db',
        description: 'Repo review notes',
        existingColor: 'ff0000',
        existingDescription: 'Repo review notes',
      },
    ]);
  });

  it('omits newName when casing already matches', () => {
    const changes = planRepoLabelChanges(
      [{ name: 'bug', color: 'd73a4a', description: 'Updated description' }],
      [{ name: 'bug', color: 'd73a4a', description: null }],
    );
    assert.deepEqual(changes, [
      {
        action: 'update',
        currentName: 'bug',
        color: 'd73a4a',
        description: 'Updated description',
        existingColor: 'd73a4a',
        existingDescription: '',
      },
    ]);
  });
});

describe('syncOrgLabels & terminal sanitization', () => {
  const desiredLabels: LabelSpec[] = [
    { name: 'bug', color: 'd73a4a', description: 'Broken' },
    { name: 'triage', color: '006b75', description: '' },
  ];

  it('runs in dry-run mode by default without mutating GitHub', async () => {
    const client = new MockGitHubClient(
      [
        { name: 'alpha', archived: false, disabled: false, fork: false },
        { name: 'beta', archived: false, disabled: false, fork: false },
      ],
      {
        alpha: [{ name: 'bug', color: 'd73a4a', description: 'Broken' }, { name: 'triage', color: '006b75', description: 'Keep me' }],
        beta: [{ name: 'Bug', color: '111111', description: 'Old' }],
      },
    );

    const logs: string[] = [];
    const summary = await syncOrgLabels({
      org: 'w3ctag',
      labels: desiredLabels,
      client,
      log: (line) => logs.push(line),
    });

    assert.equal(summary.applied, false);
    assert.equal(summary.reposTargeted, 2);
    assert.equal(summary.reposWithChanges, 1);
    assert.equal(summary.reposInSync, 1);
    assert.equal(summary.labelCreates, 1);
    assert.equal(summary.labelUpdates, 1);
    assert.equal(client.created.length, 0);
    assert.equal(client.updated.length, 0);
    assert.match(logs.join('\n'), /\[DRY RUN\]/);
    assert.match(logs.join('\n'), /--apply/);
  });

  it('applies creates and updates when apply=true', async () => {
    const client = new MockGitHubClient(
      [{ name: 'beta', archived: false, disabled: false, fork: false }],
      {
        beta: [{ name: 'Bug', color: '111111', description: 'Old' }],
      },
    );

    const summary = await syncOrgLabels({
      org: 'w3ctag',
      labels: desiredLabels,
      client,
      apply: true,
    });

    assert.equal(summary.applied, true);
    assert.deepEqual(client.updated, [
      {
        owner: 'w3ctag',
        repo: 'beta',
        name: 'Bug',
        new_name: 'bug',
        color: 'd73a4a',
        description: 'Broken',
      },
    ]);
    assert.deepEqual(client.created, [
      {
        owner: 'w3ctag',
        repo: 'beta',
        name: 'triage',
        color: '006b75',
        description: '',
      },
    ]);
  });

  it('rejects control characters in remote repo labels eagerly', async () => {
    for (const badLabel of [
      { name: 'bug\x1b[31m', color: '111111', description: 'Old' },
      { name: 'bug', color: '111111\x1b[31m', description: 'Old' },
      { name: 'bug', color: '111111', description: 'Evil\u009b2Jdesc' },
    ]) {
      const client = new MockGitHubClient(
        [{ name: 'beta', archived: false, disabled: false, fork: false }],
        { beta: [badLabel] },
      );

      await assert.rejects(
        () =>
          syncOrgLabels({
            org: 'w3ctag',
            labels: [{ name: 'bug', color: 'd73a4a', description: 'Broken' }],
            client,
          }),
        /control characters/,
      );
    }
  });

  it('fails fast on the first repository API error with repo context', async () => {
    const client = new MockGitHubClient(
      [
        { name: 'alpha', archived: false, disabled: false, fork: false },
        { name: 'beta', archived: false, disabled: false, fork: false },
      ],
      {
        alpha: [],
        beta: [],
      },
    );
    client.createLabelHook = (params) => {
      if (params.repo === 'alpha') {
        throw new Error('403 Resource not accessible by integration');
      }
    };

    await assert.rejects(
      () =>
        syncOrgLabels({
          org: 'w3ctag',
          labels: desiredLabels,
          client,
          apply: true,
        }),
      /Failed on w3ctag\/alpha: 403 Resource not accessible/,
    );
    assert.deepEqual(client.listedRepos, ['alpha']);
  });
});

describe('runSyncCli', () => {
  it('reads labels JSON from stdin and uses GH_TOKEN', async () => {
    const labelsJson = JSON.stringify([
      { name: 'bug', color: '#D73A4A', description: 'Something broke' },
    ]);
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();
    const mockClient = new MockGitHubClient(
      [{ name: 'spec', archived: false, disabled: false, fork: false }],
      { spec: [] },
    );
    let receivedToken = '';

    const code = await runSyncCli(['--org', 'w3ctag', '--apply'], {
      stdin: Object.assign(Readable.from([labelsJson]), { isTTY: false }),
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { GH_TOKEN: 'secret-token' },
      createClient: async (token) => {
        receivedToken = token;
        return mockClient;
      },
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.equal(receivedToken, 'secret-token');
    assert.deepEqual(mockClient.created, [
      {
        owner: 'w3ctag',
        repo: 'spec',
        name: 'bug',
        color: 'd73a4a',
        description: 'Something broke',
      },
    ]);
  });

  it('reads labels JSON from --labels <file> and passes validated --api-url', async () => {
    const labelsJson = JSON.stringify([
      { name: 'docs', color: '0075ca', description: null },
    ]);
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();
    const mockClient = new MockGitHubClient(
      [{ name: 'spec', archived: false, disabled: false, fork: false }],
      { spec: [] },
    );
    let receivedApiUrl: string | undefined;

    const code = await runSyncCli(
      ['--org', 'w3ctag', '--labels', 'labels.json', '--api-url', 'https://github.example.com/api/v3/'],
      {
        stdin: Object.assign(Readable.from([]), { isTTY: true }),
        stdout: stdout.stream,
        stderr: stderr.stream,
        env: { GITHUB_TOKEN: 'ghs-token' },
        readFile: async (path) => {
          assert.equal(path, 'labels.json');
          return labelsJson;
        },
        createClient: async (_token, apiUrl) => {
          receivedApiUrl = apiUrl;
          return mockClient;
        },
      },
    );

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.equal(receivedApiUrl, 'https://github.example.com/api/v3');
    assert.equal(mockClient.created.length, 0);
    assert.match(stdout.text(), /\+ create "docs"/);
  });

  it('rejects insecure --api-url, invalid --org, and control characters in CLI inputs', async () => {
    const stdout = makeMemoryBuffer();
    const stderrHttp = makeMemoryBuffer();
    const codeHttp = await runSyncCli(['--org', 'w3ctag', '--api-url', 'http://insecure.example.com'], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderrHttp.stream,
      env: { GH_TOKEN: 'secret-token' },
    });
    assert.equal(codeHttp, 1);
    assert.match(stderrHttp.text(), /only https:\/\//);

    const stderrOrg = makeMemoryBuffer();
    const codeOrg = await runSyncCli(['--org', '../evil'], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderrOrg.stream,
      env: { GH_TOKEN: 'secret-token' },
    });
    assert.equal(codeOrg, 1);
    assert.match(stderrOrg.text(), /Invalid GitHub organization name/);

    const stderrArgCtrl = makeMemoryBuffer();
    const codeArgCtrl = await runSyncCli(['--org', 'w3ctag\x1b[31m'], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderrArgCtrl.stream,
      env: { GH_TOKEN: 'secret-token' },
    });
    assert.equal(codeArgCtrl, 1);
    assert.equal(containsControlChars(stderrArgCtrl.text().replaceAll('\n', '')), false);
    assert.match(stderrArgCtrl.text(), /control characters/);

    const stderrStdinCtrl = makeMemoryBuffer();
    const codeStdinCtrl = await runSyncCli(['--org', 'w3ctag'], {
      stdin: Object.assign(Readable.from(['[{"name":"bug","color":"d73a4a"}]\u009b']), {
        isTTY: false,
      }),
      stdout: stdout.stream,
      stderr: stderrStdinCtrl.stream,
      env: { GH_TOKEN: 'secret-token' },
    });
    assert.equal(codeStdinCtrl, 1);
    assert.equal(containsControlChars(stderrStdinCtrl.text().replaceAll('\n', '')), false);
    assert.match(stderrStdinCtrl.text(), /control characters/);
  });

  it('returns exit code 1 when both --apply and --dry-run are passed', async () => {
    const stdout = makeMemoryBuffer();
    const stderr = makeMemoryBuffer();
    const code = await runSyncCli(['--org', 'w3ctag', '--apply', '--dry-run'], {
      stdin: Object.assign(Readable.from([]), { isTTY: true }),
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { GH_TOKEN: 'secret-token' },
    });

    assert.equal(code, 1);
    assert.match(stderr.text(), /Cannot specify both --apply and --dry-run/);
  });
});
