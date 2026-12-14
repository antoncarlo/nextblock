// The public Supabase coordinates of this project: the URL and the publishable (anon) key.
// Both ship in the browser bundle and carry no privilege (RLS is the boundary), so the
// browser and the server read them from the same place. The env vars win when set; the
// literals are the project's own public values, so a missing NEXT_PUBLIC_* variable on a
// deployment no longer splits the browser (signed in) from the server (cannot verify).
// The service-role key is NOT here and never has a fallback: see lib/supabase-server.ts.

export const SUPABASE_URL: string =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://krycyeiwsplztagajauh.supabase.co';

export const SUPABASE_PUBLISHABLE_KEY: string =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtyeWN5ZWl3c3BsenRhZ2FqYXVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzAzMzA4ODYsImV4cCI6MjA4NTkwNjg4Nn0.UFp-2sbjXvl2Pv98ItXcpTNsVqsd0aXG3ub9AhfpjHI';
