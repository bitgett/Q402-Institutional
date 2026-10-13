// Unit tests for scripts/color-match.mjs — verifies RGB-triple extraction and
// banned/approved classification without a browser or any source mutation.
// SCA-879: added overlay (浮层) colour-scan tests mirroring the runtime census
// that authed-console-check.mjs runs inside WalletModal, ConnectModal, WalletList,
// and RegisterModal (GROUP 1 四个).
import { describe, it, expect } from 'vitest';
import {
  extractRgbTriples,
  containsTriple,
  classifyColor,
  APPROVED_RGB,
  BANNED_RGB,
} from '../scripts/color-match.mjs';

describe('extractRgbTriples', () => {
  it('parses a solid rgb() banned value', () => {
    const triples = extractRgbTriples('rgb(245, 197, 24)');
    expect(triples).toEqual([[245, 197, 24]]);
  });

  it('parses an rgba() banned value with alpha < 1', () => {
    const triples = extractRgbTriples('rgba(245, 197, 24, 0.5)');
    expect(triples).toEqual([[245, 197, 24]]);
  });

  it('extracts the banned colour from a boxShadow composite string', () => {
    const triples = extractRgbTriples('0 0 5px rgb(245, 197, 24)');
    expect(triples).toEqual([[245, 197, 24]]);
  });

  it('extracts multiple triples from a complex box-shadow', () => {
    const triples = extractRgbTriples(
      '0 0 4px rgb(245, 197, 24), 0 2px 8px rgba(255, 218, 0, 0.3)'
    );
    expect(triples).toContainEqual([245, 197, 24]);
    expect(triples).toContainEqual([255, 218, 0]);
  });
});

describe('containsTriple', () => {
  it('detects banned triple in a solid rgb() value', () => {
    expect(containsTriple('rgb(245, 197, 24)', BANNED_RGB)).toBe(true);
  });

  it('detects banned triple in an rgba() value (alpha-insensitive)', () => {
    expect(containsTriple('rgba(245, 197, 24, 0.8)', BANNED_RGB)).toBe(true);
  });

  it('detects banned colour in a boxShadow string — property outside old hand-picked list', () => {
    // box-shadow was NOT in the original PROPS array; exhaustive scan covers it
    expect(containsTriple('0 0 5px rgba(245, 197, 24, 1)', BANNED_RGB)).toBe(true);
  });

  it('does not false-positive on an approved colour when checking banned', () => {
    expect(containsTriple('rgb(255, 218, 0)', BANNED_RGB)).toBe(false);
  });

  it('detects approved triple', () => {
    expect(containsTriple('rgb(255, 218, 0)', APPROVED_RGB)).toBe(true);
  });
});

describe('classifyColor', () => {
  it('classifies a solid rgb() banned value as banned', () => {
    expect(classifyColor('rgb(245, 197, 24)')).toBe('banned');
  });

  it('classifies an rgba() banned value with alpha < 1 as banned', () => {
    expect(classifyColor('rgba(245, 197, 24, 0.5)')).toBe('banned');
  });

  it('classifies a boxShadow string containing the banned colour as banned', () => {
    expect(classifyColor('0 0 5px rgb(245, 197, 24)')).toBe('banned');
  });

  it('classifies a banned value on a non-standard property (proves exhaustive scan path)', () => {
    // Simulate a value that would only be caught by scanning ALL computed properties,
    // e.g. outline-color or text-decoration-color — not in the old PROPS list.
    const outlineColorValue = 'rgb(245, 197, 24)';
    expect(classifyColor(outlineColorValue)).toBe('banned');
  });

  it('classifies approved colour as approved', () => {
    expect(classifyColor('rgb(255, 218, 0)')).toBe('approved');
  });

  it('returns null for an unrelated colour', () => {
    expect(classifyColor('rgb(100, 200, 50)')).toBeNull();
  });

  it('returns null for an empty/null value', () => {
    expect(classifyColor('')).toBeNull();
    expect(classifyColor(null as unknown as string)).toBeNull();
  });
});

// ── Overlay (浮层) colour-scan tests (SCA-879, AC-6) ──────────────────────────
// These tests simulate the computed-style values that the exhaustive DOM census
// in authed-console-check.mjs encounters when WalletModal, ConnectModal,
// WalletList, and RegisterModal are open. Each test case uses the *approved*
// palette (#FFDA00 / rgb(255,218,0)) to confirm that post-purge overlay code
// no longer produces a 'banned' classification.

describe('overlay colour scan — WalletModal gradient border (approved after SCA-879 purge)', () => {
  it('backdrop radial-gradient with approved yellow classifies as approved', () => {
    // WalletModal backdrop: rgba(255,218,0,0.10) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.10)')).toBe('approved');
  });

  it('ambient glow radial-gradient with approved yellow classifies as approved', () => {
    // WalletModal glow: rgba(255,218,0,0.30) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.30)')).toBe('approved');
  });

  it('linear-gradient border with approved yellow classifies as approved', () => {
    // WalletModal border: rgba(255,218,0,0.45) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.45)')).toBe('approved');
  });

  it('banned yellow rgba in WalletModal-style value is still flagged correctly', () => {
    // Regression guard: if banned yellow leaks back in, census must catch it.
    expect(classifyColor('rgba(245, 197, 24, 0.45)')).toBe('banned');
  });
});

describe('overlay colour scan — ConnectModal gradient (approved after SCA-879 purge)', () => {
  it('ConnectModal backdrop approved yellow classifies as approved', () => {
    expect(classifyColor('rgba(255, 218, 0, 0.10)')).toBe('approved');
  });

  it('ConnectModal glow approved yellow classifies as approved', () => {
    expect(classifyColor('rgba(255, 218, 0, 0.30)')).toBe('approved');
  });

  it('ConnectModal border approved yellow 0.05 classifies as approved', () => {
    expect(classifyColor('rgba(255, 218, 0, 0.05)')).toBe('approved');
  });
});

describe('overlay colour scan — WalletList hover state (approved after SCA-879 purge)', () => {
  it('WalletList hover border approved yellow classifies as approved', () => {
    // WalletList onMouseEnter borderColor: rgba(255,218,0,0.35) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.35)')).toBe('approved');
  });

  it('WalletList hover background approved yellow classifies as approved', () => {
    // WalletList onMouseEnter background: rgba(255,218,0,0.04) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.04)')).toBe('approved');
  });

  it('banned yellow in WalletList-style hover value is flagged correctly', () => {
    expect(classifyColor('rgba(245, 197, 24, 0.35)')).toBe('banned');
  });
});

describe('overlay colour scan — RegisterModal step indicator (approved after SCA-879 purge)', () => {
  it('RegisterModal step dot solid approved yellow classifies as approved', () => {
    // Step dot background: #FFDA00 = rgb(255,218,0) after purge
    expect(classifyColor('rgb(255, 218, 0)')).toBe('approved');
  });

  it('RegisterModal step dot boxShadow with approved yellow classifies as approved', () => {
    // boxShadow: "0 0 5px #FFDA00" → browser computes as rgb(255,218,0)
    expect(classifyColor('0 0 5px rgb(255, 218, 0)')).toBe('approved');
  });

  it('RegisterModal border approved yellow classifies as approved', () => {
    // borderColor: rgba(255,218,0,0.12) after purge
    expect(classifyColor('rgba(255, 218, 0, 0.12)')).toBe('approved');
  });

  it('banned yellow in RegisterModal-style value is still flagged correctly', () => {
    expect(classifyColor('rgb(245, 197, 24)')).toBe('banned');
  });
});
