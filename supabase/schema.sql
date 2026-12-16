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

-- ---------------------------------------------------------------------------
-- Estimates: area averages brought up to today, and station estimates from
-- older reports. See js/estimate.js for the method. The sync-averages edge
-- function fills these tables from free public data (EIA and NYSERDA) and
-- checks the estimates against later reports. Public data only: anyone may
-- read it through estimate_inputs(); only the function (service role) writes.

-- Which area average a report was compared with (an area code from js/areas.js).
alter table public.price_reports add column if not exists area text
  check (area is null or area ~ '^[A-Za-z0-9_-]{2,30}$');
grant insert (area) on public.price_reports to anon, authenticated;

create table if not exists public.area_prices (
  area text not null,          -- EIA area code, 'NY-<region>' (derived), or 'NYSERDA-<region>' (raw)
  grade text not null check (grade in ('regular', 'midgrade', 'premium', 'diesel')),
  period date not null,        -- survey week (EIA: the Monday)
  value numeric(6, 3) not null check (value > 0 and value < 100),
  source text not null check (source in ('eia', 'nyserda', 'derived')),
  primary key (area, grade, period)
);

create table if not exists public.area_models (
  area text not null,
  grade text not null,
  "betaUp" numeric not null,
  "betaDown" numeric not null,
  n integer not null,
  "maeWeekly" numeric not null,
  "maeNowcast" numeric not null,
  q80 numeric not null,
  updated_at timestamptz not null default now(),
  primary key (area, grade)
);

create table if not exists public.estimate_stats (
  id integer primary key check (id = 1),
  n integer not null,
  mae numeric,
  q80 numeric,
  bias numeric,
  "maeUnadjusted" numeric,
  buckets jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.sync_state (
  key text primary key,
  at timestamptz not null default now(),
  value text
);

-- Stations nobody has reported: brand and neighbourhood patterns (patternBacktest
-- in js/estimate.js). Reports carry the station's brand from OpenStreetMap;
-- estimate_stats row 2 holds the patterns' accuracy check.
alter table public.price_reports add column if not exists brand text
  check (brand is null or length(brand) between 1 and 60);
grant insert (brand) on public.price_reports to anon, authenticated;

alter table public.estimate_stats drop constraint if exists estimate_stats_id_check;
alter table public.estimate_stats add constraint estimate_stats_id_check check (id in (1, 2));
alter table public.estimate_stats add column if not exists stations integer;
alter table public.estimate_stats add column if not exists params jsonb;

create table if not exists public.brand_gaps (
  brand text primary key check (length(brand) between 1 and 60), -- brandKey() of the brand
  gap numeric(6, 3) not null,  -- $/gal above (+) or below (-) the area average
  stations integer not null,   -- reported stations behind it
  updated_at timestamptz not null default now()
);

alter table public.area_prices enable row level security;
alter table public.area_models enable row level security;
alter table public.estimate_stats enable row level security;
alter table public.sync_state enable row level security;
alter table public.brand_gaps enable row level security;
revoke all on public.area_prices, public.area_models, public.estimate_stats, public.sync_state, public.brand_gaps from anon, authenticated;
-- The sync function (service role) reads and writes these through the REST API.
grant select, insert, update on public.area_prices, public.area_models, public.estimate_stats, public.sync_state to service_role;
grant select on public.price_reports to service_role;
grant select, insert, update, delete on public.brand_gaps to service_role;

-- Everything the app needs to compute averages and estimates for up to 12 areas.
create or replace function public.estimate_inputs(p_areas text[], p_since date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'series', coalesce((
      select jsonb_object_agg(area, grades) from (
        select area, jsonb_object_agg(grade, pts) as grades from (
          select area, grade, jsonb_agg(jsonb_build_array(period, value) order by period) as pts
          from area_prices
          where area = any (p_areas[1:12]) and source <> 'nyserda'
            and period >= greatest(p_since, current_date - 200)
          group by area, grade
        ) s group by area
      ) t), '{}'::jsonb),
    'models', coalesce((
      select jsonb_object_agg(area, grades) from (
        select area, jsonb_object_agg(grade, to_jsonb(m) - 'area' - 'grade' - 'updated_at') as grades
        from area_models m where area = any (p_areas[1:12]) group by area
      ) t), '{}'::jsonb),
    'stats', (select to_jsonb(s) - 'id' - 'stations' - 'params' from estimate_stats s where id = 1),
    'pattern', (select to_jsonb(s) - 'id' - 'buckets' from estimate_stats s where id = 2),
    'brands', coalesce((
      select jsonb_object_agg(brand, jsonb_build_object('gap', gap, 'stations', stations)) from brand_gaps
    ), '{}'::jsonb),
    'synced_at', (select at from sync_state where key = 'averages')
  );
$$;

revoke all on function public.estimate_inputs(text[], date) from public;
grant execute on function public.estimate_inputs(text[], date) to anon, authenticated;

-- Reports from the last 90 days inside a rectangle, for station estimates.
-- No device ids.
drop function if exists public.station_history(double precision, double precision, double precision, double precision);
create function public.station_history(
  min_lat double precision, max_lat double precision,
  min_lon double precision, max_lon double precision
)
returns table (
  station_id text, station_name text, lat double precision, lon double precision,
  grade text, price numeric, unit text, currency text, reported_at timestamptz, area text, brand text
)
language sql
stable
security definer
set search_path = public
as $$
  select r.station_id, r.station_name, r.lat, r.lon, r.grade, r.price, r.unit, r.currency, r.created_at, r.area, r.brand
  from price_reports r
  where r.lat between min_lat and max_lat
    and r.lon between min_lon and max_lon
    and max_lat - min_lat <= 2 and max_lon - min_lon <= 2
    and r.created_at > now() - interval '90 days'
    and r.area is not null
  order by r.created_at desc
  limit 3000;
$$;

revoke all on function public.station_history(double precision, double precision, double precision, double precision) from public;
grant execute on function public.station_history(double precision, double precision, double precision, double precision) to anon, authenticated;

-- For the sync function: every series since a date, one row per area and grade.
create or replace function public.area_series(p_since date)
returns table (area text, grade text, periods date[], vals numeric[])
language sql
stable
security definer
set search_path = public
as $$
  select area, grade, array_agg(period order by period), array_agg(value order by period)
  from area_prices where period >= p_since and source <> 'nyserda'
  group by area, grade;
$$;

revoke all on function public.area_series(date) from public, anon, authenticated;
grant execute on function public.area_series(date) to service_role;

-- ---------------------------------------------------------------------------
-- Price-drop alerts, sent by Web Push (free: browsers' own push services
-- deliver them). Only the alerts edge function (service role) reads or writes
-- this table; the public anon key has no access at all.
-- A row holds one browser's push address and keys, the place it watches
-- (rounded to about 1 km) and the price to watch for. It is deleted when the
-- person turns the alert off, when the push service says the address is gone,
-- after 5 failed sends in a row, or 180 days after it was last saved (the app
-- renews it quietly while it is in use).
create table if not exists public.price_alerts (
  id bigint generated always as identity primary key,
  endpoint text not null unique check (length(endpoint) between 20 and 1000),
  p256dh text not null check (length(p256dh) between 80 and 100),
  auth text not null check (length(auth) between 16 and 30),
  device_id uuid not null,
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  place text check (length(place) <= 80),
  radius_km numeric(5, 2) not null check (radius_km > 0 and radius_km <= 40),
  grade text not null check (grade in ('regular', 'midgrade', 'premium', 'diesel')),
  threshold numeric(8, 3) not null check (threshold > 0 and threshold < 1000),
  unit text not null check (unit in ('gal', 'L')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  area text check (area is null or area ~ '^[A-Za-z0-9_-]{2,30}$'),
  area_period date,           -- latest weekly average seen
  area_below boolean,         -- was it at or below the threshold
  created_at timestamptz not null default now(),
  saved_at timestamptz not null default now(),
  confirmed_at timestamptz,   -- last "alert is on" message
  last_sent_at timestamptz,   -- last price alert
  fails integer not null default 0
);
create index if not exists price_alerts_device on public.price_alerts (device_id);
alter table public.price_alerts enable row level security;
revoke all on public.price_alerts from anon, authenticated;
grant select, insert, update, delete on public.price_alerts to service_role;
grant select on public.area_prices to service_role;

-- ---------------------------------------------------------------------------
-- Service status, for status.html and the daily check in
-- .github/workflows/monitor.yml. Public (anon): health facts and counts only,
-- nothing about any person or device. 'problems' is empty when all is well.
create extension if not exists pg_cron; -- free on Supabase; schedule.sql uses it too
create or replace function public.service_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with s as (select key, at, value from sync_state),
  f as (
    select
      (select at from s where key = 'averages') as synced_at,
      (select jsonb_build_object('at', at, 'message', value) from s where key = 'averages_error'
        and at > coalesce((select at from s where key = 'averages'), '-infinity')) as sync_error,
      (select max(period) from area_prices where source = 'eia') as eia_week,
      (select max(period) from area_prices where source = 'derived') as ny_region_week,
      (select at from s where key = 'alerts_ok') as alerts_ok_at,
      (select case when value ~ '^\{.*\}$' then value::jsonb end from s where key = 'alerts') as alerts_last,
      (select at from s where key = 'alerts') as alerts_at,
      exists (select 1 from cron.job where jobname = 'gasfinder-alerts' and active) as alerts_scheduled
  )
  select jsonb_build_object(
    'checked_at', now(),
    'averages', jsonb_build_object(
      'synced_at', f.synced_at,
      'last_error', f.sync_error,
      'latest_eia_week', f.eia_week,
      'latest_ny_region_week', f.ny_region_week),
    'alerts', jsonb_build_object(
      'scheduled', f.alerts_scheduled,
      'last_run_at', f.alerts_at,
      'last_ok_at', f.alerts_ok_at,
      'last_run', f.alerts_last,
      'on', (select count(*) from price_alerts)),
    'reports', jsonb_build_object(
      'last_24h', (select count(*) from price_reports where created_at > now() - interval '24 hours'),
      'last_7d', (select count(*) from price_reports where created_at > now() - interval '7 days'),
      'last_90d', (select count(*) from price_reports where created_at > now() - interval '90 days')),
    'estimates', jsonb_build_object(
      'station_checks', (select n from estimate_stats where id = 1),
      'pattern_stations', (select stations from estimate_stats where id = 2)),
    'cron', (select coalesce(jsonb_agg(jsonb_build_object('job', j.jobname, 'schedule', j.schedule, 'active', j.active,
        'last_run', (select jsonb_build_object('at', d.start_time, 'status', d.status) from cron.job_run_details d
                     where d.jobid = j.jobid order by d.start_time desc limit 1)) order by j.jobname), '[]'::jsonb)
      from cron.job j where j.jobname like 'gasfinder-%'),
    'problems', (select coalesce(jsonb_agg(p), '[]'::jsonb) from (values
      (case when f.synced_at is null or f.synced_at < now() - interval '13 hours'
        then 'Area averages have not synced for over 13 hours.' end),
      (case when f.eia_week is null or f.eia_week < current_date - 11
        then 'The newest EIA week is more than 11 days old.' end),
      (case when f.alerts_scheduled and coalesce(f.alerts_ok_at, '-infinity') < now() - interval '3 hours'
        then 'Price alerts have not finished a run for over 3 hours.' end)
    ) v(p) where p is not null)
  )
  from f;
$$;

revoke all on function public.service_status() from public;
grant execute on function public.service_status() to anon, authenticated;
