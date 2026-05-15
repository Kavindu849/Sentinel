# Security-Aware Municipal Library Management System

A centralized, secure, web-based library management system for Sri Lanka's public libraries. Built as a multi-tenant platform supporting multiple library branches with strict role-based access control enforced at the database layer.

This is the implementation of the project described in *PUSL3190 Computing Project — A Security-Aware Municipal Library Management System* (Plymouth Index 10899244).

## Features

- Public catalog browsing across all participating libraries
- Membership requests with admin approval workflow
- Staff invitation flow with library scoping
- Multi-factor authentication (email OTP, opt-in per user), JWT-based sessions, password reset
- Cloudflare Turnstile bot protection on register / login / forgot-password
- Six roles: Guest, Member, Staff, Membership Officer, Library Administrator, System Administrator
- Three-layer book inventory model: `catalog_items` -> `library_items` -> `copies`
- Full borrowing flow: request, approve, issue copy, return
- Member-suggested catalog additions
- Per-library and global audit logs
- Row-Level Security on every table; helper auth functions enforce library-scoped access
- Mobile-responsive government-style UI

## Repository Layout

```
library-management-system/
|-- frontend/   React + Vite single-page app
|-- backend/    Postgres migrations, Supabase Edge Functions, scripts, shared types, tests
|-- docs/       SETUP.md and architecture notes
`-- README.md   You are here
```

See [docs/SETUP.md](docs/SETUP.md) for full setup instructions (Supabase project creation, Turnstile keys, environment variables, deployment).

## Tech Stack

| Layer            | Technology                                     |
| ---------------- | ---------------------------------------------- |
| Frontend         | React 19, Vite, react-router-dom, react-hook-form, zod |
| Backend          | Supabase (Postgres 15, Auth, Edge Functions)   |
| Bot protection   | Cloudflare Turnstile                           |
| Email            | Supabase Mail (with optional custom SMTP)      |
| Hosting          | Netlify (frontend), Supabase Cloud (backend)   |

## Quick Start

```bash
# 1. Backend
cd backend
npm install
cp .env.example .env   # fill in your Supabase + Turnstile keys
npm run db:push        # apply migrations to your Supabase project
npm run fn:deploy      # deploy edge functions
npm run create-sysadmin -- --email you@example.com --password 'StrongPass123!'

# 2. Frontend
cd ../frontend
npm install
cp .env.example .env   # fill in your Supabase URL, anon key, Turnstile site key
npm run dev
```

Visit http://localhost:5173 and log in as the system admin you just created.

## License

This is an academic project. See the project report for context.
