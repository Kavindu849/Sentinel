#!/usr/bin/env node
/**
 * One-off helper: applies backend/supabase/seed.sql to the linked Supabase
 * project using a direct Postgres connection.
 *
 * Reads SUPABASE_PROJECT_REF from backend/.env and SUPABASE_DB_PASSWORD from
 * either backend/.env or the process environment.
 */

import pg from 'pg'
import { readFile } from 'node:fs/promises'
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

const seedPath = resolve(__dirname, '..', 'supabase', 'seed.sql')
const sql = await readFile(seedPath, 'utf8')

// Direct connection. Requires IPv6 from your network for the free tier.
const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
await client.connect()
try {
  console.log('Applying seed.sql...')
  await client.query(sql)
  console.log('Seed applied.')
} finally {
  await client.end()
}
