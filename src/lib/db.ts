import { readdir, readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

const databaseUrl = process.env.DATABASE_URL?.trim() ?? ''
const cache = globalThis as unknown as {
  dbPool?: pg.Pool
  dbMigrated?: Promise<void>
  dbLocal?: Promise<PGlite>
}

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (databaseUrl !== '') {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 })
    cache.dbMigrated ??= migratePool(cache.dbPool).catch((error: unknown) => {
      cache.dbMigrated = undefined
      throw error
    })
    await cache.dbMigrated
    return (await cache.dbPool.query(text, params)).rows as T[]
  }

  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined
    throw error
  })
  return (await (await cache.dbLocal).query<T>(text, params)).rows
}

async function migratePool(pool: pg.Pool): Promise<void> {
  await pool.query(
    'create table if not exists schema_migrations (name text primary key)',
  )
  const { rows } = await pool.query<{ name: string }>(
    'select name from schema_migrations',
  )
  const done = new Set(rows.map((r) => r.name))
  const files = (await readdir('migrations').catch(() => []))
    .filter((f) => f.endsWith('.sql'))
    .sort()
  for (const file of files.filter((f) => !done.has(f))) {
    const migration = await readFile(`migrations/${file}`, 'utf8')
    const statements = migration
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    const client = await pool.connect()
    try {
      await client.query('begin')
      for (const statement of statements) {
        await client.query(statement)
      }
      await client.query('insert into schema_migrations (name) values ($1)', [
        file,
      ])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }
}

async function startLocal(): Promise<PGlite> {
  const db = new PGlite(process.env.NODE_ENV === 'production' ? undefined : '.pglite')
  try {
    await db.exec(
      'create table if not exists schema_migrations (name text primary key)',
    )
    const done = new Set(
      (
        await db.query<{ name: string }>('select name from schema_migrations')
      ).rows.map((r) => r.name),
    )
    const files = (await readdir('migrations').catch(() => []))
      .filter((f) => f.endsWith('.sql'))
      .sort()
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, 'utf8')
      await db.transaction(async (tx) => {
        await tx.exec(migration)
        await tx.query('insert into schema_migrations (name) values ($1)', [file])
      })
    }
    return db
  } catch (error) {
    await db.close().catch(() => undefined)
    throw error
  }
}
