import { readFileSync } from 'node:fs';

export function loadPrompt(p) {
  return readFileSync(p, 'utf8');
}
