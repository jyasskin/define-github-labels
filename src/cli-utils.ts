import { readFile } from 'node:fs/promises';

export interface WritableTextStream {
  write(chunk: string): unknown;
}

export interface CliIO {
  stdout: WritableTextStream;
  stderr: WritableTextStream;
  readFile: (path: string) => Promise<string>;
}

/**
 * Reads UTF-8 text from `filePath`, rejecting empty paths.
 */
export async function readTextFile(
  filePath: string,
  readUtf8: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
): Promise<string> {
  if (filePath.trim().length === 0) {
    throw new Error('Input file path must not be empty');
  }
  return readUtf8(filePath);
}

/**
 * Formats an error to `stderr` and returns exit code `1`.
 */
export function writeCliError(stderr: WritableTextStream, error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  stderr.write(`Error: ${message}\n`);
  return 1;
}
