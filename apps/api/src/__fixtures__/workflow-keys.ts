/** The keys that `createApp` takes for the workflows (006 design D10, D11), made for one run. */
import {
  callbackKeyText,
  vaultPair,
} from '../../../../packages/workflows/src/secrets/__fixtures__/keys.js';
import { readCallbackKeys } from '../../../../packages/workflows/src/callbacks/token.js';
import { readPublicKey } from '../../../../packages/workflows/src/secrets/vault.js';

export function workflowKeys() {
  return {
    secrets: readPublicKey(vaultPair().publicKey),
    callbacks: readCallbackKeys(callbackKeyText(), callbackKeyText()),
  };
}
