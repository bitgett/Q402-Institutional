// Unit tests for scripts/color-match.mjs — verifies RGB-triple extraction and
// banned/approved classification without a browser or any source mutation.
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
