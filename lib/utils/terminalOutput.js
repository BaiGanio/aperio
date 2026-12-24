let stream = null;

const current = () => stream ?? process.stdout;

export function setTerminalOutput(stdout) {
  stream = stdout;
}

export const write = (text) => current().write(text);

export const columns = () => current().columns || 80;
