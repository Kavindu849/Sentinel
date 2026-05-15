-# SETUP Guide

End-to-end setup for the Municipal Library Management System: clone the repo, create the Supabase project, configure environment variables and the OTP signing secret in Vault, push migrations, deploy Edge Functions, bootstrap the first sysadmin, run the frontend, and (optionally) deploy to Netlify.

Allow ~30 minutes for a fresh setup on a machine that doesn't already have Node.js installed.

---

## 0. Get the source

```bash
git clone https://github.com/<your-fork>/library-management-system.git
cd library-management-system
```

Repository layout (the bits you'll touch):

```
library-management-system/
├─ backend/
│  ├─ supabase/
│  │  ├─ migrations/      # Postgres schema, RLS, triggers, RPCs
│  │  ├─ functions/       # Deno Edge Functions
│  │  └─ seed.sql         # Seed catalog data (libraries, materials, items, copies)
│  ├─ scripts/            # Node helper scripts (sysadmin bootstrap, vault upsert, MFA inspect/reset, etc.)
│  ├─ package.json        # `npm run db:push`, `fn:deploy`, `secrets:set`, `create-sysadmin`, `configure-otp-secret`, ...
│  └─ .env                # Local backend env (gitignored — you create this)
├─ frontend/
│  ├─ src/
│  ├─ package.json        # `npm run dev`, `build`, `lint`, `preview`
│  └─ .env                # Local frontend env (gitignored — you create this)
└─ docs/
   └─ SETUP.md            # This file
```

---

## 1. Prerequisites

Install once per machine:

| Tool | Minimum | Install hint |
| --- | --- | --- |
| Node.js | 20+ | https://nodejs.org/ (LTS), or `nvm install 20` |
| npm | 10+ | Bundled with Node.js |
| Git | any recent | https://git-scm.com/ |
| Supabase CLI | 2.x | `npm i -g supabase` (preferred) — or `scoop install supabase` (Windows), `brew install supabase/tap/supabase` (macOS) |

You also need free accounts at:

- [Supabase](https://supabase.com) — database, auth, storage, edge functions.
- [Cloudflare](https://dash.cloudflare.com) — Turnstile (bot protection). Optional in dev.

Verify the toolchain in one shot:

```bash
node -v        # v20.x or higher
npm -v         # 10.x or higher
git --version
supabase --version
```

> Tip: the project's `backend/package.json` also pins `supabase` as a devDependency, so once you `cd backend && npm install` you can substitute `npx supabase ...` for the global install — but having it global makes the rest of this guide a bit shorter.

---

## 2. Create the Supabase project

1. Go to https://supabase.com/dashboard and click **New project**.
2. Pick a name like `municipal-library`, set a strong database password, and choose the closest region.
3. **Save that database password somewhere you can find it later (e.g. a password manager).** Supabase does not let you reveal it again from the dashboard. You'll need it for `SUPABASE_DB_PASSWORD` in step 5b ("OTP signing secret"), `npm run inspect-mfa`, and any time you connect to the DB directly with `psql` or `pg`.
4. Wait for provisioning (1–2 minutes).
5. From **Project Settings → API** copy:
   - **Project URL** (looks like `https://abcdef.supabase.co`)
   - **anon (public) key**
   - **service_role (secret) key** — treat this like a password, never commit it.
6. From **Project Settings → General**, copy the **Reference ID** (the slug in your project URL).
7. From **Authentication → URL Configuration**:
   - Set the **Site URL** to `http://localhost:5173`.
   - Add `http://localhost:5173` and `http://localhost:5173/*` to **Redirect URLs**.
   - You'll add the production URL here later (step 9).

---

## 3. Create the Cloudflare Turnstile site (optional in dev)

You can **skip this entirely for local development** — the app auto-detects whether Turnstile is configured and disables the bot-protection challenge in both the frontend forms and the edge-function verifier when keys are missing.

When you're ready to enable Turnstile (recommended for any deployment that touches the public internet):

1. Go to https://dash.cloudflare.com → **Turnstile** in the sidebar.
2. Click **Add a site**:
   - Domain: `localhost` (and your production domain when you have one).
   - Widget mode: **Managed**.
3. Copy the **Site Key** and **Secret Key**.
4. Put the **Site Key** into `frontend/.env` as `VITE_TURNSTILE_SITE_KEY` and the **Secret Key** into `backend/.env` as `TURNSTILE_SECRET_KEY`.
5. Push the updated backend secrets: `npm run secrets:set` (from `backend/`).

How the dev-mode bypass works:

- **Frontend** — if `VITE_TURNSTILE_SITE_KEY` is empty/missing, the widget is hidden and the submit handlers don't require a token.
- **Backend** — if `TURNSTILE_SECRET_KEY` is empty/missing on the edge function, `verifyTurnstile` logs a warning and returns successfully without contacting Cloudflare.

> Don't deploy to production with Turnstile disabled. The non-functional requirement "Automated bot submissions protection" requires it.

---

## 4. Configure environment files

Both files are gitignored. Create them by hand using the templates below.

### `frontend/.env`

```env
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...your-anon-key
# Leave blank to disable bot-protection in dev (the widget will simply not render):
VITE_TURNSTILE_SITE_KEY=
VITE_APP_NAME=Municipal Library
VITE_APP_BASE_URL=http://localhost:5173
```

### `backend/.env`

```env
SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
SUPABASE_ANON_KEY=eyJ...your-anon-key
SUPABASE_SERVICE_ROLE_KEY=eyJ...your-service-role-key
SUPABASE_PROJECT_REF=YOUR-PROJECT-REF
# Optional but unlocks `npm run configure-otp-secret`, `npm run inspect-mfa`,
# `npm run reset-mfa`, `npm run disable-mfa`, and `npm run sync-identity-email`.
# You saved this in step 2 — paste it here:
SUPABASE_DB_PASSWORD=

# Leave blank to disable bot-protection verification in dev:
TURNSTILE_SECRET_KEY=

APP_BASE_URL=http://localhost:5173

# Email-OTP MFA. Generate a fresh value with:
#   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# This MUST match the vault entry you upsert in step 5b.
OTP_SIGNING_SECRET=put-32-byte-hex-here

# SMTP for transactional email (request-email-otp + every approval/rejection
# notification). Leave blank in dev to fall back to console-only delivery; the
# request-email-otp function logs the code to the function-logs view so you
# can copy it out for testing.
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM=
```

One-liner to generate the OTP secret straight into `.env` (run from `backend/`):

```bash
# bash / zsh
echo "OTP_SIGNING_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" >> .env

# PowerShell (Windows)
"OTP_SIGNING_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" | Add-Content .env
```

Then re-open `.env` and delete the placeholder `OTP_SIGNING_SECRET=put-32-byte-hex-here` line so only the real one remains.

> Both `.env` files are gitignored. **Never commit them.**

#### Production SMTP

The bundled Supabase mailer is rate-limited to a handful of emails per hour and is **not** suitable for production MFA delivery. For any real deployment, sign up for a transactional email provider (Resend / SendGrid / AWS SES / Postmark / Mailgun), copy the SMTP credentials into the `SMTP_*` block above, and **also** configure the same provider under **Supabase Dashboard → Project Settings → Auth → SMTP** so password-reset and invitation emails go through the same channel. Sizing example: 10 000 weekly active users with MFA on ≈ 40 000 emails / month, which fits comfortably in the cheapest paid tier of Resend or SendGrid (~$20/mo).

---

## 5. Apply the database schema

### 5a. Link the CLI and push migrations

Install backend tooling and link to your Supabase project:

```bash
cd backend
npm install
npx supabase login                                  # opens a browser; one-time
npx supabase link --project-ref YOUR-PROJECT-REF    # paste the DB password when prompted
```

Push migrations and (optionally) seed the catalog:

```bash
npm run db:push
# Seed example data: open backend/supabase/seed.sql in the Supabase Dashboard
# SQL editor and click Run. Or run `npm run db:reset` (warning: wipes the
# DB and re-applies migrations + seed).
```

Verify in the SQL editor that you're on the latest migration set:

```sql
select version
  from supabase_migrations.schema_migrations
 order by version desc
 limit 5;
-- Expect to see (top to bottom):
--   20260509000000   email_otp_verify_rpc
--   20250101000008   audit_hardening
--   20250101000007   catalog_request_rejection_reason
--   20250101000006   email_otp_mfa
--   20250101000005   unique_active_loan
```

If you ran the seed, also confirm:

```sql
select count(*) from libraries;          -- 1
select count(*) from materials;          -- 5
select count(*) from subjects;           -- 10
select count(*) from catalog_items;      -- 8
select count(*) from copies;             -- 16
```

### 5b. Configure the OTP signing secret in Vault

The `verify_email_otp` Postgres RPC (added in migration `20260509000000_email_otp_verify_rpc.sql`) takes over MFA verification from the old `verify-email-otp` Edge Function to avoid cold-start timeouts. It reads the HMAC key from **Supabase Vault** — the only path the hosted-Supabase `postgres` role can populate. Trying to set the value with `alter database postgres set app.otp_signing_secret = '...'` from the dashboard fails with:

```
ERROR: 42501: permission denied to set parameter "app.otp_signing_secret"
```

So we use Vault instead. The value you upsert here MUST match `OTP_SIGNING_SECRET` in `backend/.env` (the Edge Function `request-email-otp` uses that same env value to HMAC the codes when they're created; the RPC uses the Vault value to recompute the HMAC at verify time — if they don't match, every code is rejected).

Easiest path — run from `backend/`:

```bash
npm run configure-otp-secret
```

If `SUPABASE_DB_PASSWORD` is set in your shell or `.env`, the script connects directly, upserts the Vault row, and verifies it. If it isn't, the script prints the exact SQL block (with your real secret value substituted) for you to paste into **Supabase Dashboard → SQL editor**. The block is idempotent — re-running it rotates the secret and instantly invalidates every in-flight OTP (the new HMAC won't match codes already stored under the old key).

Manual fallback (if you don't want to touch the script), with `<hex>` replaced by your real `OTP_SIGNING_SECRET`:

```sql
do $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'app_otp_signing_secret';
  if v_id is null then
    perform vault.create_secret('<hex>', 'app_otp_signing_secret',
      'HMAC key for public.verify_email_otp RPC');
  else
    perform vault.update_secret(v_id, '<hex>', 'app_otp_signing_secret',
      'HMAC key for public.verify_email_otp RPC');
  end if;
end$$;

-- verify
select name, length(decrypted_secret) as len
  from vault.decrypted_secrets
 where name = 'app_otp_signing_secret';
```

Until the Vault row exists the RPC raises `OTP signing secret is not configured.` and login MFA verification will fail.

---

## 6. Deploy edge function secrets and code

```bash
# from backend/
npm run secrets:set     # uploads .env values to the Supabase Function runtime
npm run fn:deploy       # deploys all functions
```

You should see all 16 functions in **Supabase Dashboard → Edge Functions** after `fn:deploy`:

| # | Function | Purpose |
| --- | --- | --- |
| 1 | `verify-turnstile` | Server-side Turnstile token verification (called by other functions; not user-facing) |
| 2 | `submit-membership-request` | Public registration → creates pending profile |
| 3 | `approve-membership` | Staff: activates a pending profile + sends welcome email |
| 4 | `reject-membership` | Staff: rejects a pending profile + notifies applicant |
| 5 | `invite-staff` | Admin/sysadmin: generates `/accept-invite?token=...` link + emails it |
| 6 | `accept-invitation` | Token landing point: sets the password + activates the profile |
| 7 | `create-library` | Sysadmin: bootstraps a new library row |
| 8 | `borrow-request` | Member: queues a borrow request against a copy |
| 9 | `approve-borrow-request` | Staff: approves a borrow request + emails the member |
| 10 | `issue-copy` | Staff (Issue desk): issues an approved copy → creates `borrow_transactions` |
| 11 | `return-copy` | Staff (Return desk): closes out a `borrow_transactions` row |
| 12 | `new-catalog-request` | Member: suggests a new title for the catalog |
| 13 | `approve-new-catalog-request` | Staff: approves a suggestion + adds it to the catalog |
| 14 | `reject-new-catalog-request` | Staff: rejects a suggestion + notifies the member |
| 15 | `request-email-otp` | Generates a 6-digit code, stores HMAC + delivers via SMTP |
| 16 | `verify-email-otp` | **DEPRECATED** — kept one release as a fallback; verification now flows through `public.verify_email_otp` RPC for cold-start-free latency |

> **Cold-start caveat (Supabase free tier):** any Edge Function that hasn't been hit in ~10 minutes can take 30–60 s to wake up. The MFA verify path now bypasses this by using a Postgres RPC instead, but `request-email-otp` still cold-starts on first send — the frontend shows "Sending code…" and waits up to 30 s on its own timer to cover that case. After the first send the function stays warm for the rest of the test session.

---

## 7. Bootstrap the first system administrator

```bash
# from backend/
npm run create-sysadmin -- --email you@example.com --password 'StrongPass123!' --name 'System Administrator'
```

This calls `auth.admin.createUser` with `email_confirm: true`, then promotes the profile row to `role=system_admin`, `status=1`, `library_id=null`.

---

## 8. Run the frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173 and sign in with the credentials you used in step 7.

You can now:

- Visit **System Admin → Libraries** to add more libraries.
- Visit **Admin → Invite** to invite staff to a library.
- Visit **Profile** to enable email-OTP MFA. With it enabled, every login redirects to a code-entry screen and a 6-digit code is emailed when you click "Send code".
- Visit **/register** in an incognito window to apply for membership; then approve it from a staff account flagged as Membership Officer.

---

## 9. Production deployment

Only the **frontend** needs a host. The "backend" — Postgres, Edge Functions, Auth, Storage — lives entirely on Supabase Cloud and is deployed from your laptop with the Supabase CLI (`npm run db:push`, `npm run fn:deploy`, `npm run secrets:set`). Whether you pick Netlify, Vercel, Cloudflare Pages, or static hosting on S3 only changes how the frontend gets served; everything in `backend/` stays the same.

Pick **one** of the frontend hosts below, then do the shared post-deploy steps (and the smoke checklist) at the end.

### Frontend option A — Netlify

1. Push the repo to GitHub.
2. Create a new Netlify site from the GitHub repo.
3. Build settings:
   - Base directory: `frontend`
   - Build command: `npm run build`
   - Publish directory: `frontend/dist`
4. Environment variables (**Site Settings → Environment**):

   | Variable | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | `https://YOUR-PROJECT-REF.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | (anon key) |
   | `VITE_TURNSTILE_SITE_KEY` | (Turnstile site key — required in production) |
   | `VITE_APP_NAME` | `Municipal Library` |
   | `VITE_APP_BASE_URL` | `https://your-site.netlify.app` (your Netlify URL or custom domain) |

5. SPA rewrite: React Router needs every URL to fall back to `index.html` so a hard refresh on `/app/catalog` doesn't 404. Create `frontend/public/_redirects` with:

   ```
   /*    /index.html   200
   ```

   Netlify ships this file as-is and the rewrite takes effect on the next deploy.

6. Deploy.

### Frontend option B — Vercel

1. Push the repo to GitHub.
2. **Add New… → Project** in Vercel and pick the repo.
3. Build settings:
   - Framework Preset: **Vite**
   - Root Directory: **`frontend`** (this is the one setting that tells Vercel to ignore `backend/`)
   - Build Command: `npm run build` (auto-filled)
   - Output Directory: `dist` (auto-filled)
   - Install Command: `npm install` (auto-filled)
4. Environment variables (**Settings → Environment Variables**) — add to **Production**, **Preview**, and **Development** as you prefer:

   | Variable | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | `https://YOUR-PROJECT-REF.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | (anon key) |
   | `VITE_TURNSTILE_SITE_KEY` | (Turnstile site key — required in Production) |
   | `VITE_APP_NAME` | `Municipal Library` |
   | `VITE_APP_BASE_URL` | `https://your-app.vercel.app` (your Vercel URL or custom domain) |

   Vite inlines `VITE_*` vars at build time, so re-deploy any time you change one.

5. SPA rewrite: create `frontend/vercel.json`:

   ```json
   {
     "rewrites": [
       { "source": "/(.*)", "destination": "/index.html" }
     ]
   }
   ```

   (Putting the file inside `frontend/` keeps it co-located with the project root Vercel is configured to use.)

6. Deploy.

### Things to **not** put on Netlify / Vercel

These are read by the Edge Functions on Supabase, never by the browser. Putting them on the frontend host does nothing useful and (for service-role) is a security hazard. They live as Supabase Function secrets and are managed by `npm run secrets:set` from `backend/`.

- `SUPABASE_SERVICE_ROLE_KEY` — never expose this to the frontend.
- `OTP_SIGNING_SECRET` — used by `request-email-otp` to HMAC codes.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` — used by every email-sending Edge Function.
- `TURNSTILE_SECRET_KEY` — used by `verify-turnstile`. The matching `VITE_TURNSTILE_SITE_KEY` (public, site-scoped) is what goes on the frontend host.
- `SUPABASE_DB_PASSWORD` — laptop-only; only the helper scripts under `backend/scripts/` need it.

### Shared post-deploy steps (do these regardless of host)

1. Copy your production URL (e.g. `https://municipal-library.vercel.app` or `https://your-site.netlify.app`).
2. **Supabase Dashboard → Authentication → URL Configuration**:
   - Set **Site URL** to the production URL.
   - Add the production URL **and** `<production URL>/*` to **Redirect URLs**.
3. **Cloudflare Dashboard → Turnstile**: add the production domain to your Turnstile site's allowed domains.
4. Update `APP_BASE_URL` in `backend/.env` to the production URL and run `npm run secrets:set` from `backend/`. This is what makes the CTA links inside invitation, password-reset, borrow, and catalog-suggestion emails point at production instead of `http://localhost:5173`.
5. Re-deploy Edge Functions if you have unpushed changes:

   ```bash
   cd backend
   npm run fn:deploy
   ```

### Post-deploy smoke checklist

Run through this once after a fresh production deploy:

1. **Login (no MFA):** sign in with the sysadmin from step 7 → lands on `/app/sysadmin/libraries`.
2. **MFA enable + verify:** Profile → Enable email MFA → log out → log in → enter the emailed code → lands on the protected app.
3. **Invitation:** Admin → Invite → email arrives → click link → set password → lands on the app as the new role.
4. **Member registration:** /register in an incognito window → membership officer approves → applicant gets the welcome email with their access code.
5. **Borrow lifecycle:** member submits a borrow request → staff approves → staff issues the copy → member returns (or staff returns on their behalf).
6. **Password reset:** forgot-password flow → email arrives → set a new password.

---

## 10. Troubleshooting

### `42501: permission denied to set parameter "app.otp_signing_secret"`

**Cause:** the Supabase dashboard's `postgres` role can't `ALTER DATABASE ... SET` custom GUCs (Supabase reserves superuser for `supabase_admin`).

**Fix:** use Vault. Run `npm run configure-otp-secret` from `backend/` (see step 5b). The script falls back to printing a paste-able SQL block if `SUPABASE_DB_PASSWORD` isn't set.

### Login MFA: "verify ok" appears in the console but the page never navigates

**Cause:** `supabase-js` uses a Web Lock around `auth.getSession()` to coordinate token refresh across tabs. Calling `getSession()` (or `from(...).select(...)` with the same lock) right after a slow Edge Function invocation can hang the lock for 30+ s. The MFA verify path used to do this and would silently freeze even on success.

**Fix:** the MFA path now (a) verifies via the always-warm `public.verify_email_otp` RPC, (b) calls it with a direct `fetch()` to PostgREST instead of `supabase.rpc()` so the call doesn't queue behind the auth lock, and (c) navigates from the in-scope `profile` instead of awaiting `refreshProfile()`. If you write a new code path that needs to read the session immediately after a slow invoke, follow the pattern in `frontend/src/context/AuthProvider.jsx` `refreshProfile`: prefer the in-scope `session` and race `getSession()` against a 1.5 s timeout.

### Emails contain visible `=20` characters

**Cause:** denomailer encodes any line that ends in whitespace as quoted-printable `=20`. Some receivers (Gmail Web in particular) render the marker literally. The HTML template literal in `_shared/email-templates/layout.ts` indents `${...}` placeholders, so when those placeholders are empty the line is whitespace-only.

**Fix:** already applied — `renderBrandedEmail` in `_shared/email-templates/layout.ts` strips trailing whitespace from every line and collapses runs of blank lines before returning. If you add a new template that builds its own multi-line string outside `renderBrandedEmail`, apply the same trim before sending.

### "Verification is taking longer than expected." after exactly the client timeout (~5 s on the verify screen, ~30 s on send-code)

**Cause:** Edge Function cold start on the Supabase free tier. The first hit after ~10 min idle can take 30–60 s.

**Fix (already applied for verify):** verification was moved off the Edge Function onto a Postgres RPC. `request-email-otp` still cold-starts; click "Send code" once and wait — subsequent sends are sub-second.

### "Bot-protection check failed" during register/login

Ensure `VITE_TURNSTILE_SITE_KEY` is set in `frontend/.env` AND `TURNSTILE_SECRET_KEY` is set as a secret on Supabase (`npm run secrets:set`). In dev you can leave both blank and the check is skipped.

### "Your profile is not set up yet." when invoking an Edge Function

A row must exist in `public.profiles` for the auth user calling the function. The first sysadmin is created by `npm run create-sysadmin`; members are created by the `submit-membership-request` flow.

### "Could not generate unique access code after 5 attempts"

Extremely unlikely (10⁸ namespace), but increase the loop limit in `public.generate_access_code` if it ever happens.

### `function gen_random_bytes(integer) does not exist`

**Cause:** on hosted Supabase, pgcrypto lives in the `extensions` schema, not `public`. An older version of `public.generate_access_code` declared `set search_path = public` and called `gen_random_bytes(4)` unqualified, so the lookup failed at runtime (typically when approving a member or creating a member from the admin UI).

**Fix:** apply `backend/supabase/migrations/20260509000001_fix_generate_access_code_pgcrypto_search_path.sql` (`npm run db:push` from `backend/`). The new function definition adds `extensions` to its search_path AND schema-qualifies the call as `extensions.gen_random_bytes(...)`. Same-shape bug for any other pgcrypto helper (`crypt`, `digest`, `hmac`, etc.) is avoided by always either qualifying with `extensions.` or including `extensions` in `set search_path`.

### Login succeeds but `/app/catalog` shows "Membership pending approval"

A membership officer at the chosen library needs to approve the request from `/app/staff/membership-requests`.

### Edge Function returns 401 with valid login

Refresh the page so `supabase-js` picks up the updated session, or sign out and back in.

---

## 11. Switching to a custom SMTP provider

Supabase Mail is great for development but rate-limited. To swap in a transactional provider (e.g. Resend, Postmark, SendGrid):

1. In **Supabase Dashboard → Project Settings → Auth → SMTP Settings**, fill in the provider's host/port/credentials. This covers the password-reset email and the Supabase-managed invitation email if you ever switch back to it.
2. Fill the same `SMTP_*` block in `backend/.env` so the project's own Edge Functions (`request-email-otp`, `invite-staff`, `approve-*`, `reject-*`) deliver through the provider too. Then `npm run secrets:set && npm run fn:deploy`.
3. Verify deliverability with the smoke checklist in section 9.

---

## 12. Day-to-day commands

### `backend/`

| Command | What it does |
| --- | --- |
| `npm run db:push` | Apply any new migrations in `supabase/migrations/` to the linked project. |
| `npm run db:reset` | **Destructive.** Drop everything, re-apply all migrations, run `seed.sql`. |
| `npm run db:diff` | Diff the local migration set against the live DB. |
| `npm run fn:serve` | Run all functions locally with `supabase functions serve`, no JWT check. |
| `npm run fn:deploy` | Deploy all functions to the linked Supabase project. |
| `npm run secrets:set` | Push every variable in `.env` to the Edge Function runtime. |
| `npm run types:gen` | Regenerate `shared/db-types.ts` from the live DB schema. |
| `npm run create-sysadmin -- --email ... --password ... --name ...` | Bootstrap a system_admin profile. |
| `npm run configure-otp-secret` | Upsert `OTP_SIGNING_SECRET` from `.env` into Supabase Vault. |
| `node scripts/inspect-mfa.mjs <email>` | Show MFA + recent OTP rows for a user (requires `SUPABASE_DB_PASSWORD`). |
| `node scripts/reset-mfa.mjs <email>` | Clear `mfa_passed_until` for a user (re-prompt on next login). |
| `node scripts/disable-mfa.mjs <email>` | Set `mfa_enabled=false` for a user. |
| `node scripts/sync-identity-email.mjs <user-id> <email>` | Repair a desynced `auth.identities` row. |
| `node scripts/apply-migration.mjs <file>` | Apply a single migration file directly (uses `SUPABASE_DB_PASSWORD`). |
| `node scripts/run-seed.mjs` | Apply `seed.sql` directly without a full `db:reset`. |
| `npm run link` | Re-link the CLI to the project (`supabase link`). |

### `frontend/`

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on http://localhost:5173 with HMR. |
| `npm run build` | Production build into `dist/`. |
| `npm run preview` | Serve the built `dist/` locally (sanity check before deploy). |
| `npm run lint` | ESLint over the whole frontend. |
