begin;

create table if not exists public.kpi_event_notifications (
  event_id text primary key,
  recipient_id text not null,
  task_id text not null default '',
  source_kind text not null,
  source_id text not null,
  message text not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'accepted')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  provider_id text not null default '',
  last_error text not null default '',
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);
alter table public.kpi_event_notifications enable row level security;
revoke all on public.kpi_event_notifications from public, anon, authenticated;
grant select, insert, update, delete on public.kpi_event_notifications to service_role;
create index if not exists kpi_event_notifications_pending
  on public.kpi_event_notifications(next_attempt_at) where status <> 'accepted';

create or replace function public.kpi_enqueue_event_notifications()
returns trigger language plpgsql security invoker set search_path = public, pg_temp
as $$
declare item jsonb;
begin
  if jsonb_typeof(new.record->'NotificationEvents') <> 'array' then return new; end if;
  for item in select value from jsonb_array_elements(new.record->'NotificationEvents') loop
    if coalesce(item->>'eventId', '') <> '' and coalesce(item->>'recipientId', '') <> '' then
      insert into public.kpi_event_notifications
        (event_id, recipient_id, task_id, source_kind, source_id, message)
      values
        (left(item->>'eventId', 200), left(item->>'recipientId', 200),
         left(coalesce(item->>'taskId', ''), 200), TG_TABLE_NAME, new.id,
         left(coalesce(item->>'message', ''), 10000))
      on conflict (event_id) do nothing;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.kpi_enqueue_event_notifications() from public, anon, authenticated;
grant execute on function public.kpi_enqueue_event_notifications() to service_role;

drop trigger if exists kpi_note_notification_created on public.kpi_notes;
drop trigger if exists kpi_event_notification_note on public.kpi_notes;
create trigger kpi_event_notification_note after insert or update on public.kpi_notes
  for each row execute function public.kpi_enqueue_event_notifications();
drop trigger if exists kpi_event_notification_report on public.kpi_reports;
create trigger kpi_event_notification_report after insert on public.kpi_reports
  for each row execute function public.kpi_enqueue_event_notifications();

create or replace function public.kpi_claim_event_notification(p_event_id text default null)
returns table(event_id text, recipient_id text, task_id text, message text, source_kind text, lease_token uuid)
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare selected_id text; token uuid := gen_random_uuid();
begin
  select notification.event_id into selected_id
  from public.kpi_event_notifications notification
  where (p_event_id is null or notification.event_id = p_event_id)
    and ((notification.status = 'pending' and notification.next_attempt_at <= now())
      or (notification.status = 'processing' and notification.lease_until < now()))
  order by notification.next_attempt_at, notification.created_at
  for update skip locked limit 1;
  if selected_id is null then return; end if;
  return query update public.kpi_event_notifications notification
  set status = 'processing', lease_token = token, lease_until = now() + interval '10 minutes',
    attempts = notification.attempts + 1
  where notification.event_id = selected_id
  returning notification.event_id, notification.recipient_id, notification.task_id,
    notification.message, notification.source_kind, notification.lease_token;
end;
$$;
revoke all on function public.kpi_claim_event_notification(text) from public, anon, authenticated;
grant execute on function public.kpi_claim_event_notification(text) to service_role;

create or replace function public.kpi_finish_event_notification(
  p_event_id text, p_lease_token uuid, p_accepted boolean,
  p_provider_id text default '', p_error text default '')
returns boolean language plpgsql security invoker set search_path = public, pg_temp
as $$
declare affected integer;
begin
  update public.kpi_event_notifications
  set status = case when p_accepted then 'accepted' else 'pending' end,
    provider_id = case when p_accepted then left(coalesce(p_provider_id, ''), 500) else provider_id end,
    last_error = case when p_accepted then '' else left(coalesce(p_error, ''), 300) end,
    accepted_at = case when p_accepted then now() else accepted_at end,
    next_attempt_at = now() + interval '10 minutes', lease_token = null, lease_until = null
  where event_id = p_event_id and lease_token = p_lease_token and status = 'processing';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;
revoke all on function public.kpi_finish_event_notification(text, uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.kpi_finish_event_notification(text, uuid, boolean, text, text) to service_role;

commit;
