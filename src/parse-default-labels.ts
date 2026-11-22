#!/usr/bin/env node

import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { quoteForLog, readStdinOrFile, writeCliError } from './cli-utils.ts';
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

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  AMP: '&',
  GT: '>',
  LT: '<',
  NBSP: '\u00a0',
  QUOT: '"',
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: '\u00a0',
  quot: '"',
};

const ENTITY_PATTERN = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g;
const FORM_CLOSE_PATTERN = /<\/form\s*>/i;
const SPAN_CLOSE_PATTERN = /<\/span\s*>/i;

function isAsciiWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch: string): boolean {
  return isAsciiLetter(ch) || (ch >= '0' && ch <= '9') || ch === ':' || ch === '-';
}

function isAttrNameStart(ch: string): boolean {
  return isAsciiLetter(ch) || ch === '_' || ch === ':';
}

function isAttrNameChar(ch: string): boolean {
  return isAttrNameStart(ch) || (ch >= '0' && ch <= '9') || ch === '.' || ch === '-';
}

function isDecodableHtmlCodePoint(codePoint: number): boolean {
  if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
    return false;
  }
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
    return false;
  }
  if (codePoint < 0x20 && codePoint !== 0x09 && codePoint !== 0x0a && codePoint !== 0x0d) {
    return false;
  }
  if (codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f)) {
    return false;
  }
  return true;
}

/**
 * Decodes HTML numeric character references and core named entities
 * (`amp`, `apos`, `gt`, `lt`, `nbsp`, `quot`, plus HTML5 legacy uppercase
 * `AMP`, `GT`, `LT`, `NBSP`, `QUOT`) in a single pass.
 */
export function decodeBasicHtmlEntities(input: string): string {
  return input.replace(ENTITY_PATTERN, (fullMatch, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const codePoint = Number.parseInt(dec, 10);
      return isDecodableHtmlCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch;
    }
    if (hex !== undefined) {
      const codePoint = Number.parseInt(hex, 16);
      return isDecodableHtmlCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch;
    }
    if (named !== undefined) {
      return Object.hasOwn(NAMED_ENTITIES, named) ? (NAMED_ENTITIES[named] ?? fullMatch) : fullMatch;
    }
    return fullMatch;
  });
}

function findTagEnd(html: string, tagStart: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = tagStart + 1; i < html.length; i += 1) {
    const ch = html[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function matchRawTextTag(html: string, ltIndex: number): 'script' | 'style' | undefined {
  for (const tag of ['script', 'style'] as const) {
    const end = ltIndex + 1 + tag.length;
    if (html.slice(ltIndex + 1, end).toLowerCase() === tag) {
      if (end === html.length) {
        return tag;
      }
      const next = html[end]!;
      if (isAsciiWhitespace(next) || next === '>' || next === '/') {
        return tag;
      }
    }
  }
  return undefined;
}

function findRawTextCloseEnd(html: string, start: number, tagName: 'script' | 'style'): number {
  let pos = start;
  while (pos < html.length) {
    const closeStart = html.indexOf('</', pos);
    if (closeStart === -1) {
      return html.length;
    }
    const nameStart = closeStart + 2;
    const nameEnd = nameStart + tagName.length;
    if (html.slice(nameStart, nameEnd).toLowerCase() === tagName) {
      const boundary = nameEnd < html.length ? html[nameEnd]! : '';
      if (isAsciiWhitespace(boundary) || boundary === '>' || boundary === '/') {
        const gt = html.indexOf('>', nameEnd);
        return gt === -1 ? html.length : gt + 1;
      }
    }
    pos = closeStart + 2;
  }
  return html.length;
}

/**
 * Strips HTML comments (`<!-- ... -->`), `<script>`, and `<style>` blocks in a
 * single linear pass so comments or embedded JSON/JS cannot spoof markup tags.
 */
export function stripNonMarkupContent(html: string): string {
  const chunks: string[] = [];
  let lastKeep = 0;
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      break;
    }

    if (html.startsWith('<!--', lt)) {
      chunks.push(html.slice(lastKeep, lt));
      const closeIdx = html.indexOf('-->', lt + 4);
      i = closeIdx === -1 ? html.length : closeIdx + 3;
      lastKeep = i;
      continue;
    }

    const rawTag = matchRawTextTag(html, lt);
    if (rawTag !== undefined) {
      chunks.push(html.slice(lastKeep, lt));
      const openEnd = findTagEnd(html, lt);
      i = openEnd === -1 ? html.length : findRawTextCloseEnd(html, openEnd + 1, rawTag);
      lastKeep = i;
      continue;
    }

    i = lt + 1;
  }

  chunks.push(html.slice(lastKeep));
  return chunks.join('');
}

function parseAttributeSlice(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const len = source.length;
  let i = 0;

  while (i < len) {
    while (i < len && (isAsciiWhitespace(source[i]!) || source[i] === '/')) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    if (!isAttrNameStart(source[i]!)) {
      i += 1;
      continue;
    }

    const nameStart = i;
    i += 1;
    while (i < len && isAttrNameChar(source[i]!)) {
      i += 1;
    }
    const name = source.slice(nameStart, i).toLowerCase();

    while (i < len && isAsciiWhitespace(source[i]!)) {
      i += 1;
    }

    let rawValue = '';
    if (i < len && source[i] === '=') {
      i += 1;
      while (i < len && isAsciiWhitespace(source[i]!)) {
        i += 1;
      }
      if (i < len && (source[i] === '"' || source[i] === "'")) {
        const quote = source[i]!;
        i += 1;
        const valStart = i;
        while (i < len && source[i] !== quote) {
          i += 1;
        }
        rawValue = source.slice(valStart, i);
        if (i < len && source[i] === quote) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len) {
          const ch = source[i]!;
          if (
            isAsciiWhitespace(ch) ||
            ch === '"' ||
            ch === "'" ||
            ch === '=' ||
            ch === '<' ||
            ch === '>' ||
            ch === '`'
          ) {
            break;
          }
          i += 1;
        }
        rawValue = source.slice(valStart, i);
      }
    }

    if (!attrs.has(name)) {
      attrs.set(name, decodeBasicHtmlEntities(rawValue));
    }
  }

  return attrs;
}

/**
 * Parses HTML attributes from a single opening tag (such as `<input ...>`)
 * regardless of attribute order or line breaks, decoding basic HTML entities.
 */
export function parseOpeningTagAttributes(openTag: string): Map<string, string> {
  const trimmed = openTag.trim();
  if (!trimmed.startsWith('<') || trimmed.length < 3 || !isAsciiLetter(trimmed[1]!)) {
    throw new Error('Expected a single HTML opening tag');
  }

  let nameEnd = 2;
  while (nameEnd < trimmed.length && isTagNameChar(trimmed[nameEnd]!)) {
    nameEnd += 1;
  }
  if (nameEnd >= trimmed.length) {
    throw new Error('Expected a single HTML opening tag');
  }

  const boundary = trimmed[nameEnd]!;
  if (!isAsciiWhitespace(boundary) && boundary !== '/' && boundary !== '>') {
    throw new Error('Expected a single HTML opening tag');
  }

  const tagEnd = findTagEnd(trimmed, 0);
  if (tagEnd !== trimmed.length - 1) {
    throw new Error('Expected a single HTML opening tag');
  }

  let attrEnd = tagEnd;
  if (attrEnd > nameEnd && trimmed[attrEnd - 1] === '/') {
    attrEnd -= 1;
  }

  return parseAttributeSlice(trimmed.slice(nameEnd, attrEnd));
}

function findOpeningTags(
  html: string,
  targetTagName: string,
): Array<{ attrs: Map<string, string>; contentStart: number }> {
  const results: Array<{ attrs: Map<string, string>; contentStart: number }> = [];
  const targetLower = targetTagName.toLowerCase();
  let pos = 0;

  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      break;
    }

    if (lt + 1 < html.length && isAsciiLetter(html[lt + 1]!)) {
      let nameEnd = lt + 2;
      while (nameEnd < html.length && isTagNameChar(html[nameEnd]!)) {
        nameEnd += 1;
      }
      const boundary = nameEnd < html.length ? html[nameEnd]! : '';
      if (isAsciiWhitespace(boundary) || boundary === '/' || boundary === '>') {
        const tagEnd = findTagEnd(html, lt);
        if (tagEnd === -1) {
          break;
        }
        if (html.slice(lt + 1, nameEnd).toLowerCase() === targetLower) {
          results.push({
            attrs: parseAttributeSlice(html.slice(nameEnd, tagEnd)),
            contentStart: tagEnd + 1,
          });
        }
        pos = tagEnd + 1;
        continue;
      }
    }

    pos = lt + 1;
  }

  return results;
}

function hasClassToken(attrs: Map<string, string>, token: string): boolean {
  const classAttr = attrs.get('class');
  if (!classAttr) {
    return false;
  }
  return classAttr.trim().split(/\s+/).includes(token);
}

function extractLabelsCount(cleanedHtml: string, source: string): number | undefined {
  let foundCount: number | undefined;

  for (const tag of findOpeningTags(cleanedHtml, 'span')) {
    if (!hasClassToken(tag.attrs, 'js-labels-count')) {
      continue;
    }
    const rest = cleanedHtml.slice(tag.contentStart);
    const closeMatch = SPAN_CLOSE_PATTERN.exec(rest);
    if (!closeMatch) {
      throw new Error(`Unclosed <span class="js-labels-count"> in ${source}`);
    }
    const innerHtml = rest.slice(0, closeMatch.index);
    const textContent = decodeBasicHtmlEntities(innerHtml).trim();
    if (!/^\d+(?:,\d+)*$/.test(textContent)) {
      throw new Error(
        `Invalid .js-labels-count value ${quoteForLog(textContent)} in ${source}`,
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
  formAttrs: Map<string, string>,
  formBody: string,
  source: string,
): LabelSpec {
  const formId = formAttrs.get('id') ?? formAttrs.get('data-label-id') ?? '<unknown>';
  const fieldValues = new Map<string, string>();

  for (const inputTag of findOpeningTags(formBody, 'input')) {
    const inputName = inputTag.attrs.get('name');
    if (
      inputName === 'label[name]' ||
      inputName === 'label[description]' ||
      inputName === 'label[color]'
    ) {
      fieldValues.set(inputName, inputTag.attrs.get('value') ?? '');
    }
  }

  const rawName = fieldValues.get('label[name]');
  if (rawName === undefined) {
    throw new Error(`Label form ${formId} in ${source} is missing input[name="label[name]"]`);
  }

  const rawColor = fieldValues.get('label[color]');
  if (rawColor === undefined) {
    throw new Error(
      `Label form ${formId} (${quoteForLog(rawName)}) in ${source} is missing input[name="label[color]"]`,
    );
  }

  return normalizeLabelSpec(
    {
      name: rawName,
      color: rawColor,
      description: fieldValues.get('label[description]') ?? '',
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

  for (const page of pages) {
    const cleanedHtml = stripNonMarkupContent(page.html);
    const pageCount = extractLabelsCount(cleanedHtml, page.source);
    if (pageCount !== undefined) {
      if (expectedCount !== undefined && expectedCount !== pageCount) {
        throw new Error(
          `Conflicting .js-labels-count values across pages: ${expectedCount} (${expectedCountSource}) vs ${pageCount} (${page.source})`,
        );
      }
      expectedCount = pageCount;
      expectedCountSource = page.source;
    }

    for (const formTag of findOpeningTags(cleanedHtml, 'form')) {
      if (!hasClassToken(formTag.attrs, 'js-update-label')) {
        continue;
      }
      const rest = cleanedHtml.slice(formTag.contentStart);
      const closeMatch = FORM_CLOSE_PATTERN.exec(rest);
      if (!closeMatch) {
        const formId = formTag.attrs.get('id') ?? formTag.attrs.get('data-label-id') ?? '<unknown>';
        throw new Error(`Unclosed .js-update-label form ${formId} in ${page.source}`);
      }
      const formBody = rest.slice(0, closeMatch.index);
      const spec = parseLabelEditForm(formTag.attrs, formBody, page.source);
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
