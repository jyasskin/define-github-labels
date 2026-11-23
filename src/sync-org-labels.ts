#!/usr/bin/env node

import { parseArgs } from 'node:util';
import type { Octokit } from 'octokit';
import {
  readStdinOrFile,
  rejectControlChars,
  writeCliError,
} from './cli-utils.ts';
import type { CliReadableStream, WritableTextStream } from './cli-utils.ts';
import { parseLabelSpecs } from './label-types.ts';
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
  applied: boolean;
  reposTargeted: number;
  reposWithChanges: number;
  reposInSync: number;
  reposSkipped: number;
  labelCreates: number;
  labelUpdates: number;
}

export interface SyncCliIO {
  stdin: CliReadableStream;
  stdout: WritableTextStream;
  stderr: WritableTextStream;
  env?: NodeJS.ProcessEnv;
  readFile?: (path: string) => Promise<string>;
  createClient?: (token: string, apiUrl?: string) => Promise<GitHubLabelClient>;
}

// GitHub account and organization names are 1–39 ASCII alphanumeric characters
// or single hyphens, and cannot begin or end with a hyphen (consecutive hyphens
// are rejected in validateOrgName below):
// https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/iam-configuration-reference/username-considerations-for-external-authentication
const ORG_NAME_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;

// GitHub repository names are 1–100 characters of ASCII letters, digits, `.`,
// `-`, and `_`:
// https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository
// Reserved relative-path segments (`.` and `..`) and other dot-only names are
// rejected separately via DOT_ONLY_PATTERN in validateRepoName.
const REPO_NAME_PATTERN = /^[a-zA-Z0-9._-]{1,100}$/;
const DOT_ONLY_PATTERN = /^\.+$/;
const TOKEN_DISALLOWED_CHARS = /[\s\u0000-\u001f\u007f-\u009f]/;

/**
 * Validates and trims a GitHub organization login name so it cannot contain
 * path traversal segments, slashes, or control characters.
 */
export function validateOrgName(rawOrg: string): string {
  rejectControlChars(rawOrg, 'Invalid GitHub organization name');
  const trimmed = rawOrg.trim();
  if (!ORG_NAME_PATTERN.test(trimmed) || trimmed.includes('--')) {
    throw new Error(`Invalid GitHub organization name: ${JSON.stringify(rawOrg)}`);
  }
  return trimmed;
}

/**
 * Validates and trims a GitHub repository name so it cannot contain path
 * traversal segments, slashes, or control characters.
 */
export function validateRepoName(rawRepo: string, context?: string): string {
  const suffix = context ? ` (${context})` : '';
  rejectControlChars(rawRepo, `Invalid GitHub repository name${suffix}`);
  const trimmed = rawRepo.trim();
  if (!REPO_NAME_PATTERN.test(trimmed) || DOT_ONLY_PATTERN.test(trimmed)) {
    throw new Error(`Invalid GitHub repository name${suffix}: ${JSON.stringify(rawRepo)}`);
  }
  return trimmed;
}

/**
 * Validates a custom GitHub API base URL, requiring `https://` with no
 * embedded credentials, query string, or hash fragment, and strips trailing `/`.
 */
export function validateApiBaseUrl(rawUrl: string): string {
  rejectControlChars(rawUrl, 'Invalid API base URL');
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('API base URL must not be empty');
  }

  const parsed = URL.parse(trimmed);
  if (!parsed) {
    throw new Error(`Invalid API base URL: ${JSON.stringify(rawUrl)}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid API base URL ${JSON.stringify(rawUrl)}: only https:// URLs are allowed`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid API base URL: embedded credentials are not allowed');
  }
  if (parsed.search || parsed.hash) {
    throw new Error(
      `Invalid API base URL ${JSON.stringify(rawUrl)}: query strings and fragments are not allowed`,
    );
  }

  return trimmed.replace(/\/+$/, '');
}

/**
 * Reads a GitHub API token synchronously from `GH_TOKEN` or `GITHUB_TOKEN`,
 * rejecting missing tokens and tokens containing whitespace or control chars.
 */
export function readGitHubToken(env: NodeJS.ProcessEnv = process.env): string {
  const rawToken =
    env.GH_TOKEN !== undefined && env.GH_TOKEN.length > 0 ? env.GH_TOKEN : env.GITHUB_TOKEN;
  if (!rawToken || rawToken.trim().length === 0) {
    throw new Error(
      'Missing GitHub authentication token: set GH_TOKEN or GITHUB_TOKEN in the environment',
    );
  }
  if (TOKEN_DISALLOWED_CHARS.test(rawToken)) {
    throw new Error(
      'Invalid GitHub authentication token: token must not contain whitespace or control characters',
    );
  }
  return rawToken;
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
      await octokit.rest.issues.createLabel({ ...params });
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

function parseOrgRepoSelector(rawValue: string, org: string, selectorLabel: string): string {
  rejectControlChars(rawValue, selectorLabel);
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error(`${selectorLabel} value must not be empty`);
  }
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex !== -1) {
    const owner = trimmed.slice(0, slashIndex);
    const repoPart = trimmed.slice(slashIndex + 1);
    if (owner.toLowerCase() !== org.toLowerCase()) {
      throw new Error(
        `Repository selector ${JSON.stringify(rawValue)} in ${selectorLabel} does not match organization ${JSON.stringify(org)}`,
      );
    }
    return validateRepoName(repoPart, selectorLabel);
  }
  return validateRepoName(trimmed, selectorLabel);
}

/**
 * Selects target repositories in `org`, skipping archived/disabled repos,
 * forks (unless `includeForks` is true), and explicit include/exclude filters.
 */
export function selectTargetRepos(
  repos: readonly RepoSummary[],
  options: RepoFilterOptions,
): RepoFilterResult {
  const org = validateOrgName(options.org);
  const includeForks = options.includeForks ?? false;
  const warn = options.warn ?? (() => {});

  const validatedRepos = repos.map((repo) => ({
    ...repo,
    name: validateRepoName(repo.name, `organization ${org} repository list`),
  }));

  const requestedList = (options.repos ?? []).map((value) =>
    parseOrgRepoSelector(value, org, 'repo filter'),
  );
  const requestedSet = new Set(requestedList.map((name) => name.toLowerCase()));

  const excludedSet = new Set(
    (options.excludeRepos ?? []).map((value) =>
      parseOrgRepoSelector(value, org, 'exclude filter').toLowerCase(),
    ),
  );

  const availableLowerNames = new Set(validatedRepos.map((repo) => repo.name.toLowerCase()));
  for (const requested of requestedList) {
    if (!availableLowerNames.has(requested.toLowerCase())) {
      throw new Error(
        `Repository ${JSON.stringify(`${org}/${requested}`)} was not found in organization ${JSON.stringify(org)}`,
      );
    }
  }

  const sortedRepos = [...validatedRepos].sort((a, b) => a.name.localeCompare(b.name, 'en'));

  const targets: RepoSummary[] = [];
  const skipped: SkippedRepo[] = [];

  for (const repo of sortedRepos) {
    const lowerName = repo.name.toLowerCase();
    const explicitlyRequested = requestedSet.has(lowerName);

    if (requestedSet.size > 0 && !explicitlyRequested) {
      skipped.push({ name: repo.name, reason: 'not in repo filter' });
      continue;
    }

    if (excludedSet.has(lowerName)) {
      skipped.push({ name: repo.name, reason: 'excluded' });
      continue;
    }

    if (repo.archived) {
      if (explicitlyRequested) {
        warn(`Warning: Skipping ${org}/${repo.name} because it is archived (read-only).`);
      }
      skipped.push({ name: repo.name, reason: 'archived' });
      continue;
    }

    if (repo.disabled) {
      if (explicitlyRequested) {
        warn(`Warning: Skipping ${org}/${repo.name} because it is disabled (read-only).`);
      }
      skipped.push({ name: repo.name, reason: 'disabled' });
      continue;
    }

    if (repo.fork && !includeForks) {
      if (explicitlyRequested) {
        warn(
          `Warning: Skipping ${org}/${repo.name} because it is a fork (pass includeForks / --include-forks to target forks).`,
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
  for (const desired of desiredLabels) {
    rejectControlChars(desired.name, 'Desired label name');
    rejectControlChars(desired.color, 'Desired label color');
    rejectControlChars(desired.description, 'Desired label description');
  }

  const existingByLowerName = new Map<string, RepoLabel>();
  for (const existing of existingLabels) {
    rejectControlChars(existing.name, 'Existing repository label name');
    rejectControlChars(existing.color, 'Existing repository label color');
    rejectControlChars(existing.description ?? '', 'Existing repository label description');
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

function formatLabelChange(change: PlannedLabelChange): string {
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
  const org = validateOrgName(options.org);
  const apply = options.apply ?? false;
  const log = options.log ?? (() => {});
  const warn = options.warn ?? (() => {});

  const allRepos = await options.client.listOrgRepos(org);
  const { targets, skipped } = selectTargetRepos(allRepos, {
    org,
    includeForks: options.includeForks,
    repos: options.repos,
    excludeRepos: options.excludeRepos,
    warn,
  });

  const prefix = apply ? '[APPLY]' : '[DRY RUN]';
  log(
    `${prefix} Syncing ${options.labels.length} default label(s) across ${targets.length} repository(ies) in ${org} (${skipped.length} skipped).`,
  );

  let reposWithChanges = 0;
  let reposInSync = 0;
  let labelCreates = 0;
  let labelUpdates = 0;

  for (const repo of targets) {
    try {
      const existingLabels = await options.client.listRepoLabels(org, repo.name);
      const changes = planRepoLabelChanges(options.labels, existingLabels);

      if (changes.length === 0) {
        reposInSync += 1;
        continue;
      }

      reposWithChanges += 1;
      log(`${org}/${repo.name}:`);
      for (const change of changes) {
        log(formatLabelChange(change));
        if (change.action === 'create') {
          if (apply) {
            await options.client.createLabel({
              owner: org,
              repo: repo.name,
              name: change.name,
              color: change.color,
              description: change.description,
            });
          }
          labelCreates += 1;
        } else {
          if (apply) {
            await options.client.updateLabel({
              owner: org,
              repo: repo.name,
              name: change.currentName,
              ...(change.newName !== undefined ? { new_name: change.newName } : {}),
              color: change.color,
              description: change.description,
            });
          }
          labelUpdates += 1;
        }
      }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed on ${org}/${repo.name}: ${detail}`, { cause: error });
    }
  }

  if (apply) {
    log(
      `Applied ${labelCreates} create(s) and ${labelUpdates} update(s) across ${reposWithChanges} of ${targets.length} repository(ies) (${reposInSync} already in sync, ${skipped.length} skipped).`,
    );
  } else {
    log(
      `Dry run complete: ${labelCreates} create(s) and ${labelUpdates} update(s) planned across ${reposWithChanges} of ${targets.length} repository(ies) (${reposInSync} already in sync, ${skipped.length} skipped). Re-run with --apply to write changes.`,
    );
  }

  return {
    org,
    applied: apply,
    reposTargeted: targets.length,
    reposWithChanges,
    reposInSync,
    reposSkipped: skipped.length,
    labelCreates,
    labelUpdates,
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
      --api-url <url>        Override GitHub REST API base URL (https:// required)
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
    for (const arg of argv) {
      rejectControlChars(arg, 'CLI argument');
    }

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

    if (values.org === undefined || values.org.trim().length === 0) {
      throw new Error('Missing required --org <org> flag');
    }
    const org = validateOrgName(values.org);

    if (values.apply && values['dry-run']) {
      throw new Error('Cannot specify both --apply and --dry-run');
    }

    const apiUrl =
      values['api-url'] !== undefined ? validateApiBaseUrl(values['api-url']) : undefined;

    const labelsJsonText = await readStdinOrFile({
      filePath: values.labels,
      stdin: io.stdin,
      readUtf8: io.readFile,
      ttyErrorMessage: 'No --labels file provided and stdin is a TTY',
    });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(labelsJsonText);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid labels JSON input: ${detail}`);
    }
    const labels = parseLabelSpecs(parsedJson);

    const token = readGitHubToken(io.env ?? process.env);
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
    return writeCliError(io.stderr, error);
  }
}

if (import.meta.main) {
  process.exitCode = await runSyncCli(process.argv.slice(2));
}
