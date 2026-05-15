-- ============================================================================
-- Add rejection_reason to new_catalog_requests
--
-- Members are now told *why* their suggested title was not added to the
-- catalog (in the rejection email and on the My Requests page). The borrow
-- request and membership request tables already have a rejection_reason
-- column; this migration brings the new-catalog-suggestions table in line
-- so the new reject-new-catalog-request edge function can persist the
-- staff-supplied reason.
--
-- Idempotent so it's safe to re-run on partially-migrated environments.
-- ============================================================================

alter table public.new_catalog_requests
  add column if not exists rejection_reason text;
