import { sql, type SQL } from 'drizzle-orm';

/**
 * A stored date, or null. The shape comes first because PostgreSQL also reads
 * `now`, `infinity` and dates without an offset; `case` keeps the cast after both.
 */
export function storedInstant(text: SQL): SQL {
  return sql`(case when ${text} ~* '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
    and pg_input_is_valid(${text}, 'timestamptz')
    then ${text}::timestamptz end)`;
}
