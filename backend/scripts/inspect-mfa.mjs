#!/usr/bin/env node
/**
 * Inspect the email-OTP MFA state across the project.
 *
 *   1. profiles.mfa_enabled / profiles.mfa_passed_until per user
 *   2. recent rows in public.auth_email_otps (latest 20), with status flags
 *
 * Useful when diagnosing "I'm not getting my code" or "the code says it's
 * already used" reports.
 *
 * Usage:  node scripts/inspect-mfa.mjs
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

const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
await client.connect()
try {
  console.log('\n--- profiles with MFA enabled ---')
  const { rows: profileRows } = await client.query(`
    select u.email,
           p.mfa_enabled,
           p.mfa_passed_until,
           case
             when p.mfa_passed_until is null then 'never'
             when p.mfa_passed_until > now() then 'active'
             else 'expired'
           end as mfa_window
      from public.profiles p
      join auth.users u on u.id = p.user_id
     where p.mfa_enabled = true
     order by u.email
  `)
  if (profileRows.length === 0) {
    console.log('  (no users have email MFA enabled)')
  } else {
    console.table(profileRows)
  }

  console.log('\n--- last 20 OTP rows ---')
  const { rows: otpRows } = await client.query(`
    select u.email,
           o.purpose,
           o.created_at,
           o.expires_at,
           o.consumed_at,
           o.attempts_remaining,
           case
             when o.consumed_at is not null then 'consumed'
             when o.expires_at <= now() then 'expired'
             when o.attempts_remaining <= 0 then 'locked'
             else 'pending'
           end as state
      from public.auth_email_otps o
      join auth.users u on u.id = o.user_id
     order by o.created_at desc
     limit 20
  `)
  if (otpRows.length === 0) {
    console.log('  (no OTP rows yet)')
  } else {
    console.table(otpRows)
  }

  console.log('\n--- legacy auth.mfa_factors (should be empty after migration 6) ---')
  const { rows: factorRows } = await client.query(`
    select u.email, f.factor_type, f.status, f.friendly_name, f.created_at
      from auth.mfa_factors f
      join auth.users u on u.id = f.user_id
     order by u.email, f.created_at
  `)
  if (factorRows.length === 0) {
    console.log('  (clean — no leftover TOTP factors)')
  } else {
    console.table(factorRows)
  }
} finally {
  await client.end()
}
