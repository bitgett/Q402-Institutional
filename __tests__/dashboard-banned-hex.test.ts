// Guards against off-palette hex and decimal rgb/rgba literals re-entering the dashboard tree.
// Hex patterns are case-insensitive. Decimal patterns match rgb( and rgba( forms.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const BANNED_HEX = ['0b1220', '05070a', '58c7f4', '747fff', 'f5c518', 'f9d64a', 'f7ca16'];

// Decimal rgb/rgba forms of banned colors.
// Each entry is [label, regex] — whitespace-tolerant so "245, 197, 24" is also caught.
const BANNED_DECIMAL: Array<[string, RegExp]> = [
  ['#F5C518 (245,197,24)',  /rgba?\(\s*245\s*,\s*197\s*,\s*24[\s,)]/],
  ['#0B1220 (11,18,32)',    /rgba?\(\s*11\s*,\s*18\s*,\s*32[\s,)]/],
  ['#05070A (5,7,10)',      /rgba?\(\s*5\s*,\s*7\s*,\s*10[\s,)]/],
  ['#58C7F4 (88,199,244)',  /rgba?\(\s*88\s*,\s*199\s*,\s*244[\s,)]/],
  ['#747FFF (116,127,255)', /rgba?\(\s*116\s*,\s*127\s*,\s*255[\s,)]/],
  ['#F9D64A (249,214,74)',  /rgba?\(\s*249\s*,\s*214\s*,\s*74[\s,)]/],
  ['#F7CA16 (247,202,22)',  /rgba?\(\s*247\s*,\s*202\s*,\s*22[\s,)]/],
];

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

describe('dashboard banned decimal rgb/rgba literals', () => {
  for (const [label, re] of BANNED_DECIMAL) {
    it(`no decimal-form ${label} in dashboard source`, () => {
      const hits = dashboardFiles
        .filter(f => re.test(readFileSync(f, 'utf-8')))
        .map(f => f.replace(process.cwd() + '/', ''));
      expect(hits).toEqual([]);
    });
  }
});
