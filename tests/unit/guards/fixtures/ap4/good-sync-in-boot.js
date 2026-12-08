import { readFileSync } from 'node:fs';

export function loadPromptAtBoot(p) {
  return readFileSync(p, 'utf8');
}
