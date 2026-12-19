import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Minimal reader for the flat "key: value" / nested-map subset used by
// config/cerbos.yaml and config/cerbos.production.yaml (no yaml dependency is
// declared for this package). Flow sequences (`[]`, `[a, b]`) are read as
// arrays of strings, so that list-valued audit keys can be asserted.
type Scalar = string | boolean;
interface Tree {
  [key: string]: Scalar | Scalar[] | Tree;
}

function parseScalar(value: string): Scalar {
  if (value === 'true' || value === 'false') return value === 'true';
  return value.replace(/^['"]|['"]$/g, '');
}

function parseSimpleYaml(text: string): Tree {
  const root: Tree = {};
  const stack: { indent: number; node: Tree }[] = [{ indent: -1, node: root }];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/(^|\s)#.*$/, '');
    if (line.trim() === '') continue;
    const indent = line.length - line.trimStart().length;
    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line.trim());
    if (!match) throw new Error(`Unsupported YAML line: ${line}`);
    const [, key, value = ''] = match;
    while (stack.length > 1 && indent <= (stack[stack.length - 1]?.indent ?? -1)) {
      stack.pop();
    }
    const parent = stack[stack.length - 1]?.node;
    if (!parent || key === undefined) throw new Error('Malformed YAML');
    if (value === '') {
      const child: Tree = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else if (value.startsWith('[')) {
      const flow = /^\[(.*)\]$/.exec(value);
      if (!flow) throw new Error(`Unsupported YAML flow sequence: ${line}`);
      const inner = (flow[1] ?? '').trim();
      parent[key] = inner === '' ? [] : inner.split(',').map((item) => parseScalar(item.trim()));
    } else {
      parent[key] = parseScalar(value);
    }
  }
  return root;
}

const configPath = fileURLToPath(new URL('../../../config/cerbos.yaml', import.meta.url));
const productionConfigPath = fileURLToPath(
  new URL('../../../config/cerbos.production.yaml', import.meta.url),
);

function readConfig(path: string): Tree {
  return parseSimpleYaml(readFileSync(path, 'utf8'));
}

function isTree(value: Tree[string] | undefined): value is Tree {
  return value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

// The only keys allowed to differ between the local and the production engine
// configuration: the audit backend keys (048 design D10) and the server listen
// addresses, which production binds to loopback while the local Docker setup
// publishes the ports (046 design D7, Q50).
function withoutAllowedDifferences(config: Tree): Tree {
  const copy = structuredClone(config);
  const audit = copy['audit'];
  if (isTree(audit)) {
    delete audit['backend'];
    delete audit['local'];
    delete audit['file'];
  }
  const server = copy['server'];
  if (isTree(server)) {
    delete server['httpListenAddr'];
    delete server['grpcListenAddr'];
  }
  return copy;
}

describe('Cerbos deployment config (config/cerbos.yaml)', () => {
  const config = parseSimpleYaml(readFileSync(configPath, 'utf8'));

  it('sets engine.strictEvaluation to true (a CEL error denies the whole action)', () => {
    const engine = config['engine'] as Tree;
    expect(engine['strictEvaluation']).toBe(true);
  });

  it('sets audit.decisionLogsEnabled to true so denies are visible', () => {
    const audit = config['audit'] as Tree;
    expect(audit['decisionLogsEnabled']).toBe(true);
  });

  it('sets audit.accessLogsEnabled to false', () => {
    const audit = config['audit'] as Tree;
    expect(audit['accessLogsEnabled']).toBe(false);
  });

  it('uses the disk storage driver over the reviewed policies tree, without watching', () => {
    const storage = config['storage'] as Tree;
    const disk = storage['disk'] as Tree;
    expect(storage['driver']).toBe('disk');
    expect(disk['watchForChanges']).toBe(false);
  });
});

describe('The production engine configuration exports the decision log', () => {
  it('is equal to the local configuration except for the audit backend keys and the listen addresses', () => {
    const local = readConfig(configPath);
    const production = readConfig(productionConfigPath);
    expect(withoutAllowedDifferences(production)).toEqual(withoutAllowedDifferences(local));
  });

  it('binds the production engine to loopback only, on the HTTP and gRPC ports', () => {
    const server = readConfig(productionConfigPath)['server'] as Tree | undefined;
    expect(server).toBeDefined();
    expect(server?.['httpListenAddr']).toBe('127.0.0.1:3592');
    expect(server?.['grpcListenAddr']).toBe('127.0.0.1:3593');
  });

  it('keeps the local configuration on the listen addresses that the local Docker setup publishes', () => {
    const server = readConfig(configPath)['server'] as Tree | undefined;
    expect(server).toBeDefined();
    expect(server?.['httpListenAddr']).toBe(':3592');
    expect(server?.['grpcListenAddr']).toBe(':3593');
  });

  // 046 Q62: the engine sends anonymous usage telemetry to a third party unless
  // it is disabled; both files disable it, which keeps their parity.
  it.each([
    ['local', configPath],
    ['production', productionConfigPath],
  ])('the %s configuration disables the engine usage telemetry', (_name, path) => {
    const telemetry = readConfig(path)['telemetry'] as Tree | undefined;
    expect(telemetry).toBeDefined();
    expect(telemetry?.['disabled']).toBe(true);
  });

  it('writes the decision log to standard output through the file backend, with no local block', () => {
    const production = readConfig(productionConfigPath);
    const audit = production['audit'] as Tree;
    expect(audit['enabled']).toBe(true);
    expect(audit['backend']).toBe('file');
    const file = audit['file'] as Tree | undefined;
    expect(file).toBeDefined();
    expect(file?.['path']).toBe('stdout');
    expect(audit['local']).toBeUndefined();
  });

  it('keeps the local configuration on the local audit backend', () => {
    const local = readConfig(configPath);
    const audit = local['audit'] as Tree;
    expect(audit['backend']).toBe('local');
  });

  it.each([
    ['local', configPath],
    ['production', productionConfigPath],
  ])(
    'the %s configuration has decision logs on, access logs off, strict evaluation and disk storage without watch',
    (_name, path) => {
      const config = readConfig(path);
      const audit = config['audit'] as Tree;
      const engine = config['engine'] as Tree;
      const storage = config['storage'] as Tree;
      const disk = storage['disk'] as Tree;
      expect(audit['decisionLogsEnabled']).toBe(true);
      expect(audit['accessLogsEnabled']).toBe(false);
      expect(engine['strictEvaluation']).toBe(true);
      expect(storage['driver']).toBe('disk');
      expect(disk['watchForChanges']).toBe(false);
    },
  );

  // Cerbos 0.55 (internal/audit/metadata.go): when both includeMetadataKeys and
  // excludeMetadataKeys are empty, no request metadata key is written to the
  // audit log; a non-empty excludeMetadataKeys with an empty
  // includeMetadataKeys logs every other key. Both are therefore set
  // explicitly to empty lists.
  it.each([
    ['local', configPath],
    ['production', productionConfigPath],
  ])(
    'the %s configuration sets the audit metadata keys explicitly so that no request metadata key is logged',
    (_name, path) => {
      const audit = readConfig(path)['audit'] as Tree;
      expect(Object.hasOwn(audit, 'includeMetadataKeys')).toBe(true);
      expect(Object.hasOwn(audit, 'excludeMetadataKeys')).toBe(true);
      expect(audit['includeMetadataKeys']).toEqual([]);
      expect(audit['excludeMetadataKeys']).toEqual([]);
    },
  );
});
