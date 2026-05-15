#!/usr/bin/env node
/**
 * One-off: sync auth.identities.email + identity_data->>'email' to match
 * the current auth.users.email for the sysadmin user. Necessary because
 * /auth/v1/admin/users PUT updates auth.users.email but does NOT update
 * the linked identity row, which breaks signInWithPassword.
 */

import pg from 'pg'
import { config as dotenvConfig } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenvConfig({ path: resolve(__dirname, '..', '.env') })

const projectRef = process.env.SUPABASE_PROJECT_REF
const password = process.env.SUPABASE_DB_PASSWORD
if (!projectRef || !password) {
  console.error('Missing SUPABASE_PROJECT_REF or SUPABASE_DB_PASSWORD')
  process.exit(1)
}

const userId = process.argv[2]
if (!userId) {
  console.error('Usage: node scripts/sync-identity-email.mjs <user-id>')
  process.exit(1)
}

const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
await client.connect()

try {
  const before = await client.query(
    `select u.id, u.email as user_email, i.id as identity_id, i.email as identity_email,
            i.identity_data->>'email' as identity_data_email,
            i.provider
       from auth.users u
       join auth.identities i on i.user_id = u.id
      where u.id = $1`,
    [userId],
  )
  console.log('--- BEFORE ---')
  console.table(before.rows)

  if (before.rows.length === 0) {
    throw new Error('No identity rows for that user')
  }
  const { user_email } = before.rows[0]

  const upd = await client.query(
    `update auth.identities
        set email         = $1,
            identity_data = jsonb_set(
                              jsonb_set(
                                coalesce(identity_data, '{}'::jsonb),
                                '{email}', to_jsonb($1::text), true),
                              '{email_verified}', to_jsonb(true), true),
            updated_at    = now()
      where user_id = $2
        and provider = 'email'
      returning id as identity_id, email, identity_data->>'email' as identity_data_email`,
    [user_email, userId],
  )
  console.log('--- UPDATED ---')
  console.table(upd.rows)

  const after = await client.query(
    `select u.id, u.email as user_email, i.id as identity_id, i.email as identity_email,
            i.identity_data->>'email' as identity_data_email
       from auth.users u
       join auth.identities i on i.user_id = u.id
      where u.id = $1`,
    [userId],
  )
  console.log('--- AFTER ---')
  console.table(after.rows)
} finally {
  await client.end()
}
