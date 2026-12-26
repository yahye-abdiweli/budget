// Links a bank account to the budget app through Enable Banking, read only.
// The private key lives in this project's secrets as BANK_APP_ID and BANK_KEY, never in the app or this repository.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { BANKS, pickBank, present, rowsFrom, signed, tidyKey } from './core.js';

const APP = 'https://yahye-abdiweli.github.io/budget/', EB = 'https://api.enablebanking.com', DAY = 864e5;
const HERE = Deno.env.get('SUPABASE_URL') + '/functions/v1/bank';
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const cors = { 'Access-Control-Allow-Origin': new URL(APP).origin, 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST' };
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store' } });
const must = <T>({ data, error }: { data: T; error: unknown }) => { if (error) throw error; return data; };
const appId = (Deno.env.get('BANK_APP_ID') || '').trim(), pem = tidyKey(Deno.env.get('BANK_KEY'));

async function eb(path: string, { method, body, headers }: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(EB + path, { method: method || (body ? 'POST' : 'GET'), redirect: 'error', signal: AbortSignal.timeout(40000), headers: { Authorization: 'Bearer ' + signed(appId, pem), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`bank service ${res.status} ${j?.error || ''}`), { bank: j?.error || String(res.status) });
  return j;
}

async function payments(uid: string, from: string, headers: Record<string, string>) {
  const list: any[] = []; let next = '', start = from;
  for (let page = 0; page < 40; page++) {
    const q = new URLSearchParams({ date_from: start, ...(next && { continuation_key: next }) });
    let j; try { j = await eb(`/accounts/${uid}/transactions?${q}`, { headers }); }
    catch (e) { // many banks only give the last 90 days
      const short = new Date(Date.now() - 88 * DAY).toISOString().slice(0, 10);
      if ((e as any).bank !== 'WRONG_TRANSACTIONS_PERIOD' || page || start >= short) throw e; start = short; continue;
    }
    list.push(...(j.transactions || [])); next = j.continuation_key || ''; if (!next) return list;
  }
  throw new Error('too many pages');
}

// The bank sends the person back here. The one-off state says who asked, so no sign-in is needed on the way back.
async function back(url: URL) {
  const go = (how: string) => new Response(null, { status: 303, headers: { Location: `${APP}?bank=${how}`, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } });
  const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
  if (!/^[0-9a-f-]{36}$/.test(state)) return go('failed');
  // used once, and only within half an hour of asking
  const row = must(await db.from('bank_links').update({ state: null }).eq('state', state).gt('made', new Date(Date.now() - DAY / 48).toISOString()).select().maybeSingle()) as any;
  if (!row) return go('failed');
  try {
    if (!code) throw new Error('not approved: ' + (url.searchParams.get('error') || '').slice(0, 60));
    const s = await eb('/sessions', { body: { code } }), accounts = (s.accounts || []).filter((a: any) => a.uid && a.currency === 'GBP').map((a: any) => ({ uid: a.uid, hash: a.identification_hash }));
    if (!accounts.length) { await eb('/sessions/' + s.session_id, { method: 'DELETE' }).catch(() => 0); must(await db.from('bank_links').delete().eq('id', row.id)); return go('empty'); }
    must(await db.from('bank_links').update({ session: s.session_id, accounts, until: s.access?.valid_until || row.until }).eq('id', row.id));
    const old = must(await db.from('bank_links').select('id, session').eq('user_id', row.user_id).eq('bank', row.bank).neq('id', row.id)) as any[];
    for (const o of old) { if (o.session) await eb('/sessions/' + o.session, { method: 'DELETE' }).catch(() => 0); must(await db.from('bank_links').delete().eq('id', o.id)); }
    return go('linked');
  } catch (e) {
    console.error(String((e as any)?.message || e)); await db.from('bank_links').delete().eq('id', row.id); return go('failed');
  }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  try {
    if (req.method === 'GET') return await back(new URL(req.url));
    if (req.method !== 'POST') return reply(405, { message: 'POST only' });
    const { data: { user } } = await db.auth.getUser((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
    if (!user) return reply(401, { message: 'Sign in first' });
    const body = await req.json().catch(() => ({})), ready = !!appId && !!pem;
    const links = must(await db.from('bank_links').select('*').eq('user_id', user.id).not('session', 'is', null).order('made')) as any[];

    if (body.do === 'list') return reply(200, { ready, links: links.map(l => ({ bank: l.bank, name: BANKS[l.bank as keyof typeof BANKS][0], accounts: l.accounts.length, until: l.until })) });
    if (!ready) return reply(409, { code: 'no_key' });

    if (body.do === 'start') {
      if (!Object.hasOwn(BANKS, body.bank)) return reply(400, { message: 'Unknown bank' });
      const bank = pickBank((await eb('/aspsps?country=GB&psu_type=personal')).aspsps, body.bank); if (!bank) return reply(404, { code: 'no_bank' });
      const until = new Date(Date.now() + Math.min((bank.maximum_consent_validity || 90 * 86400) * 1000, 180 * DAY) - 6e5).toISOString(), state = crypto.randomUUID();
      must(await db.from('bank_links').delete().eq('user_id', user.id).is('session', null));
      must(await db.from('bank_links').insert({ user_id: user.id, bank: body.bank, state, until, headers: bank.required_psu_headers || [] }));
      const { url } = await eb('/auth', { body: { access: { valid_until: until, transactions: true, balances: false }, aspsp: { name: bank.name, country: 'GB' }, state, redirect_url: HERE, psu_type: 'personal', psu_id: user.id } });
      return reply(200, { url });
    }
    if (body.do === 'fetch') {
      const from = /^\d{4}-\d\d-\d\d$/.test(body.from) ? body.from : new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10), rows: unknown[] = [], problems: unknown[] = [];
      for (const l of links) for (const a of l.accounts) {
        try { rows.push(...rowsFrom(await payments(a.uid, from, present(l.headers, req.headers)), a.hash)); }
        catch (e) { console.error(l.bank, String((e as any)?.message || e)); problems.push({ bank: l.bank, code: (e as any).bank || 'error' }); }
      }
      return reply(200, { rows, problems });
    }
    if (body.do === 'remove') {
      for (const l of links) if (l.bank === body.bank) { await eb('/sessions/' + l.session, { method: 'DELETE' }).catch(e => console.error(String(e?.message || e))); must(await db.from('bank_links').delete().eq('id', l.id)); }
      return reply(200, { removed: true });
    }
    return reply(400, { message: 'Unknown request' });
  } catch (e) {
    console.error(String((e as any)?.message || e));
    return reply((e as any)?.bank ? 502 : 500, { code: (e as any)?.bank || 'error' });
  }
});
