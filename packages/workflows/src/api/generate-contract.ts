/** `pnpm contract:generate`: writes `openapi/workflows.openapi.json`. Never edit that file by hand. */
import { workflowsDocument } from './contract.js';

await workflowsDocument.write();
