// Applies supabase/migrations/*.sql in order, once each.
// Run as Railway's pre-deploy command: node scripts/migrate.mjs
// Needs DATABASE_URL (Supabase -> Connect -> session pooler URI).
//
// Pre-deploy means the old version is still serving, so migrations that
// break it are held back here. Once the new version is live, run:
//   node scripts/migrate.mjs --after-deploy
// ponytail: no down-migrations, no checksums -- add if migrations start getting edited after ship.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'

const dir = path.join(process.cwd(), 'supabase', 'migrations')
const afterDeploy = process.argv.includes('--after-deploy')
// Upstream 0.8.2 requires these only once its code is running: 074 hides
// columns the previous version reads, which would stop it sending messages.
const HOLD_UNTIL_DEPLOYED = new Set([
  '071_guard_automation_loops.sql',
  '072_same_account_row_links.sql',
  '073_former_admin_access.sql',
  '074_hide_stored_secrets.sql',
])
const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is not set')

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await client.connect()

try {
  await client.query(
    'create table if not exists applied_migrations (name text primary key, applied_at timestamptz default now())',
  )
  const { rows } = await client.query('select name from applied_migrations')
  const done = new Set(rows.map((r) => r.name))
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()

  for (const name of files) {
    if (done.has(name)) continue
    if (HOLD_UNTIL_DEPLOYED.has(name) && !afterDeploy) {
      // Later files may build on this one, so stop rather than skip.
      console.log(`stopping before ${name}: run with --after-deploy once this version is live`)
      break
    }
    const sql = await readFile(path.join(dir, name), 'utf8')
    console.log(`applying ${name}`)
    await client.query('begin')
    try {
      await client.query(sql)
      await client.query('insert into applied_migrations (name) values ($1)', [name])
      await client.query('commit')
    } catch (err) {
      await client.query('rollback')
      throw new Error(`migration ${name} failed: ${err.message}`, { cause: err })
    }
  }
  console.log('migrations up to date')
} finally {
  await client.end()
}
