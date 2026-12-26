/** The keys of the environment for the workflows (006 design D10, D11). An error has no value. */
import { type CallbackKeys, readCallbackKeys } from './callbacks/token.js';
import {
  type PrivateVaultKeys,
  type PublicVaultKey,
  readPrivateKeys,
  readPublicKey,
} from './secrets/vault.js';

/** What the API has: it locks a secret and cannot open it, and it checks the token of a report. */
export interface WorkflowApiKeys {
  readonly secrets: PublicVaultKey;
  readonly callbacks: CallbackKeys;
}

/** What the worker has: it opens the secrets, and it makes the tokens. */
export interface WorkflowWorkerKeys {
  readonly secrets: PrivateVaultKeys;
  readonly callbacks: CallbackKeys;
}

type Env = Readonly<Record<string, string | undefined>>;

const PUBLIC_KEY = 'WORKFLOW_SECRETS_PUBLIC_KEY';
const PRIVATE_KEY = 'WORKFLOW_SECRETS_PRIVATE_KEY';
const PREVIOUS_PRIVATE_KEY = 'WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS';
const CALLBACK_KEY = 'WORKFLOW_CALLBACK_KEY';
const PREVIOUS_CALLBACK_KEY = 'WORKFLOW_CALLBACK_KEY_PREVIOUS';

function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === '' ? undefined : value;
}

/** Many tools can keep a variable only in one line. */
const readPem = (env: Env, name: string) => read(env, name)?.replaceAll('\\n', '\n');

/** A process does not start with a key of the other. */
function refuse(env: Env, owner: string, names: readonly string[]): void {
  const refused = names.filter((name) => read(env, name) !== undefined);
  if (refused.length > 0) throw new Error(`The ${owner} must not receive ${refused.join(', ')}`);
}

function missing(names: readonly string[]): Error {
  return new Error(`The workflows need all of their keys. Missing: ${names.join(', ')}`);
}

/** What the library says of a key can have part of it. */
function parseKey<Key>(name: string, parse: () => Key): Key {
  try {
    return parse();
  } catch {
    throw new Error(`${name} is not a valid key`);
  }
}

function parseCallbackKeys(env: Env, current: string): CallbackKeys {
  const previous = read(env, PREVIOUS_CALLBACK_KEY);
  parseKey(CALLBACK_KEY, () => readCallbackKeys(current));
  return parseKey(PREVIOUS_CALLBACK_KEY, () => readCallbackKeys(current, previous));
}

/** `null` when none is set: secrets and reports are not available, and the rest works. */
export function parseWorkflowApiKeys(env: Env): WorkflowApiKeys | null {
  refuse(env, 'API', [PRIVATE_KEY, PREVIOUS_PRIVATE_KEY]);
  const publicKey = readPem(env, PUBLIC_KEY);
  const callbackKey = read(env, CALLBACK_KEY);
  if (publicKey === undefined && callbackKey === undefined) return null;
  if (publicKey === undefined) throw missing([PUBLIC_KEY]);
  if (callbackKey === undefined) throw missing([CALLBACK_KEY]);
  return {
    secrets: parseKey(PUBLIC_KEY, () => readPublicKey(publicKey)),
    callbacks: parseCallbackKeys(env, callbackKey),
  };
}

export function parseWorkflowWorkerKeys(env: Env): WorkflowWorkerKeys {
  const privateKey = readPem(env, PRIVATE_KEY);
  const callbackKey = read(env, CALLBACK_KEY);
  if (privateKey === undefined || callbackKey === undefined) {
    throw missing([
      ...(privateKey === undefined ? [PRIVATE_KEY] : []),
      ...(callbackKey === undefined ? [CALLBACK_KEY] : []),
    ]);
  }
  const previous = readPem(env, PREVIOUS_PRIVATE_KEY);
  parseKey(PRIVATE_KEY, () => readPrivateKeys(privateKey));
  return {
    secrets: parseKey(PREVIOUS_PRIVATE_KEY, () => readPrivateKeys(privateKey, previous)),
    callbacks: parseCallbackKeys(env, callbackKey),
  };
}
