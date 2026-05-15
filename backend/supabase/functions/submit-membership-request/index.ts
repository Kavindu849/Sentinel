import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { verifyTurnstile } from '../_shared/turnstile.ts';
import { audit } from '../_shared/audit.ts';
import { findUserByEmail } from '../_shared/users.ts';

const Body = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  full_name: z.string().min(1),
  library_id: z.string().uuid(),
  phone: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  turnstileToken: z.string().min(1),
});

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try {
    parsed = Body.parse(await req.json());
  } catch (e) {
    return errorResponse(`Invalid input: ${(e as Error).message}`);
  }

  const remoteIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
  try {
    await verifyTurnstile(parsed.turnstileToken, remoteIp);
  } catch (e) {
    return errorResponse((e as Error).message, 400);
  }

  const admin = supabaseAdmin();

  // Check that the library exists.
  const { data: lib, error: libErr } = await admin
    .from('libraries')
    .select('id, name')
    .eq('id', parsed.library_id)
    .maybeSingle();
  if (libErr) return errorResponse(`Failed to load library: ${libErr.message}`, 500);
  if (!lib) return errorResponse('Selected library does not exist.');

  // Create or look up the auth user.
  const { data: createRes, error: createErr } = await admin.auth.admin.createUser({
    email: parsed.email,
    password: parsed.password,
    email_confirm: true,
    user_metadata: { full_name: parsed.full_name },
  });

  let userId = createRes?.user?.id;
  if (createErr) {
    if (!String(createErr.message).toLowerCase().includes('already registered')) {
      return errorResponse(`Could not create user: ${createErr.message}`, 400);
    }
    // Defensive recovery for the "already registered" path: locate the
    // existing user by email. We use a paginated walk because the previous
    // single-page listUsers({ perPage: 200 }) call silently failed once the
    // project crossed 200 users.
    let existing;
    try {
      existing = await findUserByEmail(admin, parsed.email);
    } catch (e) {
      return errorResponse(`Email already registered: ${(e as Error).message}`, 500);
    }
    if (!existing) {
      return errorResponse(
        'This email is already registered. Please sign in or use Forgot password.',
        409,
      );
    }
    userId = existing.id;
  }

  if (!userId) return errorResponse('Could not determine user id.', 500);

  // Look up the existing profile (if any) BEFORE we upsert. We never want a
  // re-application from someone who is already an active member to silently
  // demote them back to status: 0 — that would lock them out of borrowing
  // until staff manually re-approve. If the existing profile is already
  // active or disabled, refuse the application instead.
  const { data: existingProfile, error: profSelectErr } = await admin
    .from('profiles')
    .select('id, status, role, library_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (profSelectErr) {
    return errorResponse(`Could not read profile: ${profSelectErr.message}`, 500);
  }
  if (existingProfile && existingProfile.status === 1) {
    return errorResponse(
      'This account is already an active member. Please sign in instead of re-applying.',
      409,
    );
  }
  if (existingProfile && existingProfile.role !== 'member') {
    return errorResponse(
      'This email is already registered as staff. Please sign in instead.',
      409,
    );
  }

  // Upsert pending profile. Safe now that we've ruled out clobbering an
  // already-active member above.
  const { error: profErr } = await admin
    .from('profiles')
    .upsert(
      {
        user_id: userId,
        role: 'member',
        library_id: parsed.library_id,
        status: 0,
        full_name: parsed.full_name,
        phone: parsed.phone ?? null,
        address: parsed.address ?? null,
      },
      { onConflict: 'user_id' },
    );
  if (profErr) return errorResponse(`Could not save profile: ${profErr.message}`, 500);

  // Reject obvious duplicate submissions: if this user already has a
  // pending request for the same library, don't create another one. The
  // schema doesn't enforce this with a unique index (a member could apply
  // to multiple libraries over time), so we guard at the application
  // layer to keep the staff queue clean.
  const { data: dup } = await admin
    .from('membership_requests')
    .select('id')
    .eq('applicant_user_id', userId)
    .eq('library_id', parsed.library_id)
    .eq('status', 'pending')
    .maybeSingle();
  if (dup) {
    return errorResponse(
      'You already have a pending membership request for this library. Please wait for staff to review it.',
      409,
    );
  }

  // Insert the membership_request.
  const { data: reqRow, error: reqErr } = await admin
    .from('membership_requests')
    .insert({
      applicant_user_id: userId,
      applicant_email: parsed.email,
      applicant_full_name: parsed.full_name,
      applicant_phone: parsed.phone ?? null,
      applicant_address: parsed.address ?? null,
      library_id: parsed.library_id,
      status: 'pending',
    })
    .select('id')
    .single();
  if (reqErr) return errorResponse(`Could not save request: ${reqErr.message}`, 500);

  await audit({
    library_id: parsed.library_id,
    action: 'membership_request_submitted',
    table_name: 'membership_requests',
    record_id: reqRow.id,
    metadata: { email: parsed.email, full_name: parsed.full_name },
  });

  return jsonResponse({ success: true });
});
