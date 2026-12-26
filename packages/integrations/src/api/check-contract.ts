/** `pnpm contract:check`: fails when `openapi/integrations.openapi.json` is not the one of the contract. */
import { reportContractCheck } from '@tayzu/catalog/contract-document';

import { integrationsDocument } from './contract.js';

await reportContractCheck(integrationsDocument);
