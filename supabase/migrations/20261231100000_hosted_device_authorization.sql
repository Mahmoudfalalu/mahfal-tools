-- Hosted device-scoped authorization for the MAHFAL Agent Relay.
-- Additive migration: existing relay credentials and legacy jobs remain valid.
-- All authorization tables are service-role-only; RLS intentionally has no client policies.

alter table public.relay_jobs
  add column if not exists device_id uuid,
  add column if not exists agent_id text,
  add column if not exists registry_workspace_id uuid;

create table if not exists public.relay_devices (
  id uuid primary key default gen_random_uuid(),
  owner_credential_id uuid not null references public.relay_credentials(id) on delete cascade,
  label text not null check (char_length(trim(label)) between 1 and 80),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists public.relay_device_workspaces (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.relay_devices(id) on delete cascade,
  workspace text not null check (workspace in ('mahfal-tools', 'mahfal-ai')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (device_id, workspace),
  unique (id, device_id)
);

create table if not exists public.relay_agent_grants (
  id uuid primary key default gen_random_uuid(),
  device_workspace_id uuid not null references public.relay_device_workspaces(id) on delete cascade,
  agent_id text not null check (char_length(trim(agent_id)) between 1 and 128),
  scopes text[] not null check (
    cardinality(scopes) between 1 and 5
    and scopes <@ array['read','diagnose','write','test','build']::text[]
  ),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (device_workspace_id, agent_id)
);

create table if not exists public.relay_pairing_requests (
  id uuid primary key default gen_random_uuid(),
  owner_credential_id uuid not null references public.relay_credentials(id) on delete cascade,
  challenge_hash text not null unique check (challenge_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(trim(label)) between 1 and 80),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > created_at)
);

alter table public.relay_jobs
  add constraint relay_jobs_device_id_fkey
    foreign key (device_id) references public.relay_devices(id) on delete restrict,
  add constraint relay_jobs_registry_workspace_id_fkey
    foreign key (registry_workspace_id) references public.relay_device_workspaces(id) on delete restrict,
  add constraint relay_jobs_device_ownership_complete
    check (
      (device_id is null and agent_id is null and registry_workspace_id is null)
      or
      (device_id is not null and agent_id is not null and registry_workspace_id is not null)
    ),
  add constraint relay_jobs_agent_id_length
    check (agent_id is null or char_length(trim(agent_id)) between 1 and 128);

create index if not exists relay_devices_owner_active_idx
  on public.relay_devices(owner_credential_id) where revoked_at is null;
create index if not exists relay_device_workspaces_device_active_idx
  on public.relay_device_workspaces(device_id) where revoked_at is null;
create index if not exists relay_agent_grants_workspace_agent_active_idx
  on public.relay_agent_grants(device_workspace_id, agent_id) where revoked_at is null;
create index if not exists relay_jobs_device_authorization_idx
  on public.relay_jobs(device_id, registry_workspace_id, agent_id)
  where device_id is not null;

alter table public.relay_devices enable row level security;
alter table public.relay_device_workspaces enable row level security;
alter table public.relay_agent_grants enable row level security;
alter table public.relay_pairing_requests enable row level security;

-- The Edge Function uses the service role after authenticating relay credentials.
-- No anon/authenticated policies are intentionally created.

create or replace function public.authorize_relay_device_job(
  p_owner_credential_id uuid,
  p_device_token_hash text,
  p_agent_id text,
  p_workspace text,
  p_kind text
)
returns table(device_id uuid, agent_id text, registry_workspace_id uuid)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  required_scope text;
  device_row public.relay_devices;
  workspace_row public.relay_device_workspaces;
begin
  required_scope := case p_kind
    when 'inspect' then 'read'
    when 'diagnose' then 'diagnose'
    when 'edit' then 'write'
    when 'test' then 'test'
    when 'build' then 'build'
    else null
  end;
  if required_scope is null then
    raise exception 'Unsupported job kind' using errcode = '22023';
  end if;
  if p_workspace is null or p_workspace not in ('mahfal-tools', 'mahfal-ai')
     or p_device_token_hash is null or p_agent_id is null
     or char_length(trim(p_agent_id)) not between 1 and 128
     or p_device_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid device job authorization request' using errcode = '22023';
  end if;

  select d.* into device_row
  from public.relay_devices d
  where d.owner_credential_id = p_owner_credential_id
    and d.token_hash = p_device_token_hash
    and d.revoked_at is null
  for update;
  if not found then
    raise exception 'Device is not registered or has been revoked' using errcode = '42501';
  end if;

  select w.* into workspace_row
  from public.relay_device_workspaces w
  where w.device_id = device_row.id
    and w.workspace = p_workspace
    and w.revoked_at is null;
  if not found then
    raise exception 'Workspace is not registered to this device' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.relay_agent_grants g
    where g.device_workspace_id = workspace_row.id
      and g.agent_id = p_agent_id
      and g.revoked_at is null
      and required_scope = any(g.scopes)
  ) then
    raise exception 'Agent grant is missing, revoked, or out of scope' using errcode = '42501';
  end if;

  update public.relay_devices set last_used_at = now() where id = device_row.id;
  return query select device_row.id, p_agent_id, workspace_row.id;
end;
$function$;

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
  select j.* into job_row from public.relay_jobs j
  where j.id = p_job_id and j.status = 'running'
    and j.lease_owner = p_worker_id and j.lease_until > now();
  if not found then return false; end if;

  -- Hosted remote jobs must always carry complete device ownership metadata.
  if job_row.device_id is null then return false; end if;
  if job_row.agent_id is null or job_row.registry_workspace_id is null then return false; end if;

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
    join public.relay_device_workspaces w
      on w.device_id = d.id
    join public.relay_agent_grants g
      on g.device_workspace_id = w.id
    where d.id = job_row.device_id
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

revoke all on function public.authorize_relay_device_job(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.validate_relay_job_authorization(uuid, uuid) from public, anon, authenticated;
grant execute on function public.authorize_relay_device_job(uuid, text, text, text, text) to service_role;
grant execute on function public.validate_relay_job_authorization(uuid, uuid) to service_role;
