-- ═══════════════════════════════════════════════════════════════
-- RoLeads 00001 — extensions
-- ═══════════════════════════════════════════════════════════════
create extension if not exists pg_cron;
-- pgcrypto is available by default on Supabase; harmless to assert.
create extension if not exists pgcrypto;
