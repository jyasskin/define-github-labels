export interface WritableTextStream {
  write(chunk: string): unknown;
}

export interface CliIO {
  stdout: WritableTextStream;
  stderr: WritableTextStream;
  readFile: (path: string) => Promise<string>;
}

/**
 * Formats an error to `stderr` and returns exit code `1`.
 */
export function writeCliError(stderr: WritableTextStream, error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  stderr.write(`Error: ${message}\n`);
  return 1;
}
