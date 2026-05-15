-- Smoke-test the RLS helpers. Run inside the Supabase SQL editor.
-- These are basic sanity checks; richer tests should set jwt claims with set_config().

select 'public.user_role' as helper, public.user_role();
select 'public.is_sysadmin' as helper, public.is_sysadmin();
select 'public.is_active' as helper, public.is_active();
select 'public.user_library_id' as helper, public.user_library_id();

-- Policy presence check
select tablename, count(*) as policy_count
from pg_policies
where schemaname = 'public'
group by tablename
order by tablename;
