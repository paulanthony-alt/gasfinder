// Shared price reports (optional).
//
// Fill these in to let everyone who uses this copy of the app see each other's
// price reports. Leave them empty and reports stay on each person's device.
// Setup steps: see "Shared prices" in README.md.
//
// The anon key is designed to be public: the database only lets it add
// reports and read recent ones (see supabase/schema.sql).
export const SHARED = {
  url: '', // e.g. 'https://abcdefghijklmnop.supabase.co'
  anonKey: '', // the project's "anon public" key
};
