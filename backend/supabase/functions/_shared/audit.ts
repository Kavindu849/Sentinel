import { supabaseAdmin } from './supabaseAdmin.ts';

export async function audit(opts: {
  actor_id?: string | null;
  library_id?: string | null;
  action: string;
  table_name?: string | null;
  record_id?: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<void> {
  const admin = supabaseAdmin();
  const { error } = await admin.from('audit_logs').insert({
    actor_id: opts.actor_id ?? null,
    library_id: opts.library_id ?? null,
    action: opts.action,
    table_name: opts.table_name ?? null,
    record_id: opts.record_id ?? null,
    metadata: opts.metadata ?? null,
  });
  if (error) {
    console.error('[audit] failed to write log:', error.message);
  }
}
