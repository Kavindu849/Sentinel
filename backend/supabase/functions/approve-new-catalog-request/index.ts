import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderCatalogSuggestionApprovedEmail } from '../_shared/email-templates/index.ts';

const Body = z.object({
  request_id: z.string().uuid(),
  title: z.string().min(1),
  author: z.string().optional().nullable(),
  isbn: z.string().optional().nullable(),
  language: z.string().optional().nullable(),
  publication_year: z.union([z.string(), z.number()]).optional().nullable(),
  material_id: z.string().uuid().optional().nullable(),
  subject_id: z.string().uuid().optional().nullable(),
  copies: z.union([z.string(), z.number()]).optional().default(1),
});

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try { parsed = Body.parse(await req.json()); }
  catch (e) { return errorResponse(`Invalid input: ${(e as Error).message}`); }

  let ctx;
  try {
    ctx = await requireAuth(req);
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }
  if (!['staff', 'library_admin', 'system_admin'].includes(ctx.profile.role)) {
    return errorResponse('Only staff can approve catalog suggestions.', 403);
  }

  const admin = supabaseAdmin();

  const { data: r, error: rErr } = await admin
    .from('new_catalog_requests')
    .select(`
      id, status, library_id, title, author,
      member:profiles!member_id(full_name, user_id),
      library:libraries(name)
    `)
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Suggestion not found.', 404);
  if (r.status !== 'pending') return errorResponse('Suggestion already reviewed.');

  if (ctx.profile.role !== 'system_admin' && ctx.profile.library_id !== r.library_id) {
    return errorResponse('Library scope mismatch.', 403);
  }

  // Atomically flip the suggestion to a temporary 'approving' guard via a
  // status='pending' WHERE clause. Postgres serialises the row update, so
  // two concurrent approve clicks on the same suggestion can't both
  // proceed and end up creating two parallel sets of catalog_items /
  // library_items / copies. Whoever loses sees zero claimed rows and
  // bails with a 409.
  //
  // We can't introduce a brand-new status without a migration, so we
  // settle the loser by writing the *final* approved-state up front and
  // rolling back later if any sub-step fails. The downside is that a
  // mid-flight crash could leave the suggestion as 'approved' with no
  // copies; the audit log lets us reconcile, and a future migration can
  // add an explicit 'approving' transitional state.
  const reviewedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await admin
    .from('new_catalog_requests')
    .update({
      status: 'approved',
      reviewed_by: ctx.profile.id,
      reviewed_at: reviewedAt,
    })
    .eq('id', r.id)
    .eq('status', 'pending')
    .select('id');
  if (claimErr) return errorResponse(claimErr.message, 500);
  if (!claimed || claimed.length === 0) {
    return errorResponse('Suggestion was already reviewed.', 409);
  }

  // Helper to undo the claim if any of the catalog/library/copy steps
  // below fail. Best-effort — if the rollback itself fails, we log and
  // surface the original error so staff can retry once the DB is healthy.
  async function rollbackClaim(reason: string) {
    const { error: rbErr } = await admin
      .from('new_catalog_requests')
      .update({ status: 'pending', reviewed_by: null, reviewed_at: null })
      .eq('id', r.id)
      .eq('status', 'approved')
      .eq('reviewed_at', reviewedAt);
    if (rbErr) {
      console.error('[approve-new-catalog-request] rollback failed:', rbErr.message, 'after:', reason);
    }
  }

  // Reuse existing catalog_item by ISBN, otherwise create one.
  let catalogItemId: string | null = null;
  if (parsed.isbn) {
    const { data: existing } = await admin
      .from('catalog_items').select('id').eq('isbn', parsed.isbn).maybeSingle();
    if (existing) catalogItemId = existing.id;
  }
  if (!catalogItemId) {
    const { data: ci, error: cErr } = await admin
      .from('catalog_items')
      .insert({
        title: parsed.title,
        author: parsed.author ?? null,
        isbn: parsed.isbn ?? null,
        language: parsed.language ?? null,
        publication_year: parsed.publication_year ? Number(parsed.publication_year) : null,
        material_id: parsed.material_id ?? null,
        subject_id: parsed.subject_id ?? null,
      })
      .select('id')
      .single();
    if (cErr) {
      await rollbackClaim(`catalog_items insert: ${cErr.message}`);
      return errorResponse(cErr.message, 500);
    }
    catalogItemId = ci.id;
  }

  // Create the library_item if it doesn't already exist.
  let libraryItemId: string;
  const { data: existingLi } = await admin
    .from('library_items')
    .select('id')
    .eq('library_id', r.library_id)
    .eq('catalog_item_id', catalogItemId)
    .maybeSingle();
  if (existingLi) {
    libraryItemId = existingLi.id;
  } else {
    const { data: li, error: liErr } = await admin
      .from('library_items')
      .insert({ library_id: r.library_id, catalog_item_id: catalogItemId })
      .select('id')
      .single();
    if (liErr) {
      await rollbackClaim(`library_items insert: ${liErr.message}`);
      return errorResponse(liErr.message, 500);
    }
    libraryItemId = li.id;
  }

  // Create the requested number of copies.
  const copyCount = Math.max(1, Math.min(50, Number(parsed.copies) || 1));
  const rows = Array.from({ length: copyCount }, () => ({
    library_item_id: libraryItemId,
    status: 'available' as const,
  }));
  const { error: copErr } = await admin.from('copies').insert(rows);
  if (copErr) {
    await rollbackClaim(`copies insert: ${copErr.message}`);
    return errorResponse(copErr.message, 500);
  }
  // Suggestion was already flipped to 'approved' atomically above; no
  // second write needed here.

  await audit({
    actor_id: ctx.profile.id,
    library_id: r.library_id,
    action: 'new_catalog_request_approved',
    table_name: 'new_catalog_requests',
    record_id: r.id,
    metadata: { catalog_item_id: catalogItemId, library_item_id: libraryItemId, copies: copyCount },
  });

  // Notify the member who suggested the title. Fire-and-forget: email
  // failures shouldn't block the staff response, since the catalog item
  // has already committed and the audit log captures intent.
  try {
    const member = (r as any).member as
      | { full_name: string | null; user_id: string }
      | null;
    const libraryName = (r as any).library?.name ?? 'Municipal Library';
    if (member?.user_id) {
      const { data: userData } = await admin.auth.admin.getUserById(member.user_id);
      const memberEmail = userData?.user?.email ?? null;
      if (memberEmail) {
        const { subject, text, html } = renderCatalogSuggestionApprovedEmail({
          fullName: member.full_name,
          title: (r as any).title,
          author: (r as any).author ?? null,
          libraryName,
        });
        await sendEmail({ to: memberEmail, subject, text, html });
      }
    }
  } catch (e) {
    console.error(
      '[approve-new-catalog-request] failed to send approval email:',
      (e as Error).message,
    );
  }

  return jsonResponse({ success: true, library_item_id: libraryItemId });
});
