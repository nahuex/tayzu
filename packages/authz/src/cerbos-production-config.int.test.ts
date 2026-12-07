/**
 * Task 9.2 of openspec/changes/archive/2026-11-30-048-production-hardening (design D10, G3, Q15):
 * "The pinned image accepts the production file and writes decisions to
 * stdout".
 *
 * A throwaway Cerbos container runs the pinned image by digest (the one digest
 * `.github/workflows/ci.yml` pins, read from it) with
 * `config/cerbos.production.yaml` and the real `policies/` tree, both mounted
 * read-only. Docker picks free host ports (`-p 127.0.0.1::<port>`), read back
 * with `docker port`, so the test never collides with the shared `tayzu-cerbos`
 * container on 3592/3593.
 *
 * One `CheckResources` call is made with request metadata set (an extra gRPC
 * metadata header through the client's `headers` request option), against
 * resource kind `catalog_blueprint`, which the real policies decide (an admin
 * of the same tenant may `create`). The test then reads the container's
 * standard output only (`docker logs` writes the container's stdout to its own
 * stdout and the container's stderr to its own stderr), finds the decision
 * record of that call by its request id, principal id and resource id, and
 * asserts that no request metadata key or value is in it (design D10: both
 * `includeMetadataKeys` and `excludeMetadataKeys` are empty).
 *
 * No production symbol is assumed beyond `createCerbosClient` and
 * `buildAttributes`, which exist.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildAttributes } from './attributes.js';
import { createCerbosClient, type CerbosClient } from './client.js';

const CI_WORKFLOW = fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url));

/**
 * The one Cerbos digest `.github/workflows/ci.yml` pins (046 design D7), read rather than
 * written a second time here, so this test always runs the engine CI runs.
 */
function ciCerbosDigest(): string {
  const workflow = readFileSync(CI_WORKFLOW, 'utf8');
  const digests = new Set(
    [...workflow.matchAll(/ghcr\.io\/cerbos\/cerbos(?::[\w.-]+)?@(sha256:[0-9a-f]{64})/g)].map(
      (match) => match[1] ?? '',
    ),
  );
  const [digest, ...others] = [...digests];
  if (digest === undefined || others.length > 0) {
    throw new Error(`ci.yml pins ${String(digests.size)} Cerbos digests, expected exactly one`);
  }
  return digest;
}

const CERBOS_IMAGE = `ghcr.io/cerbos/cerbos@${ciCerbosDigest()}`;

const PRODUCTION_CONFIG = fileURLToPath(
  new URL('../../../config/cerbos.production.yaml', import.meta.url),
);
const POLICIES_DIR = fileURLToPath(new URL('../../../policies/', import.meta.url));

/** The metadata header the check sends; neither its key nor its value may be logged. */
const METADATA_KEY = 'x-tayzu-audit-marker';

function docker(args: readonly string[]): string {
  return execFileSync('docker', [...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8');
}

/** The host port Docker bound for a container port, from `docker port`. */
function hostPort(containerName: string, containerPort: number): string {
  const output = docker(['port', containerName, `${String(containerPort)}/tcp`]);
  const match = /:(\d+)\s*$/m.exec(output.trim());
  if (match?.[1] === undefined) {
    throw new Error(`no host port bound for ${String(containerPort)}/tcp: ${output}`);
  }
  return match[1];
}

/** Parses every JSON object line of a log stream; other lines are skipped. */
function jsonLines(stream: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of stream.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        records.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Not a JSON record: not a decision log line.
    }
  }
  return records;
}

describe('Cerbos production configuration (048 task 9.2, design D10)', () => {
  const containerName = `tayzu-cerbos-production-config-${randomUUID()}`;
  let authz: CerbosClient | undefined;

  beforeAll(async () => {
    docker([
      'run',
      '-d',
      '--name',
      containerName,
      '-p',
      '127.0.0.1::3592',
      '-p',
      '127.0.0.1::3593',
      '-e',
      'CERBOS_NO_TELEMETRY=1',
      '-v',
      `${POLICIES_DIR}:/policies:ro`,
      '-v',
      `${PRODUCTION_CONFIG}:/config/.cerbos.yaml:ro`,
      CERBOS_IMAGE,
      'server',
      '--config=/config/.cerbos.yaml',
      // 046 design D7, Q50: the production file binds the engine to loopback,
      // which a published port cannot reach, so this harness overrides only the
      // listen addresses. The loopback binding itself is covered by
      // `config.test.ts` and `scripts/ci/image-smoke.sh`.
      '--set=server.httpListenAddr=:3592',
      '--set=server.grpcListenAddr=:3593',
    ]);
    const httpPort = hostPort(containerName, 3592);
    const grpcPort = hostPort(containerName, 3593);

    const deadline = Date.now() + 30_000;
    for (;;) {
      const healthy = await fetch(`http://127.0.0.1:${httpPort}/_cerbos/health`).then(
        (response) => response.ok,
        () => false,
      );
      if (healthy) break;
      if (Date.now() > deadline) {
        let logs = '';
        try {
          logs = execFileSync('docker', ['logs', containerName], {
            stdio: ['ignore', 'pipe', 'pipe'],
          }).toString('utf8');
        } catch {
          // Best effort only.
        }
        throw new Error(`Cerbos with the production configuration did not become healthy\n${logs}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    authz = createCerbosClient({ address: `127.0.0.1:${grpcPort}`, tls: false });
  }, 60_000);

  afterAll(() => {
    authz?.close();
    execFileSync('docker', ['rm', '-f', containerName], { stdio: 'pipe' });
  });

  it('The pinned image accepts the production file and writes decisions to stdout: one check with request metadata has its decision record on stdout, with no metadata key in it', async () => {
    if (authz === undefined) throw new Error('Cerbos client not initialised');

    const tenantId = randomUUID();
    const requestId = `req-${randomUUID()}`;
    const principalId = `principal-${randomUUID()}`;
    const resourceId = `resource-${randomUUID()}`;
    const metadataValue = `metadata-value-${randomUUID()}`;

    const response = await authz.checkResources(
      {
        requestId,
        principal: {
          id: principalId,
          roles: ['admin'],
          attr: buildAttributes(tenantId, { teams: [], moderatedBlueprints: [] }),
        },
        resources: [
          {
            resource: {
              kind: 'catalog_blueprint',
              id: resourceId,
              attr: buildAttributes(tenantId, {}),
            },
            actions: ['create'],
          },
        ],
      },
      { headers: { [METADATA_KEY]: metadataValue } },
    );
    // The real policies decide this check: an admin of the same tenant may create.
    expect(response.results[0]?.isAllowed('create')).toBe(true);

    // The container's standard output only (stderr is captured separately and ignored).
    let record: Record<string, unknown> | undefined;
    let stdout: string;
    const deadline = Date.now() + 15_000;
    for (;;) {
      stdout = docker(['logs', containerName]);
      record = jsonLines(stdout).find((candidate) => {
        const text = JSON.stringify(candidate);
        return text.includes(requestId) && text.includes(principalId) && text.includes(resourceId);
      });
      if (record !== undefined || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    expect(
      record,
      `no decision record for request ${requestId} on the container's stdout`,
    ).toBeDefined();
    const decision = record ?? {};
    // It is a decision record of a CheckResources call, not an access log line.
    expect(decision).toHaveProperty('checkResources');
    expect(decision['log.kind']).toBe('decision');

    // No request metadata key (the sent header or the transport's own) and no value.
    const text = JSON.stringify(decision);
    expect(text).not.toContain(METADATA_KEY);
    expect(text).not.toContain(metadataValue);
    const metadata = decision['metadata'];
    if (metadata !== undefined) {
      expect(metadata).toEqual({});
    }
    // The metadata value appears nowhere on stdout either.
    expect(stdout).not.toContain(metadataValue);
  });
});
