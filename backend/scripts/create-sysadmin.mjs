#!/usr/bin/env node
/**
 * Bootstrap a system_admin account.
 *
 * Usage:
 *   node scripts/create-sysadmin.mjs --email you@example.com --password 'StrongPass123!' [--name 'System Admin']
 *
 * Reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from backend/.env.
 *
 * Creates the auth user (email already confirmed), then promotes the profile to
 * role=system_admin, status=1, library_id=null.
 */

import { createClient } from '@supabase/supabase-js'
import { config as dotenvConfig } from 'dotenv'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenvConfig({ path: resolve(__dirname, '..', '.env') })

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    password: { type: 'string' },
    name: { type: 'string', default: 'System Administrator' },
  },
})

if (!values.email || !values.password) {
  console.error('Usage: node scripts/create-sysadmin.mjs --email <email> --password <password> [--name <name>]')
  process.exit(1)
}

const url = process.env.SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !serviceKey) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in backend/.env')
  process.exit(1)
}

const supabase = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

async function main() {
  console.log(`Creating sysadmin ${values.email}...`)
  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email: values.email,
    password: values.password,
    email_confirm: true,
    user_metadata: { full_name: values.name },
  })

  let userId = created?.user?.id
  if (createErr) {
    const msg = String(createErr.message ?? '').toLowerCase()
    const isDuplicate =
      msg.includes('already registered') ||
      msg.includes('already been registered') ||
      msg.includes('already exists') ||
      msg.includes('duplicate') ||
      msg.includes('user_already_exists')
    if (!isDuplicate) {
      console.error('createUser failed:', createErr.message)
      process.exit(1)
    }
    console.log('User already exists; locating...')
    const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 200 })
    const found = list?.users?.find((u) => u.email?.toLowerCase() === values.email.toLowerCase())
    if (!found) {
      console.error('Could not find existing user.')
      process.exit(1)
    }
    userId = found.id
    console.log('Resetting password to the supplied value...')
    const { error: pwErr } = await supabase.auth.admin.updateUserById(userId, {
      password: values.password,
      email_confirm: true,
      user_metadata: { full_name: values.name },
    })
    if (pwErr) {
      console.error('Password reset failed:', pwErr.message)
      process.exit(1)
    }
  }

  // Upsert the profile as system_admin / active.
  const { data: existing } = await supabase
    .from('profiles')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle()

  if (existing) {
    const { error: upErr } = await supabase
      .from('profiles')
      .update({
        role: 'system_admin',
        status: 1,
        library_id: null,
        full_name: values.name,
      })
      .eq('id', existing.id)
    if (upErr) {
      console.error('Update profile failed:', upErr.message)
      process.exit(1)
    }
  } else {
    const { error: insErr } = await supabase.from('profiles').insert({
      user_id: userId,
      role: 'system_admin',
      status: 1,
      library_id: null,
      full_name: values.name,
    })
    if (insErr) {
      console.error('Insert profile failed:', insErr.message)
      process.exit(1)
    }
  }

  console.log('Done. You can now sign in at /login with the credentials above.')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
