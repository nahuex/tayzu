/**
 * The import walk of the browser-safe module tests (003 task 2.7, 005 task
 * 2.9). It reads source text with the TypeScript compiler API, so it sees every
 * static `import`, `import type`, `export ... from`, `import x = require(...)`,
 * `import(...)` and `require(...)` of a module and of every relative module it
 * reaches, transitively.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGE_JSON_PATH = join(PACKAGE_DIR, 'package.json');

const RESOLUTION_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2023,
};

interface ImportSite {
  /** The importing file, relative to the package directory. */
  readonly from: string;
  /** The module specifier, or `null` for a non-literal dynamic import. */
  readonly specifier: string | null;
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

/** `@scope/name/sub` -> `@scope/name`, `name/sub` -> `name`. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function moduleSpecifiersOf(filePath: string): (string | null)[] {
  const source = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.ES2023,
    true,
    ts.ScriptKind.TS,
  );
  const specifiers: (string | null)[] = [];
  const literalOrNull = (node: ts.Node | undefined): string | null =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) {
        specifiers.push(literalOrNull(node.moduleSpecifier));
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      specifiers.push(literalOrNull(node.moduleReference.expression));
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      specifiers.push(ts.isLiteralTypeNode(argument) ? literalOrNull(argument.literal) : null);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynamicImport || isRequire) {
        specifiers.push(literalOrNull(node.arguments[0]));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

function resolveRelative(specifier: string, fromFile: string): string {
  const resolved = ts.resolveModuleName(specifier, fromFile, RESOLUTION_OPTIONS, ts.sys)
    .resolvedModule?.resolvedFileName;
  if (resolved === undefined) {
    throw new Error(`cannot resolve '${specifier}' from ${relative(PACKAGE_DIR, fromFile)}`);
  }
  return resolve(resolved);
}

/**
 * Every non-relative import site reachable from `entry` through relative
 * imports, plus the list of files visited.
 */
export function walkImports(entry: string): { external: ImportSite[]; visited: string[] } {
  const external: ImportSite[] = [];
  const visited = new Set<string>();
  const pending = [resolve(entry)];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (visited.has(file)) continue;
    visited.add(file);
    const from = relative(PACKAGE_DIR, file);
    for (const specifier of moduleSpecifiersOf(file)) {
      if (specifier !== null && isRelative(specifier)) {
        pending.push(resolveRelative(specifier, file));
      } else {
        external.push({ from, specifier });
      }
    }
  }
  return { external, visited: [...visited].map((file) => relative(PACKAGE_DIR, file)) };
}

export function readPackageExports(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || !('exports' in parsed)) {
    throw new Error('packages/catalog/package.json has no "exports" field');
  }
  const exportsField = parsed.exports;
  if (typeof exportsField !== 'object' || exportsField === null) {
    throw new Error('packages/catalog/package.json "exports" is not an object map');
  }
  return exportsField as Record<string, unknown>;
}

/** The file a specifier of this package resolves to through package.json exports. */
export function resolveSelfReference(specifier: string): string | undefined {
  const resolved = ts.resolveModuleName(
    specifier,
    join(PACKAGE_DIR, 'src', 'index.ts'),
    RESOLUTION_OPTIONS,
    ts.sys,
  ).resolvedModule?.resolvedFileName;
  return resolved === undefined ? undefined : resolve(resolved);
}

const NODE_GLOBALS: ReadonlySet<string> = new Set([
  'Buffer',
  'process',
  'require',
  'global',
  'setImmediate',
  '__dirname',
  '__filename',
]);

/** The Node globals a file names, member names such as `x.process` left out. */
export function nodeGlobalsOf(filePath: string): string[] {
  const source = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.ES2023,
    true,
    ts.ScriptKind.TS,
  );
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && NODE_GLOBALS.has(node.text)) {
      const { parent } = node;
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
        parent.name === node;
      if (!isMemberName) found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found];
}
