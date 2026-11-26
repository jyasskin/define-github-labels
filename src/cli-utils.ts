import { readFile } from 'node:fs/promises';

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
 * Reads UTF-8 text from `filePath`, rejecting empty paths, control characters
 * in the path, and non-whitespace control characters in the file contents.
 */
export async function readTextFile(
  filePath: string,
  readUtf8: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
): Promise<string> {
  rejectControlChars(filePath, 'Input file path');
  if (filePath.trim().length === 0) {
    throw new Error('Input file path must not be empty');
  }
  const content = await readUtf8(filePath);
  rejectTextControlChars(content, `Input file ${JSON.stringify(filePath)}`);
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
