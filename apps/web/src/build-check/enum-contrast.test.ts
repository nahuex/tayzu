// @vitest-environment node
/**
 * The contrast of the ten enum colors (047 task 10.3, design D3; spec "Icons and enum
 * colors are drawn from fixed sets": "every color MUST meet the WCAG 2.2 AA contrast in
 * both themes").
 *
 * D3: "Each name is a pair of tokens per theme, checked for contrast by a test."
 *
 * `src/index.css` defines `--enum-<color>-bg` and `--enum-<color>-fg` in `:root` (light)
 * and again in `.dark`, each an opaque `oklch(L C H)` or `#rrggbb`, so the ratio does not
 * depend on what is behind the label. The file is read from disk, because Vitest replaces an
 * imported stylesheet, `?raw` included, with an empty text.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

const COLORS = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'brown',
  'gray',
] as const;

/** WCAG 2.2 AA (1.4.3) for text of normal size. */
const MIN_RATIO = 4.5;

type Rgb = readonly [number, number, number];

/** The custom properties of the top-level `selector { ... }` blocks. */
function tokensOf(selector: ':root' | '.dark'): Map<string, string> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const block = new RegExp(`^${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'gm');
  const tokens = new Map<string, string>();
  for (const [, body = ''] of source.matchAll(block)) {
    for (const [, name = '', value = ''] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(name, value.trim());
    }
  }
  return tokens;
}

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function toGamma(channel: number): number {
  const value = Math.min(1, Math.max(0, channel));
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

/** Oklab's inverse (Björn Ottosson), then sRGB, in 0 to 1. */
function oklchToRgb(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const OKLCH = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/i;

function parseColor(value: string): Rgb {
  const hex = HEX.exec(value);
  if (hex !== null) {
    const [r = 0, g = 0, b = 0] = hex.slice(1).map((pair) => Number.parseInt(pair, 16) / 255);
    return [r, g, b];
  }
  const oklch = OKLCH.exec(value);
  if (oklch === null) throw new Error(`Not an opaque oklch() or #rrggbb color: ${value}`);
  const lightness = Number(oklch[1]) / (oklch[2] === '%' ? 100 : 1);
  return oklchToRgb(lightness, Number(oklch[3]), Number(oklch[4]));
}

/** WCAG relative luminance of the color as painted, in 8 bits per channel. */
function luminance(color: Rgb): number {
  const [r, g, b] = color.map((channel) => toLinear(Math.round(channel * 255) / 255));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(parseColor(a)), luminance(parseColor(b))].sort(
    (x, y) => x - y,
  );
  return (high + 0.05) / (low + 0.05);
}

describe('the contrast helper', () => {
  it.each([
    ['#ffffff', '#000000', 21],
    ['oklch(1 0 0)', 'oklch(0 0 0)', 21],
    ['#767676', '#ffffff', 4.54],
    // sRGB red, written both ways.
    ['oklch(62.796% 0.25768 29.234)', '#ff0000', 1],
  ])('measures %s on %s', (a, b, expected) => {
    expect(contrast(a, b)).toBeCloseTo(expected, 1);
  });
});

describe.each([
  ['light', ':root'],
  ['dark', '.dark'],
] as const)('the enum colors of the %s theme', (_theme, selector) => {
  const tokens = tokensOf(selector);

  it('is read from index.css', () => {
    expect(tokens.get('--background')).toMatch(/^oklch\(/);
  });

  it.each(COLORS)('%s reaches 4.5:1', (color) => {
    const bg = tokens.get(`--enum-${color}-bg`);
    const fg = tokens.get(`--enum-${color}-fg`);
    expect(bg, `--enum-${color}-bg in ${selector}`).toBeDefined();
    expect(fg, `--enum-${color}-fg in ${selector}`).toBeDefined();
    expect(contrast(fg ?? '', bg ?? '')).toBeGreaterThanOrEqual(MIN_RATIO);
  });

  it('has ten different pairs', () => {
    const pairs = COLORS.map((color) =>
      ['bg', 'fg'].map((part) => tokens.get(`--enum-${color}-${part}`)).join(' on '),
    );
    expect(new Set(pairs).size).toBe(COLORS.length);
  });
});
