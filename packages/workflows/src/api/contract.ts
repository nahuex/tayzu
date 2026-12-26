/** The document of the contract, `openapi/workflows.openapi.json`, and its drift check (006 design D12). */
import { defineContractDocument } from '@tayzu/catalog/contract-document';

import { workflowsContract } from './contract-definition.js';

export const workflowsDocument = defineContractDocument({
  contract: workflowsContract,
  title: 'Tayzu Workflows API',
  name: 'workflows',
  ignoreFormatting: true,
});

export const OPENAPI_DOCUMENT_PATH = workflowsDocument.path;
export const generateOpenApiDocument = workflowsDocument.generate;
export const checkContract = workflowsDocument.check;
