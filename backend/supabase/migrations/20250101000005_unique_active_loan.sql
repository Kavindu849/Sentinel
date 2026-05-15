-- Guarantee that a copy can have at most one active ('issued') loan at a time.
-- Returned/lost transactions remain unconstrained so historic loans coexist.
--
-- This is a safety net behind the application logic in issue-copy:
--   * issue-copy already does an atomic conditional UPDATE on copies that
--     prevents two callers from both flipping a copy to 'borrowed', but
--   * if anything ever bypasses that path (manual SQL, a future code path,
--     a concurrent insert that beats the copy update), this index makes a
--     duplicate active loan impossible at the data layer.

create unique index if not exists borrow_transactions_one_active_per_copy
  on public.borrow_transactions (copy_id)
  where status = 'issued';
