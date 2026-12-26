// The parts of the bank link that need no network, so they are easy to test.
import { createHash, createSign } from 'node:crypto';
import { Buffer } from 'node:buffer';

const b64 = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

/** Enable Banking takes a short-lived token signed with the app's own private key. */
export function signed(appId, pem, now = Date.now()) {
  const iat = Math.floor(now / 1000), body = `${b64({ typ: 'JWT', alg: 'RS256', kid: appId })}.${b64({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 600 })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(pem).toString('base64url')}`;
}
/** A key pasted into a one-line box can lose its line breaks. This puts them back. */
export function tidyKey(raw) {
  const m = String(raw || '').replace(/\\n/g, '\n').match(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----([\s\S]+?)-----END \1-----/);
  return m ? `-----BEGIN ${m[1]}-----\n${m[2].replace(/\s+/g, '').match(/.{1,64}/g).join('\n')}\n-----END ${m[1]}-----\n` : '';
}

export const BANKS = { hsbc: ['HSBC', /^hsbc/i], barclays: ['Barclays', /^barclays/i] };
/** The bank's entry in Enable Banking's own list, personal accounts only. */
export const pickBank = (list, bank) => (list || []).find(x => x.country === 'GB' && BANKS[bank][1].test(x.name) && (!x.psu_types?.length || x.psu_types.includes('personal')));

/** Some banks give fresher data when told the person is there, but only if every header they ask for is sent. */
export function present(need, req) {
  const get = n => (req.get(n) || '').trim(), have = { 'psu-ip-address': get('x-forwarded-for').split(',')[0].trim(), 'psu-user-agent': get('user-agent'), 'psu-referer': get('referer'), 'psu-accept': get('accept'), 'psu-accept-language': get('accept-language'), 'psu-accept-encoding': get('accept-encoding') };
  const names = need?.length ? need.map(n => n.toLowerCase()) : ['psu-ip-address', 'psu-user-agent'];
  return names.every(n => have[n]) ? Object.fromEntries(names.map(n => [n, have[n]])) : {};
}

/** Turns the bank's payments into rows the app understands: k key, d date, a cost (minus = money in), w who. */
export function rowsFrom(list, account) {
  const id = createHash('sha256').update(account).digest('hex').slice(0, 8), seen = {}, out = [];
  for (const t of list) {
    const n = Number(t.transaction_amount?.amount), d = String(t.transaction_date || t.booking_date || t.value_date || '').slice(0, 10);
    if (t.status !== 'BOOK' || t.transaction_amount?.currency !== 'GBP' || !Number.isFinite(n) || !/^\d{4}-\d\d-\d\d$/.test(d)) continue;
    const spent = t.credit_debit_indicator === 'DBIT', a = Math.round((spent ? Math.abs(n) : -Math.abs(n)) * 100) / 100;
    const who = String((spent ? t.creditor : t.debtor)?.name || '').trim(), text = [t.remittance_information].flat().filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const w = [...new Set([who, text].filter(Boolean))].join(' · ').slice(0, 160), base = `bk:${id}:` + (t.entry_reference || `${d}|${a}|${w}`);
    seen[base] = (seen[base] || 0) + 1; if (t.entry_reference && seen[base] > 1) continue; // the same payment on two pages
    out.push({ k: base + (seen[base] > 1 ? '#' + seen[base] : ''), d, a, w });
  }
  return out;
}
