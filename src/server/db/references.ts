import 'server-only';

import { is } from 'drizzle-orm';
import { getTableConfig, PgTable, type PgColumn } from 'drizzle-orm/pg-core';

import { schema } from '@/server/db';

/**
 * Every column with a foreign key to `target`, except in the `own` tables. Read
 * from the schema so that a table added later protects the rows it points at
 * without anybody having to remember the daily cleanup.
 */
export function referencesTo(target: PgTable, own: PgTable[] = []): PgColumn[] {
  return Object.values(schema).flatMap((table) => {
    if (!is(table, PgTable) || own.includes(table)) return [];
    return getTableConfig(table).foreignKeys.flatMap((key) => {
      const { columns, foreignTable } = key.reference();
      return foreignTable === target ? columns : [];
    });
  });
}
