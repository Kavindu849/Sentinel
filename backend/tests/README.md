# Backend tests

Two layers of tests:

- `rls/` -- pgTAP-style SQL files that exercise RLS policies under different roles. Run them in the Supabase SQL editor against your project (or locally via `npx supabase test db` if you have a local Supabase stack with `pgtap` installed).
- `functions/` -- Deno unit tests for edge-function helpers. Run with:
  ```bash
  deno test --allow-net --allow-env --allow-read backend/tests/functions
  ```

Tests are intentionally light to start. Add coverage as you change behavior.
