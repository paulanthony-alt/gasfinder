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
