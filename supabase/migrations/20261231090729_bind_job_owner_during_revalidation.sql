-- Tighten hosted job revalidation to bind the job to its active owner credential.
-- Also ensure workspace/grant revocation cannot leave a stale owner relationship usable.

create or replace function public.validate_relay_job_authorization(p_job_id uuid, p_worker_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  job_row public.relay_jobs;
  required_scope text;
begin
  select j.* into job_row
  from public.relay_jobs j
  where j.id = p_job_id
    and j.status = 'running'
    and j.lease_owner = p_worker_id
    and j.lease_until > now();
  if not found then return false; end if;

  if job_row.device_id is null
     or job_row.agent_id is null
     or job_row.registry_workspace_id is null
     or job_row.created_by is null then
    return false;
  end if;

  required_scope := case job_row.kind
    when 'inspect' then 'read'
    when 'diagnose' then 'diagnose'
    when 'edit' then 'write'
    when 'test' then 'test'
    when 'build' then 'build'
    else null
  end;
  if required_scope is null then return false; end if;

  return exists (
    select 1
    from public.relay_devices d
    join public.relay_credentials c
      on c.id = d.owner_credential_id
     and c.revoked_at is null
    join public.relay_device_workspaces w
      on w.device_id = d.id
    join public.relay_agent_grants g
      on g.device_workspace_id = w.id
    where d.id = job_row.device_id
      and d.owner_credential_id = job_row.created_by
      and d.revoked_at is null
      and w.id = job_row.registry_workspace_id
      and w.revoked_at is null
      and w.workspace = job_row.workspace
      and g.agent_id = job_row.agent_id
      and g.revoked_at is null
      and required_scope = any(g.scopes)
  );
end;
$function$;

revoke all on function public.validate_relay_job_authorization(uuid, uuid) from public, anon, authenticated;
grant execute on function public.validate_relay_job_authorization(uuid, uuid) to service_role;
