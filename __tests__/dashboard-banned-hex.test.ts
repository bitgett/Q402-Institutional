// Guards against off-palette dark hex literals re-entering the dashboard tree.
// Case-insensitive so both #0B1220 and #0b1220 variants are caught.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const BANNED_HEX = ['0b1220', '05070a'];

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(tsx?|css|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const dashboardFiles = collectSourceFiles(join(process.cwd(), 'app/dashboard'));

describe('dashboard banned hex literals', () => {
  for (const banned of BANNED_HEX) {
    it(`no case-variant of #${banned} in dashboard source`, () => {
      const re = new RegExp(banned, 'i');
      const hits = dashboardFiles
        .filter(f => re.test(readFileSync(f, 'utf-8')))
        .map(f => f.replace(process.cwd() + '/', ''));
      expect(hits).toEqual([]);
    });
  }
});
