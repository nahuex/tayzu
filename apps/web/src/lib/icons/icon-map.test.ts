/**
 * The fixed icon library (047 task 10.1, design D2; spec "Icons and enum colors are drawn
 * from fixed sets": "a fixed library that is part of the build").
 *
 * D2: "A fixed list of about 150 names, chosen from `lucide-react`, lives in the web app
 * as a static map, in its own chunk."
 *
 * Assumed API of `./icon-map.js`, the module that `catalog-icon.tsx` loads with a dynamic
 * `import('./icon-map.js')`, so Vite names its chunk `icon-map-<hash>.js`:
 *
 * ```ts
 * export const ICONS: Readonly<Record<string, LucideIcon>>;
 * ```
 */
import * as lucide from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { ICONS } from './icon-map.js';

/** `CATALOG_LIMITS`' longest icon name. */
const MAX_NAME_LENGTH = 64;

/** The common names of a software catalog, with the icon each one draws. */
const COMMON = {
  server: lucide.ServerIcon,
  database: lucide.DatabaseIcon,
  cloud: lucide.CloudIcon,
  user: lucide.UserIcon,
  users: lucide.UsersIcon,
  box: lucide.BoxIcon,
  globe: lucide.GlobeIcon,
  'git-branch': lucide.GitBranchIcon,
  shield: lucide.ShieldIcon,
  bell: lucide.BellIcon,
  rocket: lucide.RocketIcon,
  'file-text': lucide.FileTextIcon,
  key: lucide.KeyIcon,
  lock: lucide.LockIcon,
  activity: lucide.ActivityIcon,
  bug: lucide.BugIcon,
  code: lucide.CodeIcon,
  package: lucide.PackageIcon,
  layers: lucide.LayersIcon,
  settings: lucide.SettingsIcon,
} as const;

describe('ICONS', () => {
  it('holds about 150 names', () => {
    expect(Object.keys(ICONS).length).toBeGreaterThanOrEqual(130);
    expect(Object.keys(ICONS).length).toBeLessThanOrEqual(170);
  });

  it('has only unique kebab-case names of at most 64 characters', () => {
    const names = Object.keys(ICONS);
    expect(names.filter((name) => !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name))).toEqual([]);
    expect(names.filter((name) => name.length > MAX_NAME_LENGTH)).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(Object.entries(COMMON))('draws the common name %s', (name, icon) => {
    expect(Object.hasOwn(ICONS, name)).toBe(true);
    expect(ICONS[name]).toBe(icon);
  });

  it('draws only icons of lucide-react', () => {
    const library = new Set<unknown>(Object.values(lucide));
    const foreign = Object.entries(ICONS).filter(([, icon]) => !library.has(icon));
    expect(foreign.map(([name]) => name)).toEqual([]);
  });
});
