#!/usr/bin/env node
/**
 * One-off helper: marks every unconsumed login_mfa OTP for the given user as
 * consumed so the next sign-in flow starts with a clean slate. Useful when
 * the OTP table has accumulated stale rows from multiple aborted sign-in
 * attempts (e.g. cooldown collisions, manual testing).
 *
 * Usage: node scripts/reset-mfa.mjs <userId>
 *
 * Reads SUPABASE_PROJECT_REF + SUPABASE_DB_PASSWORD from backend/.env.
 *
 * NOTE: this only resets OTPs. mfa_enabled and mfa_passed_until are left
 * untouched, so the next sign-in still exercises the email-OTP flow.
 */

import pg from 'pg'
import { config as dotenvConfig } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenvConfig({ path: resolve(__dirname, '..', '.env') })

const userId = process.argv[2]
if (!userId) {
  console.error('Usage: node scripts/reset-mfa.mjs <userId>')
  process.exit(1)
}

const projectRef = process.env.SUPABASE_PROJECT_REF
const password = process.env.SUPABASE_DB_PASSWORD
if (!projectRef || !password) {
  console.error('Missing SUPABASE_PROJECT_REF or SUPABASE_DB_PASSWORD')
  process.exit(1)
}

const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
await client.connect()

try {
  const before = await client.query(
    `select count(*) filter (where consumed_at is null) as unconsumed,
            count(*) as total
       from public.auth_email_otps
      where user_id = $1`,
    [userId],
  )
  console.log('--- BEFORE ---')
  console.table(before.rows)

  const upd = await client.query(
    `update public.auth_email_otps
        set consumed_at = now()
      where user_id = $1
        and consumed_at is null
      returning id`,
    [userId],
  )
  console.log(`Marked ${upd.rowCount} OTP row(s) as consumed.`)

  const after = await client.query(
    `select count(*) filter (where consumed_at is null) as unconsumed,
            count(*) as total
       from public.auth_email_otps
      where user_id = $1`,
    [userId],
  )
  console.log('--- AFTER ---')
  console.table(after.rows)
} finally {
  await client.end()
}
