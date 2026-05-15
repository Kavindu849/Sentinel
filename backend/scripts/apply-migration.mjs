#!/usr/bin/env node
/**
 * One-off helper: applies a single migration file from
 * backend/supabase/migrations/ to the linked Supabase project using a direct
 * Postgres connection.
 *
 * Usage:  node scripts/apply-migration.mjs 20250101000005_unique_active_loan.sql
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

const fileArg = process.argv[2]
if (!fileArg) {
  console.error('Usage: node scripts/apply-migration.mjs <migration-filename>')
  process.exit(1)
}

const projectRef = process.env.SUPABASE_PROJECT_REF
const password = process.env.SUPABASE_DB_PASSWORD
if (!projectRef || !password) {
  console.error('Missing SUPABASE_PROJECT_REF or SUPABASE_DB_PASSWORD')
  process.exit(1)
}

const migrationPath = resolve(__dirname, '..', 'supabase', 'migrations', fileArg)
const sql = await readFile(migrationPath, 'utf8')

const connectionString = `postgres://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres`

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } })
await client.connect()
try {
  console.log(`Applying ${fileArg}...`)
  await client.query(sql)
  console.log('Migration applied.')
} finally {
  await client.end()
}
