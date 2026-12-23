/** The document of the contract, `openapi/integrations.openapi.json`, and its drift check (004 design D9). */
import { defineContractDocument } from '@tayzu/catalog/contract-document';

import { integrationsContract } from './contract-definition.js';

export const integrationsDocument = defineContractDocument({
  contract: integrationsContract,
  title: 'Tayzu Integrations API',
  name: 'integrations',
  ignoreFormatting: true,
});

export const OPENAPI_DOCUMENT_PATH = integrationsDocument.path;
export const generateOpenApiDocument = integrationsDocument.generate;
export const checkContract = integrationsDocument.check;
