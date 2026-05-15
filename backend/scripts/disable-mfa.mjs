#!/usr/bin/env node
/**
 * Emergency recovery hatch: disable email-OTP MFA on a profile so the user
 * can sign in with just their password. Use this if the MFA flow gets stuck
 * (e.g. SMTP outage, edge function regression) and you need to re-enter the
 * app to fix things.
 *
 * Usage: node scripts/disable-mfa.mjs <userId>
 *
 * What it does:
 *   - profiles.mfa_enabled := false
 *   - profiles.mfa_passed_until := null
 *   - marks all unconsumed login_mfa OTPs for the user as consumed
 *
 * The user can re-enable MFA from Profile -> "Enable email MFA" once you've
 * fixed the underlying problem.
 */

import pg from 'pg'
import { config as dotenvConfig } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenvConfig({ path: resolve(__dirname, '..', '.env') })

const userId = process.argv[2]
if (!userId) {
  console.error('Usage: node scripts/disable-mfa.mjs <userId>')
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
    `select id, user_id, role, mfa_enabled, mfa_passed_until
       from public.profiles where user_id = $1`,
    [userId],
  )
  console.log('--- BEFORE ---')
  console.table(before.rows)

  if (before.rows.length === 0) {
    throw new Error(`No profile found for user_id=${userId}`)
  }

  // Begin transaction so the profile flip and the OTP consume happen atomically.
  await client.query('begin')
  try {
    await client.query(
      `update public.profiles
          set mfa_enabled = false,
              mfa_passed_until = null
        where user_id = $1`,
      [userId],
    )
    const otpRes = await client.query(
      `update public.auth_email_otps
          set consumed_at = now()
        where user_id = $1
          and consumed_at is null`,
      [userId],
    )
    await client.query('commit')
    console.log(`MFA disabled. ${otpRes.rowCount} stale OTP row(s) consumed.`)
  } catch (e) {
    await client.query('rollback')
    throw e
  }

  const after = await client.query(
    `select id, user_id, role, mfa_enabled, mfa_passed_until
       from public.profiles where user_id = $1`,
    [userId],
  )
  console.log('--- AFTER ---')
  console.table(after.rows)
} finally {
  await client.end()
}
