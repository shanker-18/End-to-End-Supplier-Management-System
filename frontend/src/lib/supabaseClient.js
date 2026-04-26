import { createClient } from '@supabase/supabase-js';

const normalizeSupabaseUrl = (url) => {
  const trimmed = String(url || '').trim();
  if (!trimmed) {
    return '';
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }

  return `https://${trimmed}`.replace(/\/+$/, '');
};

const supabaseUrl = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL);
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase credentials. Please check frontend/.env or frontend/.env.local.');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
