#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import type { Octokit } from 'octokit';
import { validateLabelSpecs } from './label-types.ts';
import type { LabelSpec } from './label-types.ts';

export interface RepoSummary {
  name: string;
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
}

export interface RepoLabel {
  name: string;
  color: string;
  description: string | null;
}

export interface CreateLabelParams {
  owner: string;
  repo: string;
  name: string;
  color: string;
  description: string;
}

export interface UpdateLabelParams {
  owner: string;
  repo: string;
  name: string;
  new_name?: string;
  color: string;
  description: string;
}

export interface GitHubLabelClient {
  listOrgRepos(org: string): Promise<RepoSummary[]>;
  listRepoLabels(owner: string, repo: string): Promise<RepoLabel[]>;
  createLabel(params: CreateLabelParams): Promise<void>;
  updateLabel(params: UpdateLabelParams): Promise<void>;
}

export type PlannedLabelChange =
  | {
      action: 'create';
      name: string;
      color: string;
      description: string;
    }
  | {
      action: 'update';
      currentName: string;
      newName?: string;
      color: string;
      description: string;
      existingColor: string;
      existingDescription: string;
    };

export interface SkippedRepo {
  name: string;
  reason: string;
}

export interface RepoFilterOptions {
  org: string;
  includeForks?: boolean;
  repos?: readonly string[];
  excludeRepos?: readonly string[];
  warn?: (message: string) => void;
}

export interface RepoFilterResult {
  targets: RepoSummary[];
  skipped: SkippedRepo[];
}

export interface SyncOrgLabelsOptions {
  org: string;
  labels: readonly LabelSpec[];
  client: GitHubLabelClient;
  apply?: boolean;
  includeForks?: boolean;
  repos?: readonly string[];
  excludeRepos?: readonly string[];
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

export interface SyncSummary {
  org: string;
  apply: boolean;
  reposTargeted: number;
  reposChanged: number;
  reposUnchanged: number;
  reposSkipped: number;
  /** Number of labels created (or planned to be created in dry-run mode). */
  labelsCreated: number;
  /** Number of labels updated (or planned to be updated in dry-run mode). */
  labelsUpdated: number;
}

export interface SyncCliIO {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  env?: NodeJS.ProcessEnv;
  readFile?: (path: string) => Promise<string>;
  createClient?: (token: string, apiUrl?: string) => Promise<GitHubLabelClient>;
}

/**
 * Resolves a GitHub API token exclusively from `GH_TOKEN` or `GITHUB_TOKEN`.
 */
export function resolveGitHubToken(env: NodeJS.ProcessEnv = process.env): string {
  const token = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error(
      'Missing GitHub authentication token: set GH_TOKEN or GITHUB_TOKEN in the environment',
    );
  }
  return token;
}

/**
 * Adapts an `Octokit` instance to `GitHubLabelClient`.
 */
export function createOctokitLabelClient(octokit: Octokit): GitHubLabelClient {
  return {
    async listOrgRepos(org: string): Promise<RepoSummary[]> {
      const repos = await octokit.paginate(octokit.rest.repos.listForOrg, {
        org,
        type: 'all',
        per_page: 100,
      });
      return repos.map((repo) => ({
        name: repo.name,
        archived: repo.archived,
        disabled: repo.disabled,
        fork: repo.fork,
      }));
    },
    async listRepoLabels(owner: string, repo: string): Promise<RepoLabel[]> {
      const labels = await octokit.paginate(octokit.rest.issues.listLabelsForRepo, {
        owner,
        repo,
        per_page: 100,
      });
      return labels.map((label) => ({
        name: label.name,
        color: label.color,
        description: label.description,
      }));
    },
    async createLabel(params: CreateLabelParams): Promise<void> {
      await octokit.rest.issues.createLabel({
        owner: params.owner,
        repo: params.repo,
        name: params.name,
        color: params.color,
        description: params.description,
      });
    },
    async updateLabel(params: UpdateLabelParams): Promise<void> {
      await octokit.rest.issues.updateLabel({
        owner: params.owner,
        repo: params.repo,
        name: params.name,
        ...(params.new_name !== undefined ? { new_name: params.new_name } : {}),
        color: params.color,
        description: params.description,
      });
    },
  };
}

async function createDefaultOctokitClient(
  token: string,
  apiUrl?: string,
): Promise<GitHubLabelClient> {
  const { Octokit } = await import('octokit');
  const octokit = new Octokit({
    auth: token,
    ...(apiUrl ? { baseUrl: apiUrl } : {}),
  });
  return createOctokitLabelClient(octokit);
}

function normalizeRepoFlagValue(rawValue: string, org: string, flagName: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error(`${flagName} value must not be empty`);
  }
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex !== -1) {
    const owner = trimmed.slice(0, slashIndex);
    const repoName = trimmed.slice(slashIndex + 1);
    if (owner.toLowerCase() !== org.toLowerCase()) {
      throw new Error(
        `${flagName} ${JSON.stringify(rawValue)} does not match --org ${JSON.stringify(org)}`,
      );
    }
    if (!repoName || repoName.includes('/')) {
      throw new Error(`Invalid repository name in ${flagName}: ${JSON.stringify(rawValue)}`);
    }
    return repoName;
  }
  return trimmed;
}

/**
 * Filters an organization's repositories according to archived/disabled/fork
 * status and explicit `--repo` / `--exclude-repo` filters.
 */
export function filterOrgRepos(
  repos: readonly RepoSummary[],
  options: RepoFilterOptions,
): RepoFilterResult {
  const includeForks = options.includeForks ?? false;
  const warn = options.warn ?? (() => {});

  const requestedList = (options.repos ?? []).map((value) =>
    normalizeRepoFlagValue(value, options.org, '--repo'),
  );
  const requestedSet = new Set(requestedList.map((name) => name.toLowerCase()));

  const excludedSet = new Set(
    (options.excludeRepos ?? []).map((value) =>
      normalizeRepoFlagValue(value, options.org, '--exclude-repo').toLowerCase(),
    ),
  );

  const availableByLowerName = new Map<string, RepoSummary>();
  for (const repo of repos) {
    availableByLowerName.set(repo.name.toLowerCase(), repo);
  }

  for (const requested of requestedList) {
    if (!availableByLowerName.has(requested.toLowerCase())) {
      throw new Error(
        `Repository ${JSON.stringify(`${options.org}/${requested}`)} was not found in organization ${JSON.stringify(options.org)}`,
      );
    }
  }

  const sortedRepos = [...repos].sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name),
  );

  const targets: RepoSummary[] = [];
  const skipped: SkippedRepo[] = [];

  for (const repo of sortedRepos) {
    const lowerName = repo.name.toLowerCase();
    const explicitlyRequested = requestedSet.has(lowerName);

    if (requestedSet.size > 0 && !explicitlyRequested) {
      skipped.push({ name: repo.name, reason: 'not in --repo filter' });
      continue;
    }

    if (excludedSet.has(lowerName)) {
      skipped.push({ name: repo.name, reason: 'excluded by --exclude-repo' });
      continue;
    }

    if (repo.archived) {
      if (explicitlyRequested) {
        warn(`Warning: Skipping ${options.org}/${repo.name} because it is archived (read-only).`);
      }
      skipped.push({ name: repo.name, reason: 'archived' });
      continue;
    }

    if (repo.disabled) {
      if (explicitlyRequested) {
        warn(`Warning: Skipping ${options.org}/${repo.name} because it is disabled (read-only).`);
      }
      skipped.push({ name: repo.name, reason: 'disabled' });
      continue;
    }

    if (repo.fork && !includeForks) {
      if (explicitlyRequested) {
        warn(
          `Warning: Skipping ${options.org}/${repo.name} because it is a fork (pass --include-forks to target forks).`,
        );
      }
      skipped.push({ name: repo.name, reason: 'fork' });
      continue;
    }

    targets.push(repo);
  }

  return { targets, skipped };
}

/**
 * Computes the minimal creates/updates needed for a single repository to match
 * `desiredLabels` case-insensitively while preserving existing repo label
 * descriptions when the org default description is empty, and leaving extra
 * repo-specific labels untouched.
 */
export function planRepoLabelChanges(
  desiredLabels: readonly LabelSpec[],
  existingLabels: readonly RepoLabel[],
): PlannedLabelChange[] {
  const existingByLowerName = new Map<string, RepoLabel>();
  for (const existing of existingLabels) {
    existingByLowerName.set(existing.name.toLowerCase(), existing);
  }

  const changes: PlannedLabelChange[] = [];
  for (const desired of desiredLabels) {
    const existing = existingByLowerName.get(desired.name.toLowerCase());
    if (!existing) {
      changes.push({
        action: 'create',
        name: desired.name,
        color: desired.color,
        description: desired.description,
      });
      continue;
    }

    const existingColor = existing.color.replace(/^#/, '').toLowerCase();
    const existingDescription = existing.description ?? '';
    const targetDescription = desired.description === '' ? existingDescription : desired.description;

    const nameChanged = existing.name !== desired.name;
    const colorChanged = existingColor !== desired.color;
    const descriptionChanged = existingDescription !== targetDescription;

    if (nameChanged || colorChanged || descriptionChanged) {
      changes.push({
        action: 'update',
        currentName: existing.name,
        ...(nameChanged ? { newName: desired.name } : {}),
        color: desired.color,
        description: targetDescription,
        existingColor,
        existingDescription,
      });
    }
  }

  return changes;
}

function formatPlannedChange(change: PlannedLabelChange): string {
  if (change.action === 'create') {
    return (
      `  + create ${JSON.stringify(change.name)} ` +
      `(color: #${change.color}, description: ${JSON.stringify(change.description)})`
    );
  }

  const parts: string[] = [];
  if (change.newName !== undefined) {
    parts.push(`name: ${JSON.stringify(change.currentName)} -> ${JSON.stringify(change.newName)}`);
  }
  if (change.existingColor !== change.color) {
    parts.push(`color: #${change.existingColor} -> #${change.color}`);
  }
  if (change.existingDescription !== change.description) {
    parts.push(
      `description: ${JSON.stringify(change.existingDescription)} -> ${JSON.stringify(change.description)}`,
    );
  }

  return `  ~ update ${JSON.stringify(change.currentName)} (${parts.join(', ')})`;
}

/**
 * Synchronizes `labels` across all targeted repositories in `org`.
 * Aborts immediately on the first GitHub API error.
 */
export async function syncOrgLabels(options: SyncOrgLabelsOptions): Promise<SyncSummary> {
  const apply = options.apply ?? false;
  const log = options.log ?? (() => {});
  const warn = options.warn ?? (() => {});

  const allRepos = await options.client.listOrgRepos(options.org);
  const { targets, skipped } = filterOrgRepos(allRepos, {
    org: options.org,
    includeForks: options.includeForks,
    repos: options.repos,
    excludeRepos: options.excludeRepos,
    warn,
  });

  const prefix = apply ? '[APPLY]' : '[DRY RUN]';
  log(
    `${prefix} Syncing ${options.labels.length} default label(s) across ${targets.length} repository(ies) in ${options.org} (${skipped.length} skipped).`,
  );

  let reposChanged = 0;
  let reposUnchanged = 0;
  let labelsCreated = 0;
  let labelsUpdated = 0;

  for (const repo of targets) {
    const existingLabels = await options.client.listRepoLabels(options.org, repo.name);
    const changes = planRepoLabelChanges(options.labels, existingLabels);

    if (changes.length === 0) {
      reposUnchanged += 1;
      continue;
    }

    reposChanged += 1;
    log(`${options.org}/${repo.name}:`);
    for (const change of changes) {
      log(formatPlannedChange(change));
      if (change.action === 'create') {
        if (apply) {
          await options.client.createLabel({
            owner: options.org,
            repo: repo.name,
            name: change.name,
            color: change.color,
            description: change.description,
          });
        }
        labelsCreated += 1;
      } else {
        if (apply) {
          await options.client.updateLabel({
            owner: options.org,
            repo: repo.name,
            name: change.currentName,
            ...(change.newName !== undefined ? { new_name: change.newName } : {}),
            color: change.color,
            description: change.description,
          });
        }
        labelsUpdated += 1;
      }
    }
  }

  if (apply) {
    log(
      `Applied ${labelsCreated} create(s) and ${labelsUpdated} update(s) across ${reposChanged} of ${targets.length} repository(ies) (${reposUnchanged} already in sync, ${skipped.length} skipped).`,
    );
  } else {
    log(
      `Dry run complete: ${labelsCreated} create(s) and ${labelsUpdated} update(s) planned across ${reposChanged} of ${targets.length} repository(ies) (${reposUnchanged} already in sync, ${skipped.length} skipped). Re-run with --apply to write changes.`,
    );
  }

  return {
    org: options.org,
    apply,
    reposTargeted: targets.length,
    reposChanged,
    reposUnchanged,
    reposSkipped: skipped.length,
    labelsCreated,
    labelsUpdated,
  };
}

const HELP_TEXT = `Usage: sync-org-labels --org <org> [options]

Ensure all default labels from JSON input exist with matching casing, color,
and description across a GitHub organization's repositories.

Reads labels JSON from --labels <file> or from stdin if omitted (or '-').
Authenticates strictly via GH_TOKEN or GITHUB_TOKEN environment variables.

Options:
      --org <org>            Target GitHub organization (required)
  -l, --labels <file>        Path to labels JSON file (default: stdin, or '-')
      --apply                Write label changes to GitHub (default is dry-run)
  -n, --dry-run              Preview planned changes without writing (default)
      --include-forks        Also target forked repositories (skipped by default)
      --repo <name>          Only target this repository (repeatable; <name> or <org>/<name>)
      --exclude-repo <name>  Skip this repository (repeatable; <name> or <org>/<name>)
      --api-url <url>        Override GitHub REST API base URL (for GHES)
  -h, --help                 Show this help message
`;

/**
 * Runs the `sync-org-labels` CLI with injectable I/O for testing.
 */
export async function runSyncCli(
  argv: string[],
  io: SyncCliIO = {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  },
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        org: { type: 'string' },
        labels: { type: 'string', short: 'l' },
        apply: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', short: 'n', default: false },
        'include-forks': { type: 'boolean', default: false },
        repo: { type: 'string', multiple: true },
        'exclude-repo': { type: 'string', multiple: true },
        'api-url': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });

    if (values.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }

    if (positionals.length > 0) {
      throw new Error(`Unexpected positional argument(s): ${positionals.join(', ')}`);
    }

    const org = values.org?.trim();
    if (!org) {
      throw new Error('Missing required --org <org> flag');
    }

    if (values.apply && values['dry-run']) {
      throw new Error('Cannot specify both --apply and --dry-run');
    }

    const apiUrl = values['api-url']?.trim();
    if (values['api-url'] !== undefined && !apiUrl) {
      throw new Error('--api-url must not be empty');
    }
    if (apiUrl) {
      new URL(apiUrl);
    }

    const readUtf8 = io.readFile ?? ((path: string) => readFile(path, 'utf8'));
    let labelsJsonText: string;
    if (values.labels === undefined || values.labels === '-') {
      if (values.labels === undefined && io.stdin.isTTY) {
        throw new Error('No --labels file provided and stdin is a TTY');
      }
      labelsJsonText = await text(io.stdin);
    } else {
      labelsJsonText = await readUtf8(values.labels);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(labelsJsonText);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid labels JSON input: ${detail}`);
    }
    const labels = validateLabelSpecs(parsedJson);

    const token = resolveGitHubToken(io.env ?? process.env);
    const client = await (io.createClient ?? createDefaultOctokitClient)(token, apiUrl);

    await syncOrgLabels({
      org,
      labels,
      client,
      apply: values.apply,
      includeForks: values['include-forks'],
      repos: values.repo,
      excludeRepos: values['exclude-repo'],
      log: (line) => io.stdout.write(`${line}\n`),
      warn: (line) => io.stderr.write(`${line}\n`),
    });

    return 0;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`Error: ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runSyncCli(process.argv.slice(2));
}
