# Backend

Postgres schema, Row-Level Security policies, Supabase Edge Functions, dev scripts, shared types, and tests for the Municipal Library Management System.

## Layout

```
backend/
|-- supabase/
|   |-- migrations/        Numbered SQL files: schema, helpers, triggers, RLS, indexes
|   |-- functions/         Deno Edge Functions
|   |   `-- _shared/       JWT verification, audit-log helper, Turnstile helper, supabase admin client, import map
|   |-- seed.sql           Lookup tables + sample library + sample catalog data
|   `-- config.toml        Supabase project config
|-- scripts/               Dev / bootstrap scripts (Node)
|-- shared/                Shared TypeScript types, validators, constants
|-- tests/                 RLS SQL tests + Deno function tests
|-- package.json
|-- deno.json
`-- .env.example
```

## Setup

```bash
npm install                                  # installs Supabase CLI as dev dep
cp .env.example .env                         # fill in keys
npx supabase link --project-ref $SUPABASE_PROJECT_REF
npm run db:push                              # apply migrations
npm run secrets:set                          # push function env vars to Supabase
npm run fn:deploy                            # deploy all edge functions
npm run create-sysadmin -- --email you@example.com --password 'StrongPass123!'
```

## Local development

```bash
npm run fn:serve   # serves edge functions on http://localhost:54321
```

The schema and RLS run against the linked hosted project, not a local Postgres. If you'd like a fully local stack, run `npx supabase start` (requires Docker) and use the printed local URLs in your `.env` files.

## Verifying the install

After running migrations and seeding, you should see in the Supabase SQL editor:

```sql
select count(*) from libraries;          -- 1 (sample library)
select count(*) from materials;          -- 5
select count(*) from subjects;           -- 10
select count(*) from catalog_items;      -- 8
```

Audit logs should be empty until the first edge-function call writes to them.
