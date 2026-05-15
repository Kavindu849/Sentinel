import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { audit } from '../_shared/audit.ts';
import { sha256Hex } from '../_shared/hash.ts';
import { findUserByEmail } from '../_shared/users.ts';

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), token: z.string().min(1) }),
  z.object({
    action: z.literal('accept'),
    token: z.string().min(1),
    full_name: z.string().min(1),
    password: z.string().min(8),
  }),
]);

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try { parsed = Body.parse(await req.json()); }
  catch (e) { return errorResponse(`Invalid input: ${(e as Error).message}`); }

  const admin = supabaseAdmin();
  const tokenHash = await sha256Hex(parsed.token);

  const { data: invite, error: iErr } = await admin
    .from('staff_invitations')
    .select('id, email, role, library_id, accepted_at, expires_at, library:libraries(name)')
    .eq('token_hash', tokenHash)
    .maybeSingle();
  if (iErr) return errorResponse(iErr.message, 500);
  if (!invite) {
    return errorResponse(
      'This invitation link is not recognised. It may have been revoked or mistyped — please ask the administrator who invited you to send a fresh link.',
      404,
    );
  }
  if (invite.accepted_at) {
    return errorResponse(
      'This invitation has already been used. If you need to set a new password, use the "Forgot password" link on the sign-in page.',
      400,
    );
  }
  if (new Date(invite.expires_at) < new Date()) {
    return errorResponse(
      'This invitation has expired. Please ask the administrator who invited you to send a fresh link.',
      400,
    );
  }

  if (parsed.action === 'preview') {
    return jsonResponse({
      success: true,
      invite: {
        email: invite.email,
        role: invite.role,
        library_id: invite.library_id,
        library_name: invite.library?.name ?? null,
      },
    });
  }

  // Happy path: invite-staff no longer pre-creates the auth user, so a fresh
  // createUser succeeds. We still defensively handle "already registered" —
  // someone could have been invited to a second library, or an older invite
  // (sent before this rewrite) may have left an orphan auth.users row behind.
  let userId: string | null = null;
  const { data: createRes, error: createErr } = await admin.auth.admin.createUser({
    email: invite.email,
    password: parsed.password,
    email_confirm: true,
    user_metadata: { full_name: parsed.full_name },
  });

  if (!createErr) {
    userId = createRes?.user?.id ?? null;
  } else if (String(createErr.message).toLowerCase().includes('already registered')) {
    // Defensive recovery: locate the existing user and overwrite their
    // password so they can sign in with the credentials they just chose.
    // We page through listUsers because the previous single-page call
    // silently failed once a project crossed 200 users.
    let found: { id: string; email: string | null } | null;
    try {
      found = await findUserByEmail(admin, invite.email);
    } catch (e) {
      return errorResponse(
        `We found an existing account for this email but could not load it: ${(e as Error).message}`,
        500,
      );
    }
    if (!found) {
      return errorResponse(
        'An account already exists for this email but we could not locate it. Please contact the administrator who invited you.',
        409,
      );
    }
    userId = found.id;
    const { error: updErr } = await admin.auth.admin.updateUserById(userId, { password: parsed.password });
    if (updErr) {
      return errorResponse(`Could not update existing account: ${updErr.message}`, 500);
    }
  } else {
    return errorResponse(`Could not create your account: ${createErr.message}`, 400);
  }
  if (!userId) return errorResponse('Could not finalize account.', 500);

  // Upsert profile with the invited role + library, status active.
  const { data: prof, error: pErr } = await admin
    .from('profiles')
    .upsert(
      {
        user_id: userId,
        role: invite.role,
        library_id: invite.library_id,
        status: 1,
        full_name: parsed.full_name,
      },
      { onConflict: 'user_id' },
    )
    .select('id')
    .single();
  if (pErr) return errorResponse(`Could not save profile: ${pErr.message}`, 500);

  await admin
    .from('staff_invitations')
    .update({ accepted_at: new Date().toISOString(), accepted_by: prof.id })
    .eq('id', invite.id);

  await audit({
    actor_id: prof.id,
    library_id: invite.library_id,
    action: 'invitation_accepted',
    table_name: 'staff_invitations',
    record_id: invite.id,
    metadata: { email: invite.email, role: invite.role },
  });

  return jsonResponse({ success: true });
});
