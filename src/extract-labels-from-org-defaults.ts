#!/usr/bin/env node

import { readFile as fsReadFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { writeCliError } from './cli-utils.ts';
import type { CliIO } from './cli-utils.ts';
import { parseLabelSpecs } from './label-types.ts';
import type { LabelSpec } from './label-types.ts';

export interface HtmlPageInput {
  source: string;
  html: string;
}

function extractLabelsCount($: CheerioAPI, source: string): number | undefined {
  let foundCount: number | undefined;

  for (const el of $('.js-labels-count')) {
    const textContent = $(el).text().trim();
    if (!/^\d+(?:,\d+)*$/.test(textContent)) {
      throw new Error(
        `Invalid .js-labels-count value ${JSON.stringify(textContent)} in ${source}`,
      );
    }
    const parsed = Number.parseInt(textContent.replaceAll(',', ''), 10);
    if (foundCount !== undefined && foundCount !== parsed) {
      throw new Error(
        `Conflicting .js-labels-count values (${foundCount} vs ${parsed}) within ${source}`,
      );
    }
    foundCount = parsed;
  }

  return foundCount;
}

function parseLabelEditForm(
  $: CheerioAPI,
  formEl: Parameters<CheerioAPI>[0],
  source: string,
): { name: string; color: string; description: string } {
  const $form = $(formEl);
  const formId = $form.attr('id') ?? $form.attr('data-label-id') ?? '<unknown>';

  const $nameInput = $form.find('input[name="label[name]"]');
  if ($nameInput.length === 0) {
    throw new Error(`Label form ${formId} in ${source} is missing input[name="label[name]"]`);
  }
  const rawName = $nameInput.last().attr('value') ?? '';

  const $colorInput = $form.find('input[name="label[color]"]');
  if ($colorInput.length === 0) {
    throw new Error(
      `Label form ${formId} (${JSON.stringify(rawName)}) in ${source} is missing input[name="label[color]"]`,
    );
  }
  const rawColor = $colorInput.last().attr('value') ?? '';
  const rawDescription = $form.find('input[name="label[description]"]').last().attr('value') ?? '';

  return { name: rawName, color: rawColor, description: rawDescription };
}

/**
 * Extracts and validates GitHub organization default repository labels from one
 * or more saved `organizations/<org>/settings/repository-defaults` HTML pages.
 */
export function extractLabelsFromOrgDefaultsHtml(pages: readonly HtmlPageInput[]): LabelSpec[] {
  if (pages.length === 0) {
    throw new Error('At least one HTML input page is required');
  }

  const rawLabels: Array<{ name: string; color: string; description: string }> = [];
  let expectedCount: number | undefined;
  let expectedCountSource: string | undefined;
  let looksLikeLogin = false;

  for (const page of pages) {
    const $ = load(page.html);
    $('template').remove();

    if ($('form[action="/session"]').length > 0 || /sign in to github/i.test($('title').text())) {
      looksLikeLogin = true;
    }

    const pageCount = extractLabelsCount($, page.source);
    if (pageCount !== undefined) {
      if (expectedCount !== undefined && expectedCount !== pageCount) {
        throw new Error(
          `Conflicting .js-labels-count values across pages: ${expectedCount} (${expectedCountSource}) vs ${pageCount} (${page.source})`,
        );
      }
      expectedCount = pageCount;
      expectedCountSource = page.source;
    }

    for (const formEl of $('form.js-update-label')) {
      rawLabels.push(parseLabelEditForm($, formEl, page.source));
    }
  }

  if (rawLabels.length === 0) {
    if (expectedCount === 0) {
      throw new Error(
        `Page header (.js-labels-count) reports 0 default labels (${expectedCountSource}); refusing to continue with an empty label set`,
      );
    }
    const hint = looksLikeLogin
      ? ' (the HTML looks like a GitHub sign-in page; save the settings page while logged in as an organization owner)'
      : '';
    throw new Error(
      `No default label edit forms (.js-update-label) found in input HTML${hint}`,
    );
  }

  const labels = parseLabelSpecs(rawLabels);

  if (expectedCount !== undefined && labels.length !== expectedCount) {
    if (labels.length < expectedCount) {
      throw new Error(
        `Parsed ${labels.length} unique default label(s), but page header (.js-labels-count) reports ${expectedCount}. ` +
          'If the organization has multiple pages of default labels, save and pass all pages (e.g., ?page=1, ?page=2, ...).',
      );
    }
    throw new Error(
      `Parsed ${labels.length} unique default label(s), which exceeds the ${expectedCount} reported by .js-labels-count (${expectedCountSource})`,
    );
  }

  return labels;
}

const HELP_TEXT = `Usage: extract-labels-from-github-org-defaults [options] <html-file> [html-file ...]

Parse one or more saved GitHub organization settings/repository-defaults HTML
pages and write a normalized JSON array of { name, color, description } objects
to stdout.

Options:
  -h, --help  Show this help message
`;

/**
 * Runs the `extract-labels-from-org-defaults` CLI with injectable I/O for testing.
 */
export async function runExtractLabelsCli(
  argv: string[],
  {
    stdout = process.stdout,
    stderr = process.stderr,
    readFile = (path) => fsReadFile(path, 'utf8'),
  }: Partial<CliIO> = {},
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
      },
    });

    if (values.help) {
      stdout.write(HELP_TEXT);
      return 0;
    }

    if (positionals.length === 0) {
      throw new Error('At least one HTML input file is required.\n\n' + HELP_TEXT);
    }

    const pages: HtmlPageInput[] = [];

    for (const filePath of positionals) {
      const html = await readFile(filePath);
      pages.push({ source: filePath, html });
    }

    const labels = extractLabelsFromOrgDefaultsHtml(pages);
    const jsonOutput = `${JSON.stringify(labels, null, 2)}\n`;

    stdout.write(jsonOutput);
    return 0;
  } catch (error: unknown) {
    return writeCliError(stderr, error);
  }
}

if (import.meta.main) {
  process.exitCode = await runExtractLabelsCli(process.argv.slice(2));
}
