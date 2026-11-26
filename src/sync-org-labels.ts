#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { Octokit } from 'octokit';
import { readTextFile, writeCliError } from './cli-utils.ts';
import type { WritableTextStream } from './cli-utils.ts';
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

export type PlannedLabelChange =
  | {
      action: 'create';
      name: string;
      color: string;
      description: string;
    }
  | {
      action: 'update';
      name: string;
      new_name?: string;
      color: string;
      description: string;
      diff: string;
    };

export interface RepoFilterResult {
  targets: RepoSummary[];
  skippedCount: number;
}

export interface SyncOrgLabelsOptions {
  org: string;
  labels: readonly LabelSpec[];
  octokit: Octokit;
  apply?: boolean;
  log?: (line: string) => void;
}

export interface SyncCliIO {
  stdout: WritableTextStream;
  stderr: WritableTextStream;
  env?: NodeJS.ProcessEnv;
  readFile?: (path: string) => Promise<string>;
  createOctokit?: (token: string) => Octokit;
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
 * path traversal segments or slash characters.
 */
export function validateOrgName(rawOrg: string): string {
  const trimmed = rawOrg.trim();
  if (!ORG_NAME_PATTERN.test(trimmed) || trimmed.includes('--')) {
    throw new Error(`Invalid GitHub organization name: ${JSON.stringify(rawOrg)}`);
  }
  return trimmed;
}

/**
 * Validates and trims a GitHub repository name so it cannot contain path
 * traversal segments or slash characters.
 */
export function validateRepoName(rawRepo: string, context?: string): string {
  const suffix = context ? ` (${context})` : '';
  const trimmed = rawRepo.trim();
  if (!REPO_NAME_PATTERN.test(trimmed) || DOT_ONLY_PATTERN.test(trimmed)) {
    throw new Error(`Invalid GitHub repository name${suffix}: ${JSON.stringify(rawRepo)}`);
  }
  return trimmed;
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
 * Selects target repositories, skipping archived, disabled, and forked repos,
 * and sorts targets by name.
 */
export function selectTargetRepos(repos: readonly RepoSummary[]): RepoFilterResult {
  const validatedRepos = repos
    .map((repo) => ({
      ...repo,
      name: validateRepoName(repo.name, 'organization repository list'),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));

  const targets: RepoSummary[] = [];
  let skippedCount = 0;

  for (const repo of validatedRepos) {
    if (repo.archived || repo.disabled || repo.fork) {
      skippedCount += 1;
      continue;
    }
    targets.push(repo);
  }

  return { targets, skippedCount };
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

    const diffParts: string[] = [];
    if (existing.name !== desired.name) {
      diffParts.push(`name: ${JSON.stringify(existing.name)} -> ${JSON.stringify(desired.name)}`);
    }
    if (existingColor !== desired.color) {
      diffParts.push(`color: #${existingColor} -> #${desired.color}`);
    }
    if (existingDescription !== targetDescription) {
      diffParts.push(
        `description: ${JSON.stringify(existingDescription)} -> ${JSON.stringify(targetDescription)}`,
      );
    }

    if (diffParts.length > 0) {
      changes.push({
        action: 'update',
        name: existing.name,
        ...(existing.name !== desired.name ? { new_name: desired.name } : {}),
        color: desired.color,
        description: targetDescription,
        diff: diffParts.join(', '),
      });
    }
  }

  return changes;
}

/**
 * Synchronizes `labels` across all targeted repositories in `org`.
 * Aborts immediately on the first GitHub API error.
 */
export async function syncOrgLabels(options: SyncOrgLabelsOptions): Promise<void> {
  const org = validateOrgName(options.org);
  const apply = options.apply ?? false;
  const log = options.log ?? (() => {});

  const allRepos = await options.octokit.paginate(options.octokit.rest.repos.listForOrg, {
    org,
    type: 'all',
    per_page: 100,
  });
  const { targets, skippedCount } = selectTargetRepos(allRepos);

  const prefix = apply ? '[APPLY]' : '[DRY RUN]';
  log(
    `${prefix} Syncing ${options.labels.length} default label(s) across ${targets.length} repository(ies) in ${org} (${skippedCount} skipped).`,
  );

  let reposWithChanges = 0;
  let reposInSync = 0;
  let labelCreates = 0;
  let labelUpdates = 0;

  for (const repo of targets) {
    try {
      const existingLabels = await options.octokit.paginate(
        options.octokit.rest.issues.listLabelsForRepo,
        {
          owner: org,
          repo: repo.name,
          per_page: 100,
        },
      );
      const changes = planRepoLabelChanges(options.labels, existingLabels);

      if (changes.length === 0) {
        reposInSync += 1;
        continue;
      }

      reposWithChanges += 1;
      log(`${org}/${repo.name}:`);
      for (const change of changes) {
        if (change.action === 'create') {
          log(
            `  + create ${JSON.stringify(change.name)} ` +
              `(color: #${change.color}, description: ${JSON.stringify(change.description)})`,
          );
          if (apply) {
            await options.octokit.rest.issues.createLabel({
              owner: org,
              repo: repo.name,
              name: change.name,
              color: change.color,
              description: change.description,
            });
          }
          labelCreates += 1;
        } else {
          log(`  ~ update ${JSON.stringify(change.name)} (${change.diff})`);
          if (apply) {
            const { action: _, diff: __, ...params } = change;
            await options.octokit.rest.issues.updateLabel({
              owner: org,
              repo: repo.name,
              ...params,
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

  const counts = `${labelCreates} create(s) and ${labelUpdates} update(s) across ${reposWithChanges} of ${targets.length} repository(ies) (${reposInSync} already in sync, ${skippedCount} skipped).`;
  log(
    apply
      ? `Applied ${counts}`
      : `Dry run complete: ${counts} Re-run with --apply to write changes.`,
  );
}

const HELP_TEXT = `Usage: sync-org-labels --org <org> --labels <file> [options]

Ensure all default labels from JSON input exist with matching casing, color,
and description across a GitHub organization's repositories.

Authenticates strictly via GH_TOKEN or GITHUB_TOKEN environment variables.

Options:
      --org <org>      Target GitHub organization (required)
  -l, --labels <file>  Path to labels JSON file (required)
      --apply          Write label changes to GitHub (default is dry-run)
  -h, --help           Show this help message
`;

/**
 * Runs the `sync-org-labels` CLI with injectable I/O for testing.
 */
export async function runSyncCli(
  argv: string[],
  io: SyncCliIO = {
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

    if (!values.org?.trim()) {
      throw new Error('Missing required --org <org> flag');
    }
    const org = validateOrgName(values.org);

    if (!values.labels?.trim()) {
      throw new Error('Missing required -l/--labels <file> flag');
    }

    const labelsJsonText = await readTextFile(values.labels, io.readFile);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(labelsJsonText);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid labels JSON input: ${detail}`);
    }
    const labels = parseLabelSpecs(parsedJson);

    const token = readGitHubToken(io.env ?? process.env);
    const octokit = (io.createOctokit ?? ((auth) => new Octokit({ auth })))(token);

    await syncOrgLabels({
      org,
      labels,
      octokit,
      apply: values.apply,
      log: (line) => io.stdout.write(`${line}\n`),
    });

    return 0;
  } catch (error: unknown) {
    return writeCliError(io.stderr, error);
  }
}

if (import.meta.main) {
  process.exitCode = await runSyncCli(process.argv.slice(2));
}
