import { sql, type SQL } from 'drizzle-orm';

export const textsOf = (values: readonly string[]): SQL => sql`${sql.param([...values])}::text[]`;
export const uuidsOf = (values: readonly string[]): SQL => sql`${sql.param([...values])}::uuid[]`;
