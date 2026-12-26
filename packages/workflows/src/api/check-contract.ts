/** `pnpm contract:check`: fails when `openapi/workflows.openapi.json` is not the one of the contract. */
import { reportContractCheck } from '@tayzu/catalog/contract-document';

import { workflowsDocument } from './contract.js';

await reportContractCheck(workflowsDocument);
