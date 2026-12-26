/** Keys of the secrets and of the reports (006 design D10, D11), made for one run of the tests. */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

/** A pair of the environment, in PEM. */
export function vaultPair(): { readonly publicKey: string; readonly privateKey: string } {
  return generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

/** What `readCallbackKeys` reads. */
export const callbackKeyText = (): string => randomBytes(32).toString('base64');
