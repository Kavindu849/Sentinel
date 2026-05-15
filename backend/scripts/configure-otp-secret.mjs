#!/usr/bin/env node
/**
 * One-off helper: pushes the OTP_SIGNING_SECRET from backend/.env into
 * Supabase Vault under the name `app_otp_signing_secret`, so the
 * public.verify_email_otp RPC (migration 20260509000000) can read it via
 * vault.decrypted_secrets on every verify call.
 *
 * Why Vault and not a custom GUC
 * ------------------------------
 * The first cut of this script used `alter database postgres set
 * app.otp_signing_secret = '...'`. Hosted Supabase rejects that with
 *   ERROR: 42501: permission denied to set parameter "app.otp_signing_secret"
 * because the dashboard's `postgres` role is not a real superuser anymore
 * (Supabase reserves that for `supabase_admin`, which clients can't use).
 * Vault is the supported escape hatch: vault.create_secret() is a
 * SECURITY DEFINER function that the dashboard role IS allowed to call,
 * and the matching read view (vault.decrypted_secrets) is readable by the
 * `postgres` role our SECURITY DEFINER RPC runs as.
 *
 * Usage
 * -----
 *   # one-off (powershell):
 *   $env:SUPABASE_DB_PASSWORD = '<your project db password>'
 *   node scripts/configure-otp-secret.mjs
 *
 *   # or via npm:
 *   npm run configure-otp-secret
 *
 * If SUPABASE_DB_PASSWORD is missing, the script does NOT silently exit:
 * it prints the exact SQL (with the real secret value substituted) for
 * you to paste into the Supabase Dashboard SQL editor. That keeps the
 * "I don't have the DB password handy" path one click away from done.
 *
 * The script (and the printed fallback) is idempotent: re-running it
 * with a different secret will UPDATE the existing vault row in place,
 * which immediately invalidates every in-flight OTP (because the new
 * HMAC key won't match the codes already stored under the old key).
 * That's the desired behaviour for secret rotation.
 */

// pg is loaded lazily below — the print-SQL fallback must work even on a
// fresh checkout where `npm install` hasn't been run, so we don't want a
// missing pg module to block the user from getting the SQL block they can
// paste into the Supabase SQL editor.
import { config as dotenvConfig } from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenvConfig({ path: resolve(__dirname, '..', '.env') })

const projectRef = process.env.SUPABASE_PROJECT_REF
const secret = process.env.OTP_SIGNING_SECRET
const password = process.env.SUPABASE_DB_PASSWORD

if (!projectRef) {
  console.error('Missing SUPABASE_PROJECT_REF in backend/.env')
  process.exit(1)
}
if (!secret) {
  console.error('Missing OTP_SIGNING_SECRET in backend/.env')
  process.exit(1)
}
if (secret.length < 32) {
  console.error(
    `OTP_SIGNING_SECRET is too short (${secret.length} chars). The RPC requires >=32; ` +
      'generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
  )
  process.exit(1)
}

const SECRET_NAME = 'app_otp_signing_secret'
const SECRET_DESCRIPTION = 'HMAC key for public.verify_email_otp RPC; must match the request-email-otp Edge Function OTP_SIGNING_SECRET env var.'

// Single-quote-escape the secret for safe inclusion in the SQL we send /
// print. The current value is hex so escaping is a no-op, but doing it
// this way keeps both the direct-apply and the printed-fallback paths safe
// for any future secret value (including ones with apostrophes).
const sqlSecret = `'${secret.replace(/'/g, "''")}'`
const sqlName = `'${SECRET_NAME.replace(/'/g, "''")}'`
const sqlDescription = `'${SECRET_DESCRIPTION.replace(/'/g, "''")}'`

// Idempotent upsert: create_secret on first run, update_secret on every
// subsequent run with the same name. Wrapped in a DO block so the dashboard
// SQL editor accepts the whole thing as one click.
const sqlBlock =
`do $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = ${sqlName};
  if v_id is null then
    perform vault.create_secret(${sqlSecret}, ${sqlName}, ${sqlDescription});
  else
    perform vault.update_secret(v_id, ${sqlSecret}, ${sqlName}, ${sqlDescription});
  end if;
end$$;`

if (!password) {
  console.error('SUPABASE_DB_PASSWORD is not set in your environment.')
  console.error('')
  console.error(
    'Either set it and re-run this script (it will run the SQL for you), ' +
      'or paste the following block into Supabase Dashboard -> SQL editor and click Run:',
  )
  console.error('')
  console.error('--- BEGIN SQL ---')
  console.error(sqlBlock)
  console.error('--- END SQL ---')
  console.error('')
  console.error('After running, verify in the SQL editor with:')
  console.error(`  select name, length(decrypted_secret) as len from vault.decrypted_secrets where name = ${sqlName};`)
  console.error('')
  console.error(`Expected: name=${SECRET_NAME}  len=${secret.length}`)
  process.exit(1)
}

let pg
try {
  ({ default: pg } = await import('pg'))
} catch (e) {
  console.error(
    "ERROR: SUPABASE_DB_PASSWORD is set but the `pg` package is not installed. " +
      "Run `npm install` in backend/ first (pg is a devDependency), or unset " +
      "SUPABASE_DB_PASSWORD to fall back to the print-the-SQL flow.",
  )
  console.error(`(underlying error: ${(e && e.message) || e})`)
  process.exit(1)
}

const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
console.log(`Connecting to db.${projectRef}.supabase.co ...`)
await client.connect()
try {
  console.log(`Upserting vault secret '${SECRET_NAME}' ...`)
  await client.query(sqlBlock)

  // Verify in the same connection — vault.decrypted_secrets reflects writes
  // immediately, no PostgREST reload or new session needed.
  const { rows } = await client.query(
    `select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1`,
    [SECRET_NAME],
  )
  const got = rows[0]?.decrypted_secret ?? null
  if (got === secret) {
    console.log(`OK: vault secret '${SECRET_NAME}' is set and matches OTP_SIGNING_SECRET in backend/.env.`)
  } else if (got == null) {
    console.error(
      `ERROR: vault secret '${SECRET_NAME}' was not found after the upsert. ` +
        'The DO block may have raised silently — re-run with `node --trace-warnings` ' +
        'or paste the block into the SQL editor to see the error.',
    )
    process.exit(2)
  } else {
    console.error(
      `ERROR: vault secret '${SECRET_NAME}' exists but does not match OTP_SIGNING_SECRET. ` +
        `Got first 6 chars: ${got.slice(0, 6)}...; expected: ${secret.slice(0, 6)}...`,
    )
    process.exit(3)
  }
} finally {
  await client.end()
}
