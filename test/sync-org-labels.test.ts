import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { normalizeHexColor, validateLabelSpecs } from '../src/label-types.ts';
import type { LabelSpec } from '../src/label-types.ts';
import {
  filterOrgRepos,
  planRepoLabelChanges,
  resolveGitHubToken,
  runSyncCli,
  syncOrgLabels,
} from '../src/sync-org-labels.ts';
import type {
  CreateLabelParams,
  GitHubLabelClient,
  RepoLabel,
  RepoSummary,
  UpdateLabelParams,
} from '../src/sync-org-labels.ts';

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

describe('normalizeHexColor & validateLabelSpecs', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid colors', () => {
    assert.equal(normalizeHexColor('#ABC'), 'aabbcc');
    assert.equal(normalizeHexColor('  FBA711 '), 'fba711');
    assert.throws(() => normalizeHexColor('#12345'), /Invalid hex color/);
    assert.throws(() => normalizeHexColor('zzzzzz'), /Invalid hex color/);
  });

  it('validates label specs, normalizes null descriptions, deduplicates, and rejects conflicts', () => {
    const validated = validateLabelSpecs([
      { name: ' bug ', color: '#D73A4A', description: null },
      { name: 'bug', color: 'd73a4a', description: '' },
    ]);
    assert.deepEqual(validated, [{ name: 'bug', color: 'd73a4a', description: '' }]);

    assert.throws(() => validateLabelSpecs([]), /empty/);
    assert.throws(() => validateLabelSpecs({}), /array/);
    assert.throws(
      () =>
        validateLabelSpecs([
          { name: 'bug', color: 'd73a4a', description: 'a' },
          { name: 'bug', color: '000000', description: 'a' },
        ]),
      /Conflicting definitions/,
    );
  });
});

describe('resolveGitHubToken', () => {
  it('prefers GH_TOKEN over GITHUB_TOKEN and rejects missing tokens', () => {
    assert.equal(resolveGitHubToken({ GH_TOKEN: 'gh-tok', GITHUB_TOKEN: 'github-tok' }), 'gh-tok');
    assert.equal(resolveGitHubToken({ GITHUB_TOKEN: 'github-tok' }), 'github-tok');
    assert.throws(() => resolveGitHubToken({}), /GH_TOKEN or GITHUB_TOKEN/);
  });
});

describe('filterOrgRepos', () => {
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
    const result = filterOrgRepos(sampleRepos, { org: 'w3ctag' });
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

  it('includes forks with --include-forks and respects --repo / --exclude-repo', () => {
    const warnings: string[] = [];
    const withForks = filterOrgRepos(sampleRepos, {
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

  it('warns when an explicitly requested --repo is archived, disabled, or a skipped fork', () => {
    const warnings: string[] = [];
    const result = filterOrgRepos(sampleRepos, {
      org: 'w3ctag',
      repos: ['repo-archived', 'repo-fork'],
      warn: (msg) => warnings.push(msg),
    });
    assert.deepEqual(result.targets, []);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0] ?? '', /archived/);
    assert.match(warnings[1] ?? '', /fork/);
  });

  it('fails fast when --repo names an unknown repository or different org', () => {
    assert.throws(
      () => filterOrgRepos(sampleRepos, { org: 'w3ctag', repos: ['nonexistent'] }),
      /not found in organization/,
    );
    assert.throws(
      () => filterOrgRepos(sampleRepos, { org: 'w3ctag', repos: ['other-org/repo-a'] }),
      /does not match --org/,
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

describe('syncOrgLabels', () => {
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

    assert.equal(summary.apply, false);
    assert.equal(summary.reposTargeted, 2);
    assert.equal(summary.reposChanged, 1);
    assert.equal(summary.reposUnchanged, 1);
    assert.equal(summary.labelsCreated, 1);
    assert.equal(summary.labelsUpdated, 1);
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

    assert.equal(summary.apply, true);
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

  it('fails fast on the first repository API error without continuing to subsequent repos', async () => {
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
      /403 Resource not accessible/,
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

  it('reads labels JSON from --labels <file> and passes --api-url', async () => {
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

    const code = await runSyncCli(['--org', 'w3ctag', '--labels', 'labels.json', '--api-url', 'https://github.example.com/api/v3'], {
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
    });

    assert.equal(code, 0);
    assert.equal(stderr.text(), '');
    assert.equal(receivedApiUrl, 'https://github.example.com/api/v3');
    assert.equal(mockClient.created.length, 0);
    assert.match(stdout.text(), /\+ create "docs"/);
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
