/**
 * Proves in GitHub who connects an installation of the App (004 design D2). The token of the person
 * is only a local variable: it is used for this proof and nothing keeps it.
 */
import type { GithubConfig } from './config.js';
import {
  type Answer,
  apiHeaders,
  createSend,
  GITHUB_HOSTS,
  type GithubHttpOptions,
  hasNextPage,
  isRedirect,
  readAnswer,
} from './http.js';
import { invalidAnswer, type JsonObject, readIdentified, readObject, readText } from './shape.js';

const INSTALLATION_ID = /^[1-9]\d{0,15}$/;
const PAGE_SIZE = 100;
/** Nobody reaches this many installations. It only bounds the requests. */
const MAX_PAGES = 20;

export interface GithubConnectionOptions extends GithubHttpOptions {
  readonly config: GithubConfig;
}

export interface ProofInput {
  readonly code: string;
  /** What the browser brings. It is not trusted. */
  readonly installationId: string;
  readonly signal?: AbortSignal;
}

export interface ProvenInstallation {
  readonly externalId: string;
  readonly accountName: string;
}

export interface GithubConnection {
  /** Where a person installs the App. GitHub sends `state` back as it is. */
  installUrl: (state: string) => string;
  /**
   * `null` when GitHub does not confirm that the person owns the account of the installation. It
   * rejects with a `SourceError` when GitHub gives no usable answer.
   */
  prove: (input: ProofInput) => Promise<ProvenInstallation | null>;
}

export function createGithubConnection(options: GithubConnectionOptions): GithubConnection {
  const { config, baseUrls = GITHUB_HOSTS } = options;
  const send = createSend(options);

  /** `null` for a code that GitHub does not accept: it answers `200` with an `error`. */
  async function exchange(code: string, signal?: AbortSignal): Promise<string | null> {
    const answer = await send(new URL(`${baseUrls.web}/login/oauth/access_token`), {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
      }),
      signal,
    });
    if (isRedirect(answer)) throw invalidAnswer();
    const data = readObject(readAnswer(answer));
    return data['error'] === undefined ? readText(data['access_token']) : null;
  }

  async function ask(path: string, token: string, signal?: AbortSignal): Promise<Answer> {
    const answer = await send(new URL(`${baseUrls.api}${path}`), {
      method: 'GET',
      headers: apiHeaders(token),
      signal,
    });
    if (isRedirect(answer)) throw invalidAnswer();
    return answer;
  }

  /** The account of the installation, when it is one of those that the person can reach. */
  async function findAccount(
    installationId: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<(JsonObject & { id: number }) | null> {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const path = `/user/installations?per_page=${String(PAGE_SIZE)}&page=${String(page)}`;
      const answer = await ask(path, token, signal);
      const { installations } = readObject(readAnswer(answer));
      if (!Array.isArray(installations)) throw invalidAnswer();
      const found = installations
        .map(readIdentified)
        .find(({ id }) => String(id) === installationId);
      if (found !== undefined) return readIdentified(found['account']);
      if (!hasNextPage(answer)) return null;
    }
    return null;
  }

  /** The list also has the installations that a person can only read. */
  async function owns(
    account: JsonObject & { id: number },
    token: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (account['type'] === 'User') {
      const person = readIdentified(readAnswer(await ask('/user', token, signal)));
      return person.id === account.id;
    }
    if (account['type'] !== 'Organization') return false;
    const login = encodeURIComponent(readText(account['login']));
    const answer = await ask(`/user/memberships/orgs/${login}`, token, signal);
    if (answer.status === 403 || answer.status === 404) return false;
    const membership = readObject(readAnswer(answer));
    return membership['state'] === 'active' && membership['role'] === 'admin';
  }

  return {
    installUrl: (state) => {
      const slug = encodeURIComponent(config.appSlug);
      const url = new URL(`${baseUrls.web}/apps/${slug}/installations/new`);
      url.searchParams.set('state', state);
      return url.href;
    },
    prove: async ({ code, installationId, signal }) => {
      if (code === '' || !INSTALLATION_ID.test(installationId)) return null;
      const token = await exchange(code, signal);
      if (token === null) return null;
      const account = await findAccount(installationId, token, signal);
      if (account === null || !(await owns(account, token, signal))) return null;
      return { externalId: installationId, accountName: readText(account['login']) };
    },
  };
}
