#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { Octokit } from 'octokit';
import * as z from 'zod';
import { readTextFile, writeCliError } from './cli-utils.ts';
import type { CliIO } from './cli-utils.ts';
import { LabelSpecSchema, parseLabelSpecs } from './label-types.ts';
import type { LabelSpec } from './label-types.ts';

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
      /** Set when normalizing case differences (e.g. `"Bug"` -> `"bug"`); omitted if casing already matches. */
      new_name?: string;
      color: string;
      description: string;
      /** Human-readable summary of changed fields for log output (e.g. `color: #ff0000 -> #d73a4a`), stripped before sending to GitHub. */
      diff: string;
    };

export interface SyncOrgLabelsOptions {
  org: string;
  labels: readonly LabelSpec[];
  octokit: Octokit;
  apply?: boolean;
  log?: (line: string) => void;
}

/**
 * Validates and trims a GitHub organization login name so it cannot contain
 * path traversal segments or slash characters.
 *
 * GitHub account and organization names are 1–39 ASCII alphanumeric characters
 * or single hyphens, and cannot begin or end with a hyphen:
 * https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/iam-configuration-reference/username-considerations-for-external-authentication
 */
export function validateOrgName(rawOrg: string): string {
  const trimmed = rawOrg.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 39 ||
    !/^[a-zA-Z0-9-]+$/.test(trimmed) ||
    trimmed.startsWith('-') ||
    trimmed.endsWith('-') ||
    trimmed.includes('--')
  ) {
    throw new Error(`Invalid GitHub organization name: ${JSON.stringify(rawOrg)}`);
  }
  return trimmed;
}

/**
 * Reads a GitHub API token synchronously from `GITHUB_TOKEN`,
 * rejecting missing tokens and tokens containing whitespace or control chars.
 */
export function readGitHubToken(env: NodeJS.ProcessEnv = process.env): string {
  const rawToken = env.GITHUB_TOKEN;
  if (!rawToken || rawToken.trim().length === 0) {
    throw new Error('Missing GitHub authentication token: set GITHUB_TOKEN in the environment');
  }
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(rawToken)) {
    throw new Error(
      'Invalid GitHub authentication token: token must not contain whitespace or control characters',
    );
  }
  return rawToken;
}

/**
 * Computes the minimal creates/updates needed for a single repository to match
 * `desiredLabels` case-insensitively while preserving existing repo label
 * descriptions when the org default description is empty, and leaving extra
 * repo-specific labels untouched.
 */
export function planRepoLabelChanges(
  desiredLabels: readonly LabelSpec[],
  existingLabels: readonly LabelSpec[],
): PlannedLabelChange[] {
  // JS has no built-in Unicode case-folding function (like Python's `casefold()`),
  // so use locale-independent `toLowerCase()` for case-insensitive Map keys.
  const existingByLowerName = new Map<string, LabelSpec>();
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

    const diffParts: string[] = [];
    if (existing.name !== desired.name) {
      diffParts.push(`name: ${JSON.stringify(existing.name)} -> ${JSON.stringify(desired.name)}`);
    }
    if (existing.color !== desired.color) {
      diffParts.push(`color: #${existing.color} -> #${desired.color}`);
    }
    const targetDescription = desired.description === '' ? existing.description : desired.description;
    if (existing.description !== targetDescription) {
      diffParts.push(
        `description: ${JSON.stringify(existing.description)} -> ${JSON.stringify(targetDescription)}`,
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
  // `repos.listForOrg` defaults to `sort: 'created'`, so sort alphabetically
  // for deterministic dry-run and apply output.
  const targets = allRepos
    .filter((repo) => !repo.archived && !repo.disabled && !repo.fork)
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const skippedCount = allRepos.length - targets.length;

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
      const rawExistingLabels = await options.octokit.paginate(
        options.octokit.rest.issues.listLabelsForRepo,
        {
          owner: org,
          repo: repo.name,
          per_page: 100,
        },
      );
      const existingLabels = z.array(LabelSpecSchema).parse(rawExistingLabels);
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
            const { name, new_name, color, description } = change;
            await options.octokit.rest.issues.updateLabel({
              owner: org,
              repo: repo.name,
              name,
              new_name,
              color,
              description,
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

Authenticates strictly via the GITHUB_TOKEN environment variable.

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
  {
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    readFile,
    createOctokit = (auth) => new Octokit({ auth }),
  }: Partial<CliIO & { env: NodeJS.ProcessEnv; createOctokit: (token: string) => Octokit }> = {},
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        org: { type: 'string' },
        labels: { type: 'string', short: 'l' },
        apply: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });

    if (values.help) {
      stdout.write(HELP_TEXT);
      return 0;
    }

    if (!values.org?.trim()) {
      throw new Error('Missing required --org <org> flag');
    }
    const org = validateOrgName(values.org);

    if (!values.labels?.trim()) {
      throw new Error('Missing required -l/--labels <file> flag');
    }

    const labelsJsonText = await readTextFile(values.labels, readFile);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(labelsJsonText);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid labels JSON input: ${detail}`);
    }
    const labels = parseLabelSpecs(parsedJson);

    const token = readGitHubToken(env);
    const octokit = createOctokit(token);

    await syncOrgLabels({
      org,
      labels,
      octokit,
      apply: values.apply,
      log: (line) => stdout.write(`${line}\n`),
    });

    return 0;
  } catch (error: unknown) {
    return writeCliError(stderr, error);
  }
}

if (import.meta.main) {
  process.exitCode = await runSyncCli(process.argv.slice(2));
}
