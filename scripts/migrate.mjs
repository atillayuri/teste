import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

const url = process.env.DATABASE_URL?.trim() ?? ''
if (!url) {
  console.log('No DATABASE_URL; skipping migrate (local PGlite applies migrations on first query).')
  process.exit(0)
}

const files = (await readdir('migrations').catch(() => []))
  .filter((f) => f.endsWith('.sql'))
  .sort()

const client = new pg.Client({ connectionString: url })
await client.connect()
try {
  await client.query(
    'create table if not exists schema_migrations (name text primary key)',
  )
  const { rows } = await client.query('select name from schema_migrations')
  const done = new Set(rows.map((r) => r.name))
  for (const file of files.filter((f) => !done.has(f))) {
    const migration = await readFile(`migrations/${file}`, 'utf8')
    // Run statements one-by-one — some hosted Postgres proxies reject multi-statement queries.
    const statements = migration
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    await client.query('begin')
    try {
      for (const statement of statements) {
        await client.query(statement)
      }
      await client.query('insert into schema_migrations (name) values ($1)', [file])
      await client.query('commit')
      console.log('applied', file)
    } catch (error) {
      await client.query('rollback')
      throw error
    }
  }
} finally {
  await client.end()
}
