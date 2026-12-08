import { realpathSync, existsSync } from 'node:fs';

export function gate(p) {
  return realpathSync(p);
}

export function probe(p) {
  return existsSync(p);
}
