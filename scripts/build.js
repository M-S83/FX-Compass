// Assembles the static dashboard in dist/. The URL and publishable key are public by design; access is enforced by the database.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY');
if (SUPABASE_PUBLISHABLE_KEY.startsWith('sb_secret_')) throw new Error('That is a secret key. Use the publishable key.');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
cpSync('web', 'dist', { recursive: true });
cpSync('supabase/functions/_shared/time.js', 'dist/time.js');
cpSync('node_modules/@supabase/supabase-js/dist/umd/supabase.js', 'dist/supabase.js');
writeFileSync('dist/config.js', `export default ${JSON.stringify({ url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY })};\n`);
writeFileSync('dist/_headers', `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; connect-src ${new URL(SUPABASE_URL).origin}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex
  Cache-Control: no-cache
`);
