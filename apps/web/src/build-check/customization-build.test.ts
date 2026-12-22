// @vitest-environment node
/**
 * The real build of the icon chunk and the enum colors (047 tasks 10.1 and 10.3, design D2
 * and D3).
 *
 * D2: the icon map lives "in its own chunk", so the first load does not carry it. The rule
 * and the budget are in `check-bundle.test.ts`; this test builds the app with
 * `vite.config.ts` and `write: false`, so it needs no `dist/`.
 *
 * D3: "Each name is a pair of tokens per theme". Tailwind emits a class only when it finds
 * its whole name in the sources, so a class name built at run time would leave the label
 * with no color. The built stylesheet must use every token through `var()`.
 */
import { fileURLToPath } from 'node:url';

import { build, type Rolldown } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

const WEB_ROOT = fileURLToPath(new URL('../../', import.meta.url));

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
];

let outputs: (Rolldown.OutputAsset | Rolldown.OutputChunk)[];

beforeAll(async () => {
  const result = await build({
    root: WEB_ROOT,
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    logLevel: 'silent',
    build: { write: false, emptyOutDir: false },
  });
  outputs = [result].flat().flatMap((entry) => ('output' in entry ? entry.output : []));
}, 60_000);

function chunks(): Rolldown.OutputChunk[] {
  return outputs.filter((item) => item.type === 'chunk');
}

/** The entry and every chunk it imports statically, by file name. */
function initialFiles(): Set<string> {
  const files = new Set<string>();
  const pending = chunks().filter((chunk) => chunk.isEntry);
  for (let chunk = pending.pop(); chunk !== undefined; chunk = pending.pop()) {
    if (files.has(chunk.fileName)) continue;
    files.add(chunk.fileName);
    const { imports } = chunk;
    pending.push(...chunks().filter((candidate) => imports.includes(candidate.fileName)));
  }
  return files;
}

describe('the built app', () => {
  it('has the icons in a chunk of their own that the first load does not carry', () => {
    const icons = chunks().filter((chunk) => /^assets\/icon-map-[^/]+\.js$/.test(chunk.fileName));
    expect(icons).toHaveLength(1);
    expect(icons[0]?.isDynamicEntry).toBe(true);
    expect(initialFiles().size).toBeGreaterThan(0);
    expect([...initialFiles()]).not.toContain(icons[0]?.fileName);
  });

  it.each(COLORS)('has the styles of the %s enum label', (color) => {
    const css = outputs
      .filter((item) => item.type === 'asset' && item.fileName.endsWith('.css'))
      .map((item) => (item.type === 'asset' ? String(item.source) : ''))
      .join('\n');
    expect(css).toMatch(new RegExp(`background-color:\\s*var\\(--enum-${color}-bg\\)`));
    expect(css).toMatch(new RegExp(`[{;]\\s*color:\\s*var\\(--enum-${color}-fg\\)`));
  });
});
