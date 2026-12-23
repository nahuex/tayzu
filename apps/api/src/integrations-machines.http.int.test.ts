/**
 * Task 7.7 of 004-integrations-sdk-core, the parity of actors over HTTP: the token of a service
 * account and the one of an API key get what a person with the same role gets. Today that role is
 * always `member` (002 Q28), so the integrations refuse them all (design D9, Q6), and never with a
 * step-up, which is only for people.
 */
import {
  openIntegrationsApp,
  ORIGIN,
  randomIp,
  requestsFor,
  type Admin,
  type IntegrationsApp,
} from './__fixtures__/integrations-app.js';
import { randomUUID } from 'node:crypto';

import { createMachineCredential } from '@tayzu/auth/machine-credentials';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { csrfHeaders } from './__fixtures__/csrf.js';
import { testEmailOptions } from './__fixtures__/email-options.js';

let api: IntegrationsApp;
let admin: Admin;

beforeAll(async () => {
  api = await openIntegrationsApp({
    mountIdentityRoutes: true,
    identityTokenHmacSecret: 'mount-wiring-test-only-secret-0123456789-abcdef',
    email: testEmailOptions(),
  });
  admin = await api.newAdmin();
}, 120_000);
afterAll(async () => {
  await api.close();
}, 60_000);

async function exchange(clientId: unknown, clientSecret: unknown): Promise<string> {
  const response = await api.app.app.inject({
    method: 'POST',
    url: '/v1/auth/token',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-forwarded-for': randomIp(),
      ...csrfHeaders('POST'),
    },
    payload: JSON.stringify({ clientId, clientSecret }),
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ accessToken: string }>().accessToken;
}

const MACHINES: readonly [string, () => Promise<string>][] = [
  [
    'a service account',
    async () => {
      const { status, json } = await api.send(admin, {
        method: 'POST',
        url: '/v1/service-accounts',
        body: { identifier: `svc-int-${randomUUID().slice(0, 8)}` },
      });
      expect(status).toBeLessThan(300);
      return exchange(json['clientId'], json['clientSecret']);
    },
  ],
  [
    'an API key',
    async () => {
      const { id, secret } = await createMachineCredential(api.app.auth, {
        userId: admin.userId,
        organizationId: admin.tenantId,
        name: 'Integrations parity',
        actorKind: 'agent',
      });
      return exchange(id, secret);
    },
  ],
];

describe('the token of a machine gets what a member gets (task 7.7)', () => {
  it.each(MACHINES)(
    '%s',
    async (_name, tokenOf) => {
      const token = await tokenOf();
      const member = await api.newMember(admin);
      const integration = await api.seedIntegration(admin.tenantId);
      // It reaches the API: only the integrations refuse it.
      const catalog = await api.send({ token }, { method: 'GET', url: '/v1/blueprints' });
      expect(catalog.status).toBe(200);

      for (const [name, request] of Object.entries(requestsFor(integration))) {
        const machines = await api.send({ token }, request);
        const persons = await api.send(member, request);
        expect(machines.json['code'], name).toBe('AUTH_FORBIDDEN');
        expect([machines.status, machines.body], name).toEqual([persons.status, persons.body]);
      }
    },
    60_000,
  );
});
