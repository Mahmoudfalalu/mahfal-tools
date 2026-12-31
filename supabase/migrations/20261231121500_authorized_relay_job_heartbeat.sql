-- Lock the authorization rows while validating. A concurrent revocation must
-- either commit before this check or wait until the heartbeat transaction ends.
create or replace function public.validate_relay_job_authorization(
  p_job_id uuid,
  p_worker_id uuid
)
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
    and j.lease_until > now()
  for update;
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

  perform 1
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
  for share of d, c, w, g;

  return found;
end;
$function$;

revoke all on function public.validate_relay_job_authorization(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.validate_relay_job_authorization(uuid, uuid)
  to service_role;

-- Make authorization validation and lease renewal one database transaction.
-- This narrows the revocation/heartbeat race and ensures denied jobs are finalized.
create or replace function public.authorized_heartbeat_relay_job(
  p_job_id uuid,
  p_worker_id uuid,
  p_lease_seconds integer
)
returns table(lease_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- A missing, expired, or differently owned lease is not an authorization
  -- revocation and must not be finalized by this worker.
  if not exists (
    select 1
    from public.relay_jobs j
    where j.id = p_job_id
      and j.status = 'running'
      and j.lease_owner = p_worker_id
      and j.lease_until > now()
  ) then
    return;
  end if;

  if not coalesce(
    public.validate_relay_job_authorization(p_job_id, p_worker_id),
    false
  ) then
    perform public.finish_relay_job(
      p_job_id,
      p_worker_id,
      jsonb_build_object('authorization_revoked', true),
      'Device or agent authorization was revoked during execution.'
    );
    return;
  end if;

  return query
    select heartbeat.lease_until
    from public.heartbeat_relay_job(
      p_job_id,
      p_worker_id,
      p_lease_seconds
    ) as heartbeat;
end;
$function$;

revoke all on function public.authorized_heartbeat_relay_job(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.authorized_heartbeat_relay_job(uuid, uuid, integer)
  to service_role;
