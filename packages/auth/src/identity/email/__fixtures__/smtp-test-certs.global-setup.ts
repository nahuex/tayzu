import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

/**
 * Paths of the throwaway certificates the test relay uses (050 design D10).
 * Generated per run into a fresh temporary directory, never committed.
 */
export interface SmtpTestCertPaths {
  /** The test CA that tests trust. */
  readonly caCert: string;
  /** A `localhost` leaf (SAN `DNS:localhost`, `IP:127.0.0.1`) signed by the test CA. */
  readonly localhostCert: string;
  readonly localhostKey: string;
  /** The host name of the other leaf. */
  readonly otherHostName: string;
  /** A leaf for `otherHostName` signed by the test CA. */
  readonly otherHostCert: string;
  readonly otherHostKey: string;
  /** A second CA that tests never trust. */
  readonly untrustedCaCert: string;
  /** A `localhost` leaf signed by the untrusted CA. */
  readonly untrustedLocalhostCert: string;
  readonly untrustedLocalhostKey: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    smtpTestCerts: SmtpTestCertPaths;
  }
}

const OTHER_HOST_NAME = 'other-host.test';

function openssl(args: readonly string[]): void {
  execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

function assertOpensslAvailable(): void {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch (error) {
    throw new Error(
      'The @tayzu/auth unit tests need `openssl` on PATH to generate the test relay ' +
        'certificates (050 design D10). Install OpenSSL and run the tests again.',
      { cause: error },
    );
  }
}

function newKeyArgs(keyPath: string): string[] {
  return [
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    keyPath,
  ];
}

function createCa(dir: string, name: string, commonName: string): { cert: string; key: string } {
  const cert = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  openssl([
    'req',
    '-x509',
    ...newKeyArgs(key),
    '-out',
    cert,
    '-days',
    '2',
    '-subj',
    `/CN=${commonName}`,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);
  return { cert, key };
}

function createLeaf(
  dir: string,
  name: string,
  ca: { cert: string; key: string },
  commonName: string,
  subjectAltName: string,
): { cert: string; key: string } {
  const cert = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  const csr = join(dir, `${name}.csr`);
  const ext = join(dir, `${name}.ext`);
  writeFileSync(
    ext,
    [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature',
      'extendedKeyUsage=serverAuth',
      `subjectAltName=${subjectAltName}`,
      '',
    ].join('\n'),
  );
  openssl(['req', '-new', ...newKeyArgs(key), '-out', csr, '-subj', `/CN=${commonName}`]);
  openssl([
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    ca.cert,
    '-CAkey',
    ca.key,
    '-set_serial',
    `0x${randomBytes(8).toString('hex')}`,
    '-days',
    '2',
    '-sha256',
    '-extfile',
    ext,
    '-out',
    cert,
  ]);
  return { cert, key };
}

/**
 * Vitest global setup of `@tayzu/auth (unit)`: generates the test relay
 * certificates and provides their paths as `smtpTestCerts`. The directory is
 * removed at teardown.
 */
export default function setup(project: TestProject): () => void {
  assertOpensslAvailable();
  const dir = mkdtempSync(join(tmpdir(), 'tayzu-smtp-certs-'));
  try {
    const ca = createCa(dir, 'ca', 'Tayzu Test CA');
    const localhost = createLeaf(dir, 'localhost', ca, 'localhost', 'DNS:localhost,IP:127.0.0.1');
    const otherHost = createLeaf(dir, 'other-host', ca, OTHER_HOST_NAME, `DNS:${OTHER_HOST_NAME}`);
    const untrustedCa = createCa(dir, 'untrusted-ca', 'Tayzu Untrusted Test CA');
    const untrustedLocalhost = createLeaf(
      dir,
      'untrusted-localhost',
      untrustedCa,
      'localhost',
      'DNS:localhost,IP:127.0.0.1',
    );
    project.provide('smtpTestCerts', {
      caCert: ca.cert,
      localhostCert: localhost.cert,
      localhostKey: localhost.key,
      otherHostName: OTHER_HOST_NAME,
      otherHostCert: otherHost.cert,
      otherHostKey: otherHost.key,
      untrustedCaCert: untrustedCa.cert,
      untrustedLocalhostCert: untrustedLocalhost.cert,
      untrustedLocalhostKey: untrustedLocalhost.key,
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return () => {
    rmSync(dir, { recursive: true, force: true });
  };
}
