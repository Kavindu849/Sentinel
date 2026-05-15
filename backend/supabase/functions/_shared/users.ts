import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Locate an auth.users row by email.
 *
 * Why this exists: Supabase's `admin.auth.admin.listUsers` is paginated
 * (default 50 / max 1000 per page), and the older `listUsers({ perPage: 200 })`
 * pattern silently fails the moment a project crosses 200 users — the
 * lookup just returns "not found" for anyone past that page. The exact
 * `getUserByEmail` admin endpoint isn't available on every CLI/SDK
 * version, so we walk pages of 1000 and stop on the first match.
 *
 * Returns the user row or null if no auth.users entry has that email.
 */
export async function findUserByEmail(
  admin: SupabaseClient,
  email: string,
  // 1000 is the documented max per page; capping iterations stops a
  // misbehaving server from spinning us forever.
  { pageSize = 1000, maxPages = 50 }: { pageSize?: number; maxPages?: number } = {},
): Promise<{ id: string; email: string | null } | null> {
  const target = email.toLowerCase();
  for (let page = 1; page <= maxPages; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: pageSize });
    if (error) throw new Error(`Could not list users: ${error.message}`);
    const users = data?.users ?? [];
    const found = users.find((u) => u.email?.toLowerCase() === target);
    if (found) return { id: found.id, email: found.email ?? null };
    // Supabase returns an empty users[] once we walk past the last page.
    if (users.length < pageSize) return null;
  }
  // Hit our paging cap. Treat as "not found" rather than throwing — a stuck
  // pagination loop shouldn't 500 the user-visible request.
  return null;
}
