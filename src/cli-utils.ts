import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

export type CliReadableStream = NodeJS.ReadableStream & { isTTY?: boolean };

export interface WritableTextStream {
  write(chunk: string): unknown;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;
const NON_WHITESPACE_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/**
 * Returns true if `input` contains any C0 control, DEL, or C1 control character.
 */
export function containsControlChars(input: string): boolean {
  return CONTROL_CHAR_PATTERN.test(input);
}

/**
 * Throws if `input` contains any C0, DEL, or C1 control character.
 */
export function rejectControlChars(input: string, label: string): void {
  if (CONTROL_CHAR_PATTERN.test(input)) {
    throw new Error(`${label} contains control characters`);
  }
}

/**
 * Throws if multiline text `input` contains any control character other than
 * `\t`, `\n`, or `\r`.
 */
export function rejectTextControlChars(input: string, label: string): void {
  if (NON_WHITESPACE_CONTROL_CHAR_PATTERN.test(input)) {
    throw new Error(`${label} contains control characters`);
  }
}

/**
 * Reads UTF-8 text from `filePath`, or from `stdin` when `filePath` is
 * omitted or `'-'`, rejecting TTY stdin (when `filePath` is omitted) and
 * non-whitespace control characters.
 */
export async function readStdinOrFile(options: {
  filePath: string | undefined;
  stdin: CliReadableStream;
  readUtf8?: (path: string) => Promise<string>;
  ttyErrorMessage: string;
}): Promise<string> {
  let content: string;
  let sourceLabel: string;
  if (options.filePath === undefined || options.filePath === '-') {
    if (options.filePath === undefined && options.stdin.isTTY) {
      throw new Error(options.ttyErrorMessage);
    }
    content = await text(options.stdin);
    sourceLabel = 'stdin input';
  } else {
    rejectControlChars(options.filePath, 'Input file path');
    const readUtf8 = options.readUtf8 ?? ((path: string) => readFile(path, 'utf8'));
    content = await readUtf8(options.filePath);
    sourceLabel = `Input file ${JSON.stringify(options.filePath)}`;
  }
  rejectTextControlChars(content, sourceLabel);
  return content;
}

/**
 * Formats an error to `stderr` and returns exit code `1`.
 */
export function writeCliError(stderr: WritableTextStream, error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  stderr.write(`Error: ${message}\n`);
  return 1;
}
