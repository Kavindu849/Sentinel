import { supabaseAdmin } from './supabaseAdmin.ts';

export interface AuthContext {
  userId: string;
  email: string | null;
  profile: {
    id: string;
    user_id: string;
    role: 'system_admin' | 'library_admin' | 'staff' | 'member';
    library_id: string | null;
    status: number;
    is_membership_officer: boolean;
    full_name: string | null;
  };
}

/**
 * Decode the payload section of a JWT without verifying its signature.
 *
 * We trust the signature here because Supabase Edge Functions ARE configured
 * to verify the JWT at the platform level before our handler runs (we don't
 * deploy with --no-verify-jwt). By the time we read the Authorization header
 * the token has already been validated against `JWT_SECRET`, so reading the
 * `sub`/`email`/`exp` claims locally is safe — and skipping the round-trip
 * to /auth/v1/user shaves several hundred ms off every authenticated call,
 * which mattered a lot during MFA-verify cold starts.
 *
 * Throws if the token isn't a valid JWT structure or has expired.
 */
function decodeJwtPayload(
  token: string,
): { sub: string; email?: string; exp?: number } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid bearer token.');
  }
  // base64url -> base64 -> bytes -> JSON
  const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(
    Math.ceil(parts[1].length / 4) * 4,
    '=',
  );
  let payload: { sub?: string; email?: string; exp?: number };
  try {
    payload = JSON.parse(atob(b64));
  } catch {
    throw new Error('Invalid bearer token.');
  }
  if (!payload?.sub) throw new Error('Invalid or expired session.');
  // exp is in seconds since epoch, with a small clock-skew tolerance so a
  // perfectly-on-the-second expiry doesn't reject a legitimate request.
  if (payload.exp && payload.exp * 1000 < Date.now() - 5_000) {
    throw new Error('Invalid or expired session.');
  }
  return { sub: payload.sub, email: payload.email, exp: payload.exp };
}

/**
 * Verify the JWT in the Authorization header and return the calling user's
 * profile. Throws an Error with a user-safe message on failure.
 *
 * Implementation note: we used to call `admin.auth.getUser(token)` here,
 * which is a network call to the Auth service. Now we decode the JWT
 * locally (the platform already validated it) and run only the single
 * profile SELECT — one fewer round-trip per privileged endpoint.
 */
export async function requireAuth(req: Request): Promise<AuthContext> {
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    throw new Error('Missing bearer token.');
  }
  const token = authHeader.slice(7).trim();

  const claims = decodeJwtPayload(token);
  const admin = supabaseAdmin();

  const { data: profile, error: profileErr } = await admin
    .from('profiles')
    .select('id, user_id, role, library_id, status, is_membership_officer, full_name')
    .eq('user_id', claims.sub)
    .maybeSingle();

  if (profileErr) throw new Error(`Failed to read profile: ${profileErr.message}`);
  if (!profile) throw new Error('Your profile is not set up yet.');

  return {
    userId: claims.sub,
    email: claims.email ?? null,
    profile: profile as AuthContext['profile'],
  };
}

export function ensureRole(ctx: AuthContext, allowed: AuthContext['profile']['role'][]) {
  if (!allowed.includes(ctx.profile.role)) {
    throw new Error('You do not have permission to perform this action.');
  }
}

export function ensureActive(ctx: AuthContext) {
  if (ctx.profile.status !== 1) {
    throw new Error('Your account is not active.');
  }
}

export function ensureLibraryScope(ctx: AuthContext, libraryId: string | null) {
  if (ctx.profile.role === 'system_admin') return;
  if (!libraryId || ctx.profile.library_id !== libraryId) {
    throw new Error('This action is scoped to a different library.');
  }
}
