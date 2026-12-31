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

  -- Acquire authorization locks in a fixed order. Workspace lifecycle RPCs
  -- use this same device -> credential -> workspace -> grant order.
  perform 1 from public.relay_devices d
  where d.id = job_row.device_id
    and d.owner_credential_id = job_row.created_by
    and d.revoked_at is null
  for share;
  if not found then return false; end if;

  perform 1 from public.relay_credentials c
  where c.id = job_row.created_by
    and c.revoked_at is null
  for share;
  if not found then return false; end if;

  perform 1 from public.relay_device_workspaces w
  where w.id = job_row.registry_workspace_id
    and w.device_id = job_row.device_id
    and w.workspace = job_row.workspace
    and w.revoked_at is null
  for share;
  if not found then return false; end if;

  perform 1 from public.relay_agent_grants g
  where g.device_workspace_id = job_row.registry_workspace_id
    and g.agent_id = job_row.agent_id
    and g.revoked_at is null
    and required_scope = any(g.scopes)
  for share;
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


-- Pairing is a single transaction: a failed device insert rolls back challenge
-- consumption, so the caller can retry without creating a replacement challenge.
create or replace function public.pair_relay_device(
  p_owner_credential_id uuid,
  p_challenge_hash text,
  p_device_token_hash text
)
returns table(id uuid, label text, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  pairing_row public.relay_pairing_requests;
  device_row public.relay_devices;
begin
  if p_challenge_hash is null or p_challenge_hash !~ '^[0-9a-f]{64}
  from public.relay_pairing_requests p
  where p.owner_credential_id = p_owner_credential_id
    and p.challenge_hash = p_challenge_hash
    and p.consumed_at is null
    and p.expires_at > now()
  for update;
  if not found then
    raise exception 'Pairing challenge is invalid, expired, or already used'
      using errcode = '42501';
  end if;

  update public.relay_pairing_requests p
  set consumed_at = now()
  where p.id = pairing_row.id and p.consumed_at is null;

  insert into public.relay_devices(owner_credential_id, label, token_hash)
  values (p_owner_credential_id, pairing_row.label, p_device_token_hash)
  returning * into device_row;

  return query select device_row.id, device_row.label, device_row.created_at;
end;
$function$;

-- Serialize workspace lifecycle changes against authorization validation.
-- Both paths acquire device, credential, workspace, then grant locks.
create or replace function public.register_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace text
)
returns table(id uuid, device_id uuid, workspace text, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  if p_workspace is null or p_workspace not in ('mahfal-tools', 'mahfal-ai') then
    raise exception 'Unsupported workspace' using errcode = '22023';
  end if;

  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
    and d.revoked_at is null
  for update;
  if not found then
    raise exception 'Active device not found' using errcode = '42501';
  end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then
    raise exception 'Owner credential is revoked' using errcode = '42501';
  end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.device_id = p_device_id and w.workspace = p_workspace
  for update;

  if found then
    if workspace_row.revoked_at is not null then
      update public.relay_agent_grants
      set revoked_at = coalesce(revoked_at, now())
      where device_workspace_id = workspace_row.id;
    end if;
    update public.relay_device_workspaces
    set revoked_at = null
    where relay_device_workspaces.id = workspace_row.id;
  else
    insert into public.relay_device_workspaces(device_id, workspace)
    values (p_device_id, p_workspace)
    returning * into workspace_row;
  end if;

  return query select workspace_row.id, workspace_row.device_id,
    workspace_row.workspace, workspace_row.created_at;
end;
$function$;

create or replace function public.revoke_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
  for update;
  if not found then return false; end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then return false; end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.id = p_workspace_id and w.device_id = p_device_id
    and w.revoked_at is null
  for update;
  if not found then return false; end if;

  update public.relay_agent_grants
  set revoked_at = coalesce(revoked_at, now())
  where device_workspace_id = workspace_row.id;

  update public.relay_device_workspaces
  set revoked_at = now()
  where id = workspace_row.id;
  return true;
end;
$function$;

revoke all on function public.pair_relay_device(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.register_relay_device_workspace(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.revoke_relay_device_workspace(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.pair_relay_device(uuid, text, text) to service_role;
grant execute on function public.register_relay_device_workspace(uuid, uuid, text) to service_role;
grant execute on function public.revoke_relay_device_workspace(uuid, uuid, uuid) to service_role;

     or p_device_token_hash is null or p_device_token_hash !~ '^[0-9a-f]{64}
  from public.relay_pairing_requests p
  where p.owner_credential_id = p_owner_credential_id
    and p.challenge_hash = p_challenge_hash
    and p.consumed_at is null
    and p.expires_at > now()
  for update;
  if not found then
    raise exception 'Pairing challenge is invalid, expired, or already used'
      using errcode = '42501';
  end if;

  update public.relay_pairing_requests
  set consumed_at = now()
  where id = pairing_row.id and consumed_at is null;

  return query
    insert into public.relay_devices(owner_credential_id, label, token_hash)
    values (p_owner_credential_id, pairing_row.label, p_device_token_hash)
    returning relay_devices.id, relay_devices.label, relay_devices.created_at;
end;
$function$;

-- Serialize workspace lifecycle changes against authorization validation.
-- Both paths acquire device, credential, workspace, then grant locks.
create or replace function public.register_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace text
)
returns table(id uuid, device_id uuid, workspace text, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  if p_workspace is null or p_workspace not in ('mahfal-tools', 'mahfal-ai') then
    raise exception 'Unsupported workspace' using errcode = '22023';
  end if;

  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
    and d.revoked_at is null
  for update;
  if not found then
    raise exception 'Active device not found' using errcode = '42501';
  end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then
    raise exception 'Owner credential is revoked' using errcode = '42501';
  end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.device_id = p_device_id and w.workspace = p_workspace
  for update;

  if found then
    if workspace_row.revoked_at is not null then
      update public.relay_agent_grants
      set revoked_at = coalesce(revoked_at, now())
      where device_workspace_id = workspace_row.id;
    end if;
    update public.relay_device_workspaces
    set revoked_at = null
    where relay_device_workspaces.id = workspace_row.id;
  else
    insert into public.relay_device_workspaces(device_id, workspace)
    values (p_device_id, p_workspace)
    returning * into workspace_row;
  end if;

  return query select workspace_row.id, workspace_row.device_id,
    workspace_row.workspace, workspace_row.created_at;
end;
$function$;

create or replace function public.revoke_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
  for update;
  if not found then return false; end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then return false; end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.id = p_workspace_id and w.device_id = p_device_id
    and w.revoked_at is null
  for update;
  if not found then return false; end if;

  update public.relay_agent_grants
  set revoked_at = coalesce(revoked_at, now())
  where device_workspace_id = workspace_row.id;

  update public.relay_device_workspaces
  set revoked_at = now()
  where id = workspace_row.id;
  return true;
end;
$function$;

revoke all on function public.pair_relay_device(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.register_relay_device_workspace(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.revoke_relay_device_workspace(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.pair_relay_device(uuid, text, text) to service_role;
grant execute on function public.register_relay_device_workspace(uuid, uuid, text) to service_role;
grant execute on function public.revoke_relay_device_workspace(uuid, uuid, uuid) to service_role;
 then
    raise exception 'Invalid pairing data' using errcode = '22023';
  end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then
    raise exception 'Owner credential is revoked' using errcode = '42501';
  end if;

  select p.* into pairing_row
  from public.relay_pairing_requests p
  where p.owner_credential_id = p_owner_credential_id
    and p.challenge_hash = p_challenge_hash
    and p.consumed_at is null
    and p.expires_at > now()
  for update;
  if not found then
    raise exception 'Pairing challenge is invalid, expired, or already used'
      using errcode = '42501';
  end if;

  update public.relay_pairing_requests
  set consumed_at = now()
  where id = pairing_row.id and consumed_at is null;

  return query
    insert into public.relay_devices(owner_credential_id, label, token_hash)
    values (p_owner_credential_id, pairing_row.label, p_device_token_hash)
    returning relay_devices.id, relay_devices.label, relay_devices.created_at;
end;
$function$;

-- Serialize workspace lifecycle changes against authorization validation.
-- Both paths acquire device, credential, workspace, then grant locks.
create or replace function public.register_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace text
)
returns table(id uuid, device_id uuid, workspace text, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  if p_workspace is null or p_workspace not in ('mahfal-tools', 'mahfal-ai') then
    raise exception 'Unsupported workspace' using errcode = '22023';
  end if;

  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
    and d.revoked_at is null
  for update;
  if not found then
    raise exception 'Active device not found' using errcode = '42501';
  end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then
    raise exception 'Owner credential is revoked' using errcode = '42501';
  end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.device_id = p_device_id and w.workspace = p_workspace
  for update;

  if found then
    if workspace_row.revoked_at is not null then
      update public.relay_agent_grants
      set revoked_at = coalesce(revoked_at, now())
      where device_workspace_id = workspace_row.id;
    end if;
    update public.relay_device_workspaces
    set revoked_at = null
    where relay_device_workspaces.id = workspace_row.id;
  else
    insert into public.relay_device_workspaces(device_id, workspace)
    values (p_device_id, p_workspace)
    returning * into workspace_row;
  end if;

  return query select workspace_row.id, workspace_row.device_id,
    workspace_row.workspace, workspace_row.created_at;
end;
$function$;

create or replace function public.revoke_relay_device_workspace(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
begin
  perform 1 from public.relay_devices d
  where d.id = p_device_id and d.owner_credential_id = p_owner_credential_id
  for update;
  if not found then return false; end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then return false; end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.id = p_workspace_id and w.device_id = p_device_id
    and w.revoked_at is null
  for update;
  if not found then return false; end if;

  update public.relay_agent_grants
  set revoked_at = coalesce(revoked_at, now())
  where device_workspace_id = workspace_row.id;

  update public.relay_device_workspaces
  set revoked_at = now()
  where id = workspace_row.id;
  return true;
end;
$function$;

revoke all on function public.pair_relay_device(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.register_relay_device_workspace(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.revoke_relay_device_workspace(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.pair_relay_device(uuid, text, text) to service_role;
grant execute on function public.register_relay_device_workspace(uuid, uuid, text) to service_role;
grant execute on function public.revoke_relay_device_workspace(uuid, uuid, uuid) to service_role;
