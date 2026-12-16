-- Keeps area averages, trend models and accuracy checks up to date for free:
-- pg_cron (inside the database) calls the sync-averages edge function every
-- six hours. The function itself does real work at most once every 5 hours,
-- so extra calls cost nothing.
--
-- Run once in the SQL editor after deploying sync-averages. Replace
-- YOUR_PROJECT_REF and YOUR_ANON_KEY (the same public key as in js/config.js).

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'gasfinder-sync-averages';

select cron.schedule(
  'gasfinder-sync-averages',
  '17 */6 * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/sync-averages',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'apikey', 'YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
