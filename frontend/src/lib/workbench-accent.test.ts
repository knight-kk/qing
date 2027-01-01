import { describe, expect, it } from 'vitest';
import {
  WB_DEFAULT_ACCENT_DARK,
  WB_DEFAULT_ACCENT_LIGHT,
  contrastRatio,
  deriveWorkbenchAccent,
  normalizeHex,
  resolveWorkbenchAccentInput,
} from './workbench-accent';

const LIGHT_SURFACE_LOWEST = '#ffffff';
const DARK_SURFACE_LOWEST = '#07090e';
const DARK_SURFACE = '#0c1017';
const LIGHT_SURFACE = '#f3f6fb';

describe('normalizeHex', () => {
  it('normalizes 3-digit, 6-digit, uppercase, whitespace, and hashless hex strings', () => {
    expect(normalizeHex('#0050CB')).toBe('#0050cb');
    expect(normalizeHex('  5E9BFF ')).toBe('#5e9bff');
    expect(normalizeHex('#abc')).toBe('#aabbcc');
    expect(normalizeHex('0f0')).toBe('#00ff00');
  });

  it('rejects empty, nullish, and malformed values', () => {
    for (const bad of ['', '   ', null, undefined, '#12', '#12345', '#1234567', '#gggggg', 'rgb(0,0,0)']) {
      expect(normalizeHex(bad)).toBeNull();
    }
  });
});

describe('contrastRatio', () => {
  it('computes WCAG 2.1 contrast for known reference pairs', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 3);
    expect(contrastRatio('#0050cb', '#ffffff')).toBeGreaterThan(6.5);
    expect(contrastRatio('#5e9bff', '#0c1017')).toBeGreaterThan(6.5);
  });
});

describe('deriveWorkbenchAccent', () => {
  it('returns DESIGN.md default tech blue tokens when input is missing, invalid, or non-explicit', () => {
    for (const input of [null, undefined, '', 'not-a-hex']) {
      const light = deriveWorkbenchAccent(input, 'light');
      expect(light['--wb-primary']).toBe(WB_DEFAULT_ACCENT_LIGHT);
      expect(light['--wb-on-primary']).toBe('#ffffff');
      expect(light['--wb-primary-container']).toBe('#e8f1ff');
      expect(light['--wb-on-primary-container']).toBe('#002b75');

      const dark = deriveWorkbenchAccent(input, 'dark');
      expect(dark['--wb-primary']).toBe(WB_DEFAULT_ACCENT_DARK);
      expect(dark['--wb-on-primary']).toBe('#001b4d');
      expect(dark['--wb-primary-container']).toBe('#0f2547');
      expect(dark['--wb-on-primary-container']).toBe('#c7deff');
    }

    const nonExplicitLight = deriveWorkbenchAccent('#38bdf8', 'light', { isExplicit: false });
    expect(nonExplicitLight['--wb-primary']).toBe('#0050cb');

    const nonExplicitDark = deriveWorkbenchAccent('#fcb334', 'dark', { isExplicit: false });
    expect(nonExplicitDark['--wb-primary']).toBe('#5e9bff');
  });

  it('derives light-tinted, high-contrast tokens across custom accents and extreme boundaries', () => {
    const samples = [
      '#0066ff',
      '#057aff',
      '#38bdf8',
      '#7cc4ff',
      '#fcb334',
      '#22c55e',
      '#ef4444',
      '#a855f7',
      '#ffffff',
      '#000000',
      '#ffff00',
      '#010101',
      '#fefefe',
      '#1e293b',
    ];

    for (const hex of samples) {
      const light = deriveWorkbenchAccent(hex, 'light', { isExplicit: true });
      const dark = deriveWorkbenchAccent(hex, 'dark', { isExplicit: true });

      expect(contrastRatio(light['--wb-primary'], LIGHT_SURFACE_LOWEST)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light['--wb-primary'], LIGHT_SURFACE)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light['--wb-on-primary'], light['--wb-primary'])).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(light['--wb-on-primary-container'], light['--wb-primary-container']),
      ).toBeGreaterThanOrEqual(4.5);
      expect(light['--wb-focus-ring']).toMatch(/^rgba\(\d+,\s*\d+,\s*\d+,\s*0?\.\d+\)$/);
      expect(light['--wb-rail-indicator']).toBe(light['--wb-primary']);
      expect(light['--wb-row-sel-indicator']).toBe(light['--wb-primary']);

      expect(contrastRatio(dark['--wb-primary'], DARK_SURFACE_LOWEST)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark['--wb-primary'], DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark['--wb-on-primary'], dark['--wb-primary'])).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(dark['--wb-on-primary-container'], dark['--wb-primary-container']),
      ).toBeGreaterThanOrEqual(4.5);
      expect(dark['--wb-focus-ring']).toMatch(/^rgba\(\d+,\s*\d+,\s*\d+,\s*0?\.\d+\)$/);
      expect(dark['--wb-rail-indicator']).toBe(dark['--wb-primary']);
      expect(dark['--wb-row-sel-indicator']).toBe(dark['--wb-primary']);

      // Light-tinted container remains calm/soft rather than solid primary flood fill
      expect(light['--wb-primary-container']).not.toBe(light['--wb-primary']);
      expect(dark['--wb-primary-container']).not.toBe(dark['--wb-primary']);
      expect(contrastRatio(light['--wb-primary-container'], LIGHT_SURFACE_LOWEST)).toBeLessThan(1.45);
      expect(contrastRatio(dark['--wb-primary-container'], DARK_SURFACE_LOWEST)).toBeLessThan(1.55);
    }
  });

  it('respects explicit legacy accent hues (#fcb334 amber vs #38bdf8 cyan) when derived', () => {
    const amberLight = deriveWorkbenchAccent('#fcb334', 'light', { isExplicit: true });
    const cyanLight = deriveWorkbenchAccent('#38bdf8', 'light', { isExplicit: true });
    expect(amberLight['--wb-primary']).not.toBe(cyanLight['--wb-primary']);
    expect(amberLight['--wb-primary-container']).not.toBe(cyanLight['--wb-primary-container']);
  });
});

describe('resolveWorkbenchAccentInput', () => {
  it('ignores legacy auto-persisted #fcb334 when kernel accentExplicit is false', () => {
    expect(
      resolveWorkbenchAccentInput({
        storedAccent: '#fcb334',
        preBootAccent: '#fcb334',
        kernelAccent: '#fcb334',
        kernelAccentExplicit: false,
      }),
    ).toEqual({ accent: null, isExplicit: false });
  });

  it('ignores legacy auto-persisted #fcb334 when kernel status is unknown and pre-boot storage was empty', () => {
    expect(
      resolveWorkbenchAccentInput({
        storedAccent: '#fcb334',
        preBootAccent: null,
        kernelAccent: null,
        kernelAccentExplicit: null,
      }),
    ).toEqual({ accent: null, isExplicit: false });
  });

  it('honors #fcb334 when explicitly chosen via /api/theme or cross-window storage event', () => {
    expect(
      resolveWorkbenchAccentInput({
        storedAccent: '#fcb334',
        preBootAccent: '#fcb334',
        kernelAccent: '#fcb334',
        kernelAccentExplicit: true,
      }),
    ).toEqual({ accent: '#fcb334', isExplicit: true });

    expect(
      resolveWorkbenchAccentInput({
        storedAccent: '#fcb334',
        preBootAccent: null,
        kernelAccent: '#fcb334',
        kernelAccentExplicit: false,
        explicitFromStorageEvent: '#fcb334',
      }),
    ).toEqual({ accent: '#fcb334', isExplicit: true });
  });

  it('honors non-amber custom hex stored locally', () => {
    expect(
      resolveWorkbenchAccentInput({
        storedAccent: '#057aff',
        preBootAccent: '#057aff',
        kernelAccentExplicit: false,
      }),
    ).toEqual({ accent: '#057aff', isExplicit: true });
  });
});
