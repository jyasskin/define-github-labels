#!/usr/bin/env node

import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import {
  readStdinOrFile,
  rejectControlChars,
  rejectTextControlChars,
  writeCliError,
} from './cli-utils.ts';
import type { CliReadableStream, WritableTextStream } from './cli-utils.ts';
import { addUniqueLabelSpec, normalizeLabelSpec } from './label-types.ts';
import type { LabelSpec } from './label-types.ts';

export interface HtmlPageInput {
  source: string;
  html: string;
}

export interface ParseCliIO {
  stdin: CliReadableStream;
  stdout: WritableTextStream;
  stderr: WritableTextStream;
  readFile?: (path: string) => Promise<string>;
  writeFile?: (path: string, content: string) => Promise<void>;
}

function extractLabelsCount($: CheerioAPI, source: string): number | undefined {
  let foundCount: number | undefined;

  for (const el of $('.js-labels-count')) {
    const textContent = $(el).text().trim();
    rejectControlChars(textContent, `.js-labels-count in ${source}`);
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
): LabelSpec {
  const $form = $(formEl);
  const formId = $form.attr('id') ?? $form.attr('data-label-id') ?? '<unknown>';
  rejectControlChars(formId, `Label form id in ${source}`);

  const $nameInput = $form.find('input[name="label[name]"]');
  if ($nameInput.length === 0) {
    throw new Error(`Label form ${formId} in ${source} is missing input[name="label[name]"]`);
  }
  const rawName = $nameInput.last().attr('value') ?? '';
  rejectControlChars(rawName, `Label name in form ${formId} (${source})`);

  const $colorInput = $form.find('input[name="label[color]"]');
  if ($colorInput.length === 0) {
    throw new Error(
      `Label form ${formId} (${JSON.stringify(rawName)}) in ${source} is missing input[name="label[color]"]`,
    );
  }
  const rawColor = $colorInput.last().attr('value') ?? '';
  const rawDescription = $form.find('input[name="label[description]"]').last().attr('value') ?? '';

  return normalizeLabelSpec(
    {
      name: rawName,
      color: rawColor,
      description: rawDescription,
    },
    `label form ${formId} in ${source}`,
  );
}

/**
 * Extracts and validates GitHub organization default repository labels from one
 * or more saved `organizations/<org>/settings/repository-defaults` HTML pages.
 */
export function parseDefaultLabelsHtml(pages: readonly HtmlPageInput[]): LabelSpec[] {
  if (pages.length === 0) {
    throw new Error('At least one HTML input page is required');
  }

  const labelsByLowerName = new Map<string, LabelSpec>();
  let expectedCount: number | undefined;
  let expectedCountSource: string | undefined;
  let looksLikeLogin = false;

  for (const page of pages) {
    rejectControlChars(page.source, 'HTML page source');
    rejectTextControlChars(page.html, `HTML input (${page.source})`);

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
      const spec = parseLabelEditForm($, formEl, page.source);
      addUniqueLabelSpec(labelsByLowerName, spec, page.source);
    }
  }

  const labels = Array.from(labelsByLowerName.values());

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

  if (labels.length === 0) {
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

  return labels;
}

const HELP_TEXT = `Usage: parse-default-labels [options] [html-file ...]

Parse one or more saved GitHub organization settings/repository-defaults HTML
pages and output a normalized JSON array of { name, color, description } objects.

If no files are given (or '-' is passed), reads HTML from stdin.

Options:
  -o, --output <file>  Write JSON output to <file> instead of stdout
  -h, --help           Show this help message
`;

/**
 * Runs the `parse-default-labels` CLI with injectable I/O for testing.
 */
export async function runParseCli(
  argv: string[],
  io: ParseCliIO = {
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
        output: { type: 'string', short: 'o' },
        help: { type: 'boolean', short: 'h' },
      },
    });

    if (values.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }

    const writeUtf8 = io.writeFile ?? ((path: string, content: string) => writeFile(path, content, 'utf8'));
    const pages: HtmlPageInput[] = [];

    if (positionals.length === 0) {
      const html = await readStdinOrFile({
        filePath: undefined,
        stdin: io.stdin,
        readUtf8: io.readFile,
        ttyErrorMessage: 'No HTML input files provided and stdin is a TTY.\n\n' + HELP_TEXT,
      });
      pages.push({ source: 'stdin', html });
    } else {
      let readStdinAlready = false;
      for (const filePath of positionals) {
        if (filePath === '-') {
          if (readStdinAlready) {
            throw new Error("Cannot read stdin ('-') more than once");
          }
          readStdinAlready = true;
        }
        const html = await readStdinOrFile({
          filePath,
          stdin: io.stdin,
          readUtf8: io.readFile,
          ttyErrorMessage: 'No HTML input files provided and stdin is a TTY.\n\n' + HELP_TEXT,
        });
        pages.push({ source: filePath === '-' ? 'stdin' : filePath, html });
      }
    }

    const labels = parseDefaultLabelsHtml(pages);
    const jsonOutput = `${JSON.stringify(labels, null, 2)}\n`;

    if (values.output) {
      await writeUtf8(values.output, jsonOutput);
    } else {
      io.stdout.write(jsonOutput);
    }
    return 0;
  } catch (error: unknown) {
    return writeCliError(io.stderr, error);
  }
}

if (import.meta.main) {
  process.exitCode = await runParseCli(process.argv.slice(2));
}
