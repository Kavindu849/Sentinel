-- ============================================================================
-- Migration 4: Fix tg_audit_log so it doesn't reference column names that
-- don't exist on every audited table.
--
-- The previous version used `(new).library_id` / `(new).id` inside a CASE
-- expression. PL/pgSQL parses every branch at run-time against the actual
-- record type, so inserting into `libraries` (which has no library_id column)
-- aborted with: column "library_id" not found in data type libraries.
--
-- Fix: project to jsonb and pull fields by name; coerce back to uuid when
-- present. This works for every table regardless of its column set.
-- ============================================================================

create or replace function public.tg_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid;
  v_lib     uuid;
  v_record  text;
  v_meta    jsonb;
  v_action  text;
begin
  v_actor := public.user_profile_id();

  v_action := tg_op || '_' || tg_table_name;

  if tg_op = 'DELETE' then
    v_record := (to_jsonb(old)->>'id');
    v_lib    := case
      when tg_table_name = 'profiles'  then nullif(to_jsonb(old)->>'library_id', '')::uuid
      when tg_table_name = 'libraries' then nullif(to_jsonb(old)->>'id', '')::uuid
      else null
    end;
    v_meta := jsonb_build_object('old', to_jsonb(old));
  else
    v_record := (to_jsonb(new)->>'id');
    v_lib    := case
      when tg_table_name = 'profiles'  then nullif(to_jsonb(new)->>'library_id', '')::uuid
      when tg_table_name = 'libraries' then nullif(to_jsonb(new)->>'id', '')::uuid
      else null
    end;
    v_meta := case when tg_op = 'UPDATE'
                   then jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new))
                   else jsonb_build_object('new', to_jsonb(new))
              end;
  end if;

  insert into public.audit_logs(actor_id, library_id, action, table_name, record_id, metadata)
  values (v_actor, v_lib, v_action, tg_table_name, v_record, v_meta);

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
