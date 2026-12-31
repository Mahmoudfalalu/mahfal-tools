-- A successful completion is accepted only while hosted authorization remains valid.
-- Validation locks the job and active authorization rows until finalization commits.
create or replace function public.authorized_complete_relay_job(
  p_job_id uuid,
  p_worker_id uuid,
  p_result jsonb
)
returns setof public.relay_jobs
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    raise exception 'Result must be a JSON object';
  end if;

  if coalesce(
    public.validate_relay_job_authorization(p_job_id, p_worker_id),
    false
  ) then
    return query
      select *
      from public.finish_relay_job(p_job_id, p_worker_id, p_result, null);
  else
    -- If the lease is still owned, record revocation as a failed job.
    -- If the lease is gone/expired, finish_relay_job raises and fails closed.
    return query
      select *
      from public.finish_relay_job(
        p_job_id,
        p_worker_id,
        jsonb_build_object('authorization_revoked', true),
        'Device or agent authorization was revoked before completion.'
      );
  end if;
end;
$function$;

revoke all on function public.authorized_complete_relay_job(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.authorized_complete_relay_job(uuid, uuid, jsonb)
  to service_role;
