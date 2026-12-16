-- Gasfinder shared price reports, for Supabase (Postgres).
-- Paste into the Supabase SQL editor and run once. Safe to run again.
--
-- What anyone with the app's public (anon) key can do:
--   * add a price report (validated, rate-limited per device)
--   * read the latest report per station and grade, from the last 7 days,
--     inside a map rectangle, through prices_near()
-- They cannot read raw rows (no device ids), edit or delete anything.

create table if not exists public.price_reports (
  id bigint generated always as identity primary key,
  station_id text not null check (length(station_id) between 3 and 80),
  station_name text check (length(station_name) <= 120),
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  grade text not null check (grade in ('regular', 'midgrade', 'premium', 'diesel')),
  price numeric(8, 3) not null check (price > 0 and price < 1000),
  unit text not null check (unit in ('gal', 'L')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  device_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists price_reports_area on public.price_reports (lat, lon, created_at desc);
create index if not exists price_reports_station on public.price_reports (station_id, grade, created_at desc);
create index if not exists price_reports_device on public.price_reports (device_id, created_at desc);

-- Stamp the server time (no back-dating) and limit how fast one device can post.
create or replace function public.price_reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.created_at := now();
  if (select count(*) from price_reports
      where device_id = new.device_id and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many reports from this device. Try again later.' using errcode = 'P0001';
  end if;
  if exists (select 1 from price_reports
      where device_id = new.device_id and station_id = new.station_id and grade = new.grade
        and price = new.price and created_at > now() - interval '10 minutes') then
    raise exception 'This price was just reported.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists price_reports_before_insert on public.price_reports;
create trigger price_reports_before_insert
  before insert on public.price_reports
  for each row execute function public.price_reports_before_insert();

-- Row level security: inserts only. Reads go through prices_near().
alter table public.price_reports enable row level security;

drop policy if exists "anyone can add a report" on public.price_reports;
create policy "anyone can add a report" on public.price_reports
  for insert to anon, authenticated
  with check (true);

revoke all on public.price_reports from anon, authenticated;
grant insert (station_id, station_name, lat, lon, grade, price, unit, currency, device_id)
  on public.price_reports to anon, authenticated;

-- Latest report per station and grade inside a rectangle, last 7 days,
-- with how many reports that station and grade got in the last 24 hours.
create or replace function public.prices_near(
  min_lat double precision, max_lat double precision,
  min_lon double precision, max_lon double precision
)
returns table (
  station_id text, station_name text, lat double precision, lon double precision,
  grade text, price numeric, unit text, currency text,
  reported_at timestamptz, reports_24h integer
)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (r.station_id, r.grade)
    r.station_id, r.station_name, r.lat, r.lon,
    r.grade, r.price, r.unit, r.currency,
    r.created_at,
    (select count(*)::int from price_reports c
      where c.station_id = r.station_id and c.grade = r.grade
        and c.created_at > now() - interval '24 hours')
  from price_reports r
  where r.lat between min_lat and max_lat
    and r.lon between min_lon and max_lon
    and max_lat - min_lat <= 2 and max_lon - min_lon <= 2   -- no whole-map dumps
    and r.created_at > now() - interval '7 days'
  order by r.station_id, r.grade, r.created_at desc
  limit 3000;
$$;

revoke all on function public.prices_near(double precision, double precision, double precision, double precision) from public;
grant execute on function public.prices_near(double precision, double precision, double precision, double precision) to anon, authenticated;

-- Optional: delete reports older than 30 days. Run by hand, or schedule it
-- with Supabase's pg_cron extension:
--   select cron.schedule('gasfinder-cleanup', '17 4 * * *',
--     $$delete from public.price_reports where created_at < now() - interval '30 days'$$);

-- ---------------------------------------------------------------------------
-- Google prices: a call counter that keeps use inside Google's free allowance.
-- The google-prices edge function calls google_quota_take() before every
-- Google request and only goes ahead when it answers 'ok'. Only the function
-- (with the service role) can use it; the public anon key cannot.
-- Days and months are counted in Pacific time, like Google's billing.

create table if not exists public.google_usage (
  day date not null,
  device_id uuid not null,
  calls integer not null default 0,
  primary key (day, device_id)
);
alter table public.google_usage enable row level security;
revoke all on public.google_usage from anon, authenticated;

create or replace function public.google_quota_take(
  p_device uuid, p_monthly integer, p_daily integer, p_device_daily integer
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/Los_Angeles')::date;
  month_calls integer;
  day_calls integer;
  device_calls integer;
begin
  perform pg_advisory_xact_lock(hashtext('gasfinder.google_quota'));
  select coalesce(sum(calls), 0) into month_calls from google_usage where day >= date_trunc('month', today)::date;
  select coalesce(sum(calls), 0) into day_calls from google_usage where day = today;
  select coalesce(sum(calls), 0) into device_calls from google_usage where day = today and device_id = p_device;
  if month_calls >= p_monthly then return 'monthly'; end if;
  if day_calls >= p_daily then return 'daily'; end if;
  if device_calls >= p_device_daily then return 'device'; end if;
  insert into google_usage (day, device_id, calls) values (today, p_device, 1)
    on conflict (day, device_id) do update set calls = google_usage.calls + 1;
  delete from google_usage where day < today - 400;
  return 'ok';
end;
$$;

revoke all on function public.google_quota_take(uuid, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.google_quota_take(uuid, integer, integer, integer) to service_role;
