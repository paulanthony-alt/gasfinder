// Shared price reports (optional).
//
// Fill these in to let everyone who uses this copy of the app see each other's
// price reports. Leave them empty and reports stay on each person's device.
// Setup steps: see "Shared prices" in README.md.
//
// The anon key is designed to be public: the database only lets it add
// reports and read recent ones (see supabase/schema.sql).
export const SHARED = {
  url: 'https://nlfqzrvuhbyyzefcckap.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5sZnF6cnZ1aGJ5eXplZmNja2FwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNzIzNzIsImV4cCI6MjExMjk0ODM3Mn0.t2WElKYthUgVO7CN1dQmySpwGf1ho40MM5wZAbeSBUA', // public by design: insert + recent reads only
};

// Google Maps (optional). A browser key that Google only accepts on this site,
// for the Maps JavaScript API. Keep it empty here: the deploy workflow fills it
// in from the GOOGLE_MAPS_BROWSER_KEY repository secret. With a key the map is
// a Google map and US stations get Google's prices, through the google-prices
// edge function, whose own key stays on the server. See "Google prices" in
// README.md.
export const GOOGLE = { mapsKey: '' };

// Price alerts by Web Push (optional). The public half of the key pair that
// signs the app's push messages: public by design, like a padlock anyone can
// see. The private half is only a Supabase secret (VAPID_PRIVATE_KEY) used by
// the alerts edge function. Leave empty to hide price alerts.
export const PUSH = { publicKey: 'BGt_rPEfC3WgkyK2EZZ1y2AC76Y786-ml-1MyUuBlMFh7Vi2FlqZrAW7zPcukRZ9avBxojx8avpFtAOB2vnRG-U' };
