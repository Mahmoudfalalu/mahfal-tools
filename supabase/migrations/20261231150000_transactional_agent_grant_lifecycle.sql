-- Serialize agent grant creation/updates and revocation with workspace/device lifecycle changes.
-- Lock order matches authorization validation and workspace lifecycle RPCs:
-- device -> owner credential -> workspace -> grant.

create or replace function public.grant_relay_agent_access(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_workspace text,
  p_agent_id text,
  p_scopes text[]
)
returns table(
  id uuid,
  device_workspace_id uuid,
  agent_id text,
  scopes text[],
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  workspace_row public.relay_device_workspaces;
  grant_row public.relay_agent_grants;
begin
  if p_workspace is null or p_workspace not in ('mahfal-tools', 'mahfal-ai')
     or p_agent_id is null or p_agent_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
     or p_scopes is null or cardinality(p_scopes) < 1 or cardinality(p_scopes) > 5
     or exists (
       select 1 from unnest(p_scopes) as requested(scope)
       where requested.scope not in ('read', 'diagnose', 'write', 'test', 'build')
     )
     or cardinality(p_scopes) <> (
       select count(distinct requested.scope) from unnest(p_scopes) as requested(scope)
     ) then
    raise exception 'Invalid agent grant' using errcode = '22023';
  end if;

  perform 1 from public.relay_devices d
  where d.id = p_device_id
    and d.owner_credential_id = p_owner_credential_id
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
  where w.device_id = p_device_id
    and w.workspace = p_workspace
    and w.revoked_at is null
  for update;
  if not found then
    raise exception 'Active registered workspace not found' using errcode = '42501';
  end if;

  select g.* into grant_row
  from public.relay_agent_grants g
  where g.device_workspace_id = workspace_row.id
    and g.agent_id = p_agent_id
  for update;

  if found then
    update public.relay_agent_grants g
    set scopes = p_scopes, revoked_at = null
    where g.id = grant_row.id
    returning g.* into grant_row;
  else
    insert into public.relay_agent_grants(device_workspace_id, agent_id, scopes)
    values (workspace_row.id, p_agent_id, p_scopes)
    returning * into grant_row;
  end if;

  return query select grant_row.id, grant_row.device_workspace_id,
    grant_row.agent_id, grant_row.scopes, grant_row.created_at;
end;
$function$;

create or replace function public.revoke_relay_agent_access(
  p_owner_credential_id uuid,
  p_device_id uuid,
  p_grant_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  grant_workspace_id uuid;
  workspace_row public.relay_device_workspaces;
  grant_row public.relay_agent_grants;
begin
  perform 1 from public.relay_devices d
  where d.id = p_device_id
    and d.owner_credential_id = p_owner_credential_id
  for update;
  if not found then return false; end if;

  perform 1 from public.relay_credentials c
  where c.id = p_owner_credential_id and c.revoked_at is null
  for share;
  if not found then return false; end if;

  -- Read only to discover the workspace lock; lock and re-check the grant below.
  select g.device_workspace_id into grant_workspace_id
  from public.relay_agent_grants g
  join public.relay_device_workspaces w on w.id = g.device_workspace_id
  where g.id = p_grant_id and w.device_id = p_device_id;
  if not found then return false; end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.id = grant_workspace_id and w.device_id = p_device_id
  for update;
  if not found then return false; end if;

  select g.* into grant_row
  from public.relay_agent_grants g
  where g.id = p_grant_id
    and g.device_workspace_id = workspace_row.id
  for update;
  if not found or grant_row.revoked_at is not null then return false; end if;

  update public.relay_agent_grants
  set revoked_at = now()
  where id = grant_row.id;

  return true;
end;
$function$;

revoke all on function public.grant_relay_agent_access(uuid, uuid, text, text, text[])
  from public, anon, authenticated;
revoke all on function public.revoke_relay_agent_access(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.grant_relay_agent_access(uuid, uuid, text, text, text[])
  to service_role;
grant execute on function public.revoke_relay_agent_access(uuid, uuid, uuid)
  to service_role;
