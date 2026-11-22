export function makeMemoryBuffer(): { stream: { write(chunk: string): boolean }; text(): string } {
  let content = '';
  return {
    stream: {
      write(chunk: string) {
        content += chunk;
        return true;
      },
    },
    text() {
      return content;
    },
  };
}
