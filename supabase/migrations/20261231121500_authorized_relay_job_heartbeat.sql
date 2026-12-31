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
