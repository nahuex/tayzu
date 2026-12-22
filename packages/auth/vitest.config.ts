import { fileURLToPath } from 'node:url';
import { definePackageConfig } from '../../vitest.shared.ts';

// The SMTP test relay's certificates, generated with openssl per run (050 D10, task 1.3).
const smtpTestCerts = fileURLToPath(
  new URL('./src/identity/email/__fixtures__/smtp-test-certs.global-setup.ts', import.meta.url),
);

export default definePackageConfig('auth', { unitGlobalSetup: [smtpTestCerts] });
