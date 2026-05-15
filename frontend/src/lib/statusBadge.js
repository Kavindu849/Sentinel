/**
 * Single source of truth for status→badge-color mapping. Use this everywhere
 * we render a status pill so semantics stay consistent across pages.
 *
 *   green  -> success / active / completed in a positive way
 *            (approved, fulfilled [shown as "Approved"], issued,
 *             active, returned, available)
 *   red    -> failure / negative terminal state
 *            (rejected, cancelled, lost, disabled, overdue)
 *   amber  -> in-progress / awaiting human action
 *            (pending)
 *   gray   -> neutral / archived / out of scope
 *            (withdrawn, reserved, inactive, unknown)
 */

const GREEN = new Set([
  'approved',
  'fulfilled',
  'issued',
  'active',
  'returned',
  'available',
])

const RED = new Set([
  'rejected',
  'cancelled',
  'canceled',
  'lost',
  'disabled',
  'overdue',
  'failed',
])

const AMBER = new Set(['pending', 'awaiting', 'in_review'])

const GRAY = new Set(['withdrawn', 'reserved', 'inactive', 'unknown', 'borrowed'])

export function statusBadgeClass(status) {
  if (status == null) return 'badge badge--gray'
  const s = String(status).toLowerCase()
  if (GREEN.has(s)) return 'badge badge--green'
  if (RED.has(s)) return 'badge badge--red'
  if (AMBER.has(s)) return 'badge badge--amber'
  if (GRAY.has(s)) return 'badge badge--gray'
  return 'badge'
}

// Display overrides for statuses whose stored DB value isn't the friendliest
// label for end users. The DB / edge functions still see the original enum
// (e.g. 'fulfilled' for borrow_requests) — this just changes how it renders.
const LABEL_OVERRIDES = {
  in_review: 'In review',
  fulfilled: 'Approved',
}

/**
 * Pretty-prints a status enum for display: lowercase snake_case → "Title case".
 * Falls back to '—' for nullish values.
 */
export function statusLabel(status) {
  if (status == null) return '—'
  const s = String(status)
  if (LABEL_OVERRIDES[s]) return LABEL_OVERRIDES[s]
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ')
}

/**
 * Maps the numeric profile.status (1 active / 0 pending / -1 disabled) to the
 * standard status name so it can flow through statusBadgeClass / statusLabel.
 */
export function profileStatusName(status) {
  if (status === 1) return 'active'
  if (status === 0) return 'pending'
  if (status === -1) return 'disabled'
  return 'unknown'
}
