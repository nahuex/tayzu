/**
 * How a form is with what is written in it, which only the server knows (010 design D1). It is asked
 * for when the person stops writing, and an answer that is late is not used.
 */
import { keepPreviousData, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

export type FormAnswer = Awaited<ReturnType<ApiClient['workflows']['getForm']>>;
export type FieldAnswer = FormAnswer['fields'][number];

const PAUSE_MS = 300;
/** The answer is the same for the same values, until the workflow changes. */
const FRESH_MS = 30_000;

/** Which form. */
export interface FormSource {
  readonly workflow: string;
  readonly trigger: string;
}

type Given = Readonly<Record<string, unknown>>;

function formQuery(
  apiClient: Pick<ApiClient, 'workflows'>,
  { workflow, trigger }: FormSource,
  inputs: Given,
) {
  return queryOptions({
    queryKey: ['workflows', 'form', { workflow, trigger, inputs }],
    queryFn: ({ signal }) =>
      apiClient.workflows.getForm({ workflow, trigger, inputs: { ...inputs } }, { signal }),
    staleTime: FRESH_MS,
    // What somebody writes does not stay in memory.
    gcTime: FRESH_MS,
  });
}

export interface LiveForm {
  /** The last one. Undefined before the first. */
  readonly answer: FormAnswer | undefined;
  readonly error: unknown;
  readonly retry: () => void;
  /** With what is written now. Rejects when the server does not say it. */
  readonly latest: () => Promise<FormAnswer>;
  /** Nothing that was said counts any more. */
  readonly forget: () => void;
}

export function useLiveForm(source: FormSource, given: Given, isLive: boolean): LiveForm {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const written = JSON.stringify(given);
  const [asked, setAsked] = useState({ given, written });

  useEffect(() => {
    if (asked.written === written) return undefined;
    const timer = setTimeout(() => {
      setAsked({ given, written });
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [asked, given, written]);

  const query = useQuery({
    ...formQuery(apiClient, source, asked.given),
    enabled: isLive,
    placeholderData: keepPreviousData,
  });

  return {
    answer: isLive ? query.data : undefined,
    error: isLive ? query.error : null,
    retry: () => {
      void query.refetch();
    },
    latest: async () => {
      const answer = await queryClient.query(formQuery(apiClient, source, given));
      setAsked({ given, written });
      return answer;
    },
    forget: () => {
      void queryClient.invalidateQueries({
        queryKey: ['workflows', 'form', { workflow: source.workflow, trigger: source.trigger }],
      });
    },
  };
}
