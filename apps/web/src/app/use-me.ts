import { useQuery } from '@tanstack/react-query';

import { useAuthClient } from '../api/auth-client-context.js';
import type { Me } from '../api/auth-client.js';

import { sessionQueryOptions } from './session-gate.js';

/** The session of a page behind the gate, which has read it. The shell keeps it fresh. */
export function useMe(): Me | undefined {
  return useQuery({ ...sessionQueryOptions(useAuthClient()), enabled: false }).data;
}
