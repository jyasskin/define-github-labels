#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { addOrVerifyLabelSpec, normalizeHexColor } from './label-types.ts';
import type { LabelSpec } from './label-types.ts';

export interface HtmlPageInput {
  source: string;
  html: string;
}

export interface ParseCliIO {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  readFile?: (path: string) => Promise<string>;
  writeFile?: (path: string, content: string) => Promise<void>;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: '\u00a0',
  quot: '"',
};

const ENTITY_PATTERN = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g;
const FORM_OPEN_PATTERN = /<form\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const FORM_CLOSE_PATTERN = /<\/form\s*>/i;
const INPUT_TAG_PATTERN = /<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const SPAN_OPEN_PATTERN = /<span\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const SPAN_CLOSE_PATTERN = /<\/span\s*>/i;
const ATTR_PATTERN = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Decodes common HTML named and numeric character references in a single pass
 * so doubly-escaped entities like `&amp;#39;` decode to `&#39;`, not `'`.
 */
export function decodeHtmlEntities(input: string): string {
  return input.replace(ENTITY_PATTERN, (fullMatch, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const codePoint = Number.parseInt(dec, 10);
      return isValidCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch;
    }
    if (hex !== undefined) {
      const codePoint = Number.parseInt(hex, 16);
      return isValidCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch;
    }
    if (named !== undefined) {
      const lower = named.toLowerCase();
      return Object.hasOwn(NAMED_ENTITIES, lower) ? (NAMED_ENTITIES[lower] ?? fullMatch) : fullMatch;
    }
    return fullMatch;
  });
}

function isValidCodePoint(codePoint: number): boolean {
  return (
    Number.isInteger(codePoint) &&
    codePoint >= 0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff)
  );
}

/**
 * Parses HTML attributes from an opening tag (or its raw attribute string)
 * regardless of attribute order or line breaks, decoding HTML entities.
 */
export function parseTagAttributes(openTagOrAttrs: string): Map<string, string> {
  const attrsSource = openTagOrAttrs
    .replace(/^<[a-zA-Z][^\s/>]*/, '')
    .replace(/\s*\/?>$/, '');
  const attrs = new Map<string, string>();

  for (const match of attrsSource.matchAll(ATTR_PATTERN)) {
    const rawName = match[1];
    if (!rawName) {
      continue;
    }
    const name = rawName.toLowerCase();
    if (attrs.has(name)) {
      continue;
    }
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(name, decodeHtmlEntities(rawValue));
  }

  return attrs;
}

function hasClassToken(attrs: Map<string, string>, token: string): boolean {
  const classAttr = attrs.get('class');
  if (!classAttr) {
    return false;
  }
  return classAttr.trim().split(/\s+/).includes(token);
}

function extractLabelsCount(html: string, source: string): number | undefined {
  let foundCount: number | undefined;

  for (const match of html.matchAll(SPAN_OPEN_PATTERN)) {
    const attrText = match[1] ?? '';
    const attrs = parseTagAttributes(attrText);
    if (!hasClassToken(attrs, 'js-labels-count')) {
      continue;
    }
    const contentStart = match.index + match[0].length;
    const rest = html.slice(contentStart);
    const closeMatch = SPAN_CLOSE_PATTERN.exec(rest);
    if (!closeMatch) {
      throw new Error(`Unclosed <span class="js-labels-count"> in ${source}`);
    }
    const innerHtml = rest.slice(0, closeMatch.index);
    const textContent = decodeHtmlEntities(innerHtml.replace(/<[^>]*>/g, '')).trim();
    if (!/^\d+$/.test(textContent)) {
      throw new Error(`Invalid .js-labels-count value ${JSON.stringify(textContent)} in ${source}`);
    }
    const parsed = Number.parseInt(textContent, 10);
    if (foundCount !== undefined && foundCount !== parsed) {
      throw new Error(
        `Conflicting .js-labels-count values (${foundCount} vs ${parsed}) within ${source}`,
      );
    }
    foundCount = parsed;
  }

  return foundCount;
}

function parseFormLabelSpec(formAttrs: Map<string, string>, formBody: string, source: string): LabelSpec {
  const formId = formAttrs.get('id') ?? formAttrs.get('data-label-id') ?? '<unknown>';
  const fieldValues = new Map<string, string>();

  for (const inputMatch of formBody.matchAll(INPUT_TAG_PATTERN)) {
    const inputAttrs = parseTagAttributes(inputMatch[0]);
    const inputName = inputAttrs.get('name');
    if (
      inputName === 'label[name]' ||
      inputName === 'label[description]' ||
      inputName === 'label[color]'
    ) {
      fieldValues.set(inputName, inputAttrs.get('value') ?? '');
    }
  }

  const rawName = fieldValues.get('label[name]');
  if (rawName === undefined) {
    throw new Error(`Label form ${formId} in ${source} is missing input[name="label[name]"]`);
  }
  const name = rawName.trim();
  if (name.length === 0) {
    throw new Error(`Label form ${formId} in ${source} has an empty label[name]`);
  }

  const rawColor = fieldValues.get('label[color]');
  if (rawColor === undefined) {
    throw new Error(
      `Label form ${formId} (${JSON.stringify(name)}) in ${source} is missing input[name="label[color]"]`,
    );
  }
  const color = normalizeHexColor(rawColor, `label ${JSON.stringify(name)} in ${source}`);
  const description = fieldValues.get('label[description]') ?? '';

  return { name, color, description };
}

/**
 * Extracts and validates GitHub organization default repository labels from one
 * or more saved `organizations/<org>/settings/repository-defaults` HTML pages.
 */
export function parseDefaultLabelsHtml(pages: readonly HtmlPageInput[]): LabelSpec[] {
  if (pages.length === 0) {
    throw new Error('At least one HTML input page is required');
  }

  const labels: LabelSpec[] = [];
  const seenByLowerName = new Map<string, LabelSpec>();
  let expectedCount: number | undefined;
  let expectedCountSource: string | undefined;

  for (const page of pages) {
    const pageCount = extractLabelsCount(page.html, page.source);
    if (pageCount !== undefined) {
      if (expectedCount !== undefined && expectedCount !== pageCount) {
        throw new Error(
          `Conflicting .js-labels-count values across pages: ${expectedCount} (${expectedCountSource}) vs ${pageCount} (${page.source})`,
        );
      }
      expectedCount = pageCount;
      expectedCountSource = page.source;
    }

    for (const formMatch of page.html.matchAll(FORM_OPEN_PATTERN)) {
      const formAttrs = parseTagAttributes(formMatch[1] ?? '');
      if (!hasClassToken(formAttrs, 'js-update-label')) {
        continue;
      }
      const contentStart = formMatch.index + formMatch[0].length;
      const rest = page.html.slice(contentStart);
      const closeMatch = FORM_CLOSE_PATTERN.exec(rest);
      if (!closeMatch) {
        const formId = formAttrs.get('id') ?? formAttrs.get('data-label-id') ?? '<unknown>';
        throw new Error(`Unclosed .js-update-label form ${formId} in ${page.source}`);
      }
      const formBody = rest.slice(0, closeMatch.index);
      const spec = parseFormLabelSpec(formAttrs, formBody, page.source);
      addOrVerifyLabelSpec(seenByLowerName, labels, spec, page.source);
    }
  }

  if (expectedCount === 0 && labels.length === 0) {
    throw new Error(
      `Page header (.js-labels-count) reports 0 default labels (${expectedCountSource}); refusing to continue with an empty label set`,
    );
  }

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
    const looksLikeLogin = pages.some(
      (page) => /action=["']\/session["']|<title>\s*Sign in to GitHub/i.test(page.html),
    );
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

    const readUtf8 = io.readFile ?? ((path: string) => readFile(path, 'utf8'));
    const writeUtf8 = io.writeFile ?? ((path: string, content: string) => writeFile(path, content, 'utf8'));

    const pages: HtmlPageInput[] = [];
    if (positionals.length === 0) {
      if (io.stdin.isTTY) {
        io.stderr.write(
          'Error: No HTML input files provided and stdin is a TTY.\n\n' + HELP_TEXT,
        );
        return 1;
      }
      pages.push({ source: 'stdin', html: await text(io.stdin) });
    } else {
      let readStdinAlready = false;
      for (const filePath of positionals) {
        if (filePath === '-') {
          if (readStdinAlready) {
            throw new Error("Cannot read stdin ('-') more than once");
          }
          readStdinAlready = true;
          pages.push({ source: 'stdin', html: await text(io.stdin) });
        } else {
          pages.push({ source: filePath, html: await readUtf8(filePath) });
        }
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
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`Error: ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runParseCli(process.argv.slice(2));
}
