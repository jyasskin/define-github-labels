import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

export type CliReadableStream = NodeJS.ReadableStream & { isTTY?: boolean };

export interface WritableTextStream {
  write(chunk: string): unknown;
}

const ANY_CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;
const ESCAPABLE_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * Returns true if `input` contains any C0 control, DEL, or C1 control character.
 */
export function containsControlChars(input: string): boolean {
  return ANY_CONTROL_CHAR_PATTERN.test(input);
}

/**
 * Escapes C0, DEL, and C1 control characters (other than `\t` and `\n`) as `\xNN`
 * so untrusted text cannot inject ANSI/OSC escape sequences into a terminal.
 */
export function escapeControlChars(input: string): string {
  return input.replace(
    ESCAPABLE_CONTROL_CHAR_PATTERN,
    (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
}

/**
 * JSON-quotes `input` and escapes any remaining C1/DEL control characters
 * (which `JSON.stringify` emits literally).
 */
export function quoteForLog(input: string): string {
  return escapeControlChars(JSON.stringify(input));
}

/**
 * Reads UTF-8 text from `filePath`, or from `stdin` when `filePath` is
 * omitted or `'-'`. Rejects TTY stdin when `filePath` is omitted.
 */
export async function readStdinOrFile(options: {
  filePath: string | undefined;
  stdin: CliReadableStream;
  readUtf8?: (path: string) => Promise<string>;
  ttyErrorMessage: string;
}): Promise<string> {
  if (options.filePath === undefined || options.filePath === '-') {
    if (options.filePath === undefined && options.stdin.isTTY) {
      throw new Error(options.ttyErrorMessage);
    }
    return text(options.stdin);
  }
  const readUtf8 = options.readUtf8 ?? ((path: string) => readFile(path, 'utf8'));
  return readUtf8(options.filePath);
}

/**
 * Formats an error cleanly with control-character escaping to `stderr` and
 * returns exit code `1`.
 */
export function writeCliError(stderr: WritableTextStream, error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  stderr.write(`Error: ${escapeControlChars(message)}\n`);
  return 1;
}
