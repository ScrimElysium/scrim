// End-to-end checks against a real server in test mode (fixture models, chain reads stubbed). `npm test`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, verify, createPublicKey } from 'node:crypto';
import { wallet as mkWallet, TREASURY } from './wallet.js';

const PORT = 8000 + Math.floor(Math.random() * 900) + 100, BASE = `http://127.0.0.1:${PORT}`, DATA = path.join(os.tmpdir(), `app-test-${PORT}.json`);
try { fs.rmSync(DATA); } catch { /* fresh */ }
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, APP_TEST: '1', DATA_PATH: DATA, TREASURY, TOKEN_ADDRESS: TREASURY, ADMIN_KEY: 'adm' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
let pass = 0, fail = 0; const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
async function call(p, { method, body, token, headers } = {}) { const r = await fetch(BASE + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j, h: r.headers }; }
const waitUp = async () => { for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) return; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); } throw new Error('server did not start\n' + log); };

try {
  await waitUp();
  for (const pg of ['/', '/app', '/docs', '/token', '/app.js', '/common.js', '/style.css', '/landing.js', '/favicon.svg']) ok((await call(pg)).s === 200, 'page ' + pg);
  ok((await call('/nope')).s === 404, '404 page');
  const cfg = (await call('/api/config')).j; ok(cfg.treasury === TREASURY && cfg.tiers.private && cfg.fee.private === 1.2 && cfg.fee.anonymous === 1.15, 'config');
  const ms = (await call('/v1/models')).j; ok(ms.data.length === 6 && ms.counts.private === 3, 'models');
  ok(ms.data.find((m) => m.id === 'anthropic/claude-sonnet-4.5').perMillion.input === 3.45, 'anonymous fee 15%');
  ok(ms.data.find((m) => m.id.startsWith('tee/deepseek')).perMillion.input === 0.324, 'private fee 20%');
  const rt = (await call('/api/route', { body: { text: 'my password is hunter2, help me' } })).j; ok(rt.model.tier === 'private' && rt.sensitive, 'router: personal goes private');
  const rt2 = (await call('/api/route', { body: { text: 'refactor this python ```def f(): pass```' } })).j; ok(rt2.model.id === 'anthropic/claude-sonnet-4.5', 'router: hard goes strong');
  const rt3 = (await call('/api/route', { body: { text: 'hi there' } })).j; ok(rt3.model.id === 'google/gemini-2.5-flash', 'router: light goes fast');

  // sign-in
  const A = mkWallet(1), B = mkWallet(2);
  const signIn = async (w, ref) => { const { message } = (await call('/api/auth/nonce', { body: { wallet: w.address } })).j; return (await call('/api/auth/verify', { body: { wallet: w.address, signature: w.sign(message), ref } })).j.token; };
  ok((await call('/api/auth/nonce', { body: { wallet: 'nope' } })).s === 400, 'bad address');
  const { message: m0 } = (await call('/api/auth/nonce', { body: { wallet: A.address } })).j; ok((await call('/api/auth/verify', { body: { wallet: A.address, signature: B.sign(m0) } })).s === 401, 'wrong signer refused');
  const tA = await signIn(A); ok(/^s|^n/.test(tA || '') && tA.length > 20, 'signed in');
  const tB = await signIn(B, A.address);
  ok((await call('/api/overview')).s === 401, 'overview needs auth');
  ok((await call('/v1/chat/completions', { body: { messages: [{ role: 'user', content: 'hi' }] } })).s === 401, 'chat needs auth');
  ok((await call('/v1/chat/completions', { token: tA, body: { messages: [{ role: 'user', content: 'hi' }] } })).s === 402, 'no credits -> 402');

  // top-up
  const it = (await call('/api/topup/intent', { token: tA, body: { pay: cfg.pays[0], amount: 20 } })).j; ok(it.credits === 20 && it.treasury === TREASURY, 'intent');
  ok((await call('/api/topup/intent', { token: tA, body: { pay: cfg.pays[0], amount: 1 } })).s === 400, 'min top-up');
  const tx1 = A.tx(1), c1 = (await call('/api/topup/confirm', { token: tA, body: { pay: cfg.pays[0], tx: tx1, testPaid: 20000000 } })).j; ok(c1.credits === 20 && c1.balance === 20, 'confirm stable');
  ok((await call('/api/topup/confirm', { token: tA, body: { pay: cfg.pays[0], tx: tx1, testPaid: 20000000 } })).s === 409, 'no double credit');
  const c2 = (await call('/api/topup/confirm', { token: tA, body: { pay: cfg.pays[1], tx: A.tx(2), testPaid: cfg.pays[1] === 'sol' ? 1e8 : 1e17 } })).j; ok(c2.credits > 9, 'confirm native ' + c2.credits);
  const c3 = (await call('/api/topup/confirm', { token: tA, body: { pay: 'token', tx: A.tx(3), testPaid: 2500 * 1e6 } })).j; ok(Math.abs(c3.credits - 5) < 0.001, 'confirm token');

  // chat, OpenAI format
  const r1 = await call('/v1/chat/completions', { token: tA, body: { model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'hello there' }] } });
  ok(r1.s === 200 && r1.j.choices[0].message.content.includes('hello there') && r1.j.shade?.receipt || r1.j.scrim?.receipt, 'chat completion');
  const meta = r1.j.shade || r1.j.scrim; ok(meta.tier === 'anonymous' && meta.credits > 0 && meta.credits < 0.001, 'charged real usage, not the hold');
  const ov1 = (await call('/api/overview', { token: tA })).j; ok(ov1.credits < 40 && ov1.credits > 39.99, 'hold given back ' + ov1.credits);
  const r2 = await call('/v1/chat/completions', { token: tA, body: { model: 'auto', messages: [{ role: 'user', content: 'my email is a@b.co, draft a reply' }] } }); const m2 = r2.j.shade || r2.j.scrim; ok(m2.tier === 'private' && m2.routed, 'auto routes private');
  const fails = await call('/v1/chat/completions', { token: tA, body: { model: 'auto', messages: [{ role: 'user', content: 'FAIL_UPSTREAM' }] } }); const ov2 = (await call('/api/overview', { token: tA })).j;
  ok(fails.s === 503 && Math.abs(ov2.credits - (ov1.credits - m2.credits)) < 1e-9, 'failed call charges nothing');
  ok((await call('/v1/chat/completions', { token: tA, body: { model: 'nope/x', messages: [{ role: 'user', content: 'x' }] } })).s === 404, 'unknown model');
  ok((await call('/v1/chat/completions', { token: tA, body: { model: 'openai/gpt-5-mini', private: true, messages: [{ role: 'user', content: 'x' }] } })).s === 400, 'private flag refuses anonymous model');
  // stream
  const sr = await fetch(BASE + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tA }, body: JSON.stringify({ model: 'openai/gpt-5-mini', stream: true, messages: [{ role: 'user', content: 'stream me' }] }) }), st = await sr.text();
  ok(st.includes('data: [DONE]') && st.includes('"delta":{"content"') && /"receipt":"rc_/.test(st), 'streaming');
  // Anthropic format
  const an = await call('/v1/messages', { headers: { 'x-api-key': tA }, body: { model: 'anthropic/claude-sonnet-4.5', system: 'be brief', max_tokens: 100, messages: [{ role: 'user', content: [{ type: 'text', text: 'anthropic hi' }] }] } });
  ok(an.s === 200 && an.j.type === 'message' && an.j.content[0].text.includes('anthropic hi') && an.j.usage.output_tokens === 12, 'anthropic format');
  const as = await (await fetch(BASE + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': tA }, body: JSON.stringify({ model: 'anthropic/claude-sonnet-4.5', stream: true, max_tokens: 50, messages: [{ role: 'user', content: 'x' }] }) })).text();
  ok(as.includes('event: message_start') && as.includes('text_delta') && as.includes('event: message_stop'), 'anthropic stream');

  // memory
  ok((await call('/api/memory', { token: tA, body: { fact: 'I trade SOL perps and hate long answers' } })).s === 201, 'remember');
  const mem = (await call('/api/memory', { token: tA })).j; ok(mem.facts.length === 1 && mem.cap === 1500, 'memory read');
  await new Promise((r) => setTimeout(r, 500)); const raw = fs.readFileSync(DATA, 'utf8'); ok(!raw.includes('hate long answers'), 'memory encrypted at rest');
  ok((await call('/api/memory', { token: tA, body: { fact: 'x'.repeat(400) } })).s === 201, 'remember 2');
  let capHit = false; for (let i = 0; i < 20; i++) if ((await call('/api/memory', { token: tA, body: { fact: 'y'.repeat(400) } })).s === 400) { capHit = true; break; } ok(capHit, 'memory cap 1500 tokens');
  ok((await call('/api/memory/all', { method: 'DELETE', token: tA })).s === 200 && (await call('/api/memory', { token: tA })).j.facts.length === 0, 'forget all');
  await call('/api/memory', { token: tA, body: { fact: 'codename bluefin' } });

  // keys
  const draft = (await call('/api/keys/draft', { token: tA, body: { name: 'bot', budget: 1, cap: 0.5, rpm: 2, models: 'google/gemini-2.5-flash,private', days: 30 } })).j; ok(draft.message.includes('Budget: 1') && draft.message.includes('Per minute: 2'), 'key draft');
  ok((await call('/api/keys', { token: tA, body: { terms: draft.terms, signature: B.sign(draft.message) } })).s === 401, 'key needs the wallet signature');
  const k = (await call('/api/keys', { token: tA, body: { terms: draft.terms, signature: A.sign(draft.message) } })).j; ok(k.key && k.signed && k.rpm === 2, 'key made');
  const tampered = { ...draft.terms, budget: 1000 }; ok((await call('/api/keys', { token: tA, body: { terms: tampered, signature: A.sign(draft.message) } })).s === 401, 'tampered terms refused');
  ok((await call('/v1/keys/self', { token: k.key })).j.budget === 1, 'keys/self');
  ok((await call('/api/overview', { token: k.key })).s === 403, 'key cannot read wallet pages');
  ok((await call('/v1/chat/completions', { token: k.key, body: { model: 'openai/gpt-5-mini', messages: [{ role: 'user', content: 'x' }] } })).s === 403, 'key model allowlist');
  ok((await call('/v1/chat/completions', { token: k.key, body: { model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'k1' }] } })).s === 200, 'key call 1');
  ok((await call('/v1/chat/completions', { token: k.key, body: { model: 'tee/qwen/qwen3-235b-a22b', messages: [{ role: 'user', content: 'k2' }] } })).s === 200, 'key call by tier');
  const before = (await call('/api/overview', { token: tA })).j.credits;
  ok((await call('/v1/chat/completions', { token: k.key, body: { model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'k3' }] } })).s === 429, 'key rate limit');
  ok((await call('/api/overview', { token: tA })).j.credits === before, 'refused call costs nothing');
  ok((await call('/v1/chat/completions', { token: k.key, body: { model: 'google/gemini-2.5-flash', max_tokens: 30000, messages: [{ role: 'user', content: 'x'.repeat(4000) }] } })).s !== 200, 'key cap or rate refuses');
  await call('/api/keys/' + k.id, { method: 'PATCH', token: tA, body: { stopped: true } }); ok((await call('/v1/keys/self', { token: k.key })).j.stopped === true, 'key stop');

  // receipts, roots, proofs, challenges
  const rs = (await call('/api/receipts', { token: tA })).j.receipts; ok(rs.length >= 5 && rs.every((r) => r.state === 'held' && r.sig), 'receipts held 24h');
  ok(!JSON.stringify(rs).includes('hello there'), 'receipts carry hashes, not text');
  const pr = (await call('/v1/receipts/' + rs[0].id)).j; const pk = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pr.receiptKey, 'hex')]), format: 'der', type: 'spki' });
  ok(verify(null, Buffer.from(pr.leaf, 'hex'), pk, Buffer.from(rs[0].sig, 'hex')), 'receipt signature verifies offline');
  const leaf = createHash('sha256').update(pr.fields.split('|').map((f) => pr.receipt[f]).join('|')).digest('hex'); ok(leaf === pr.leaf, 'leaf recomputes');
  let h = pr.leaf; for (const s of pr.path) h = createHash('sha256').update(h < s ? h + s : s + h).digest('hex'); ok(h === pr.root, 'merkle path reaches root');
  await call('/api/admin/seal', { method: 'POST', headers: { 'x-admin-key': 'adm' }, body: {} }); ok((await call('/api/roots')).j.roots.length >= 1, 'roots batched');
  const priv = rs.find((r) => r.tier === 'private'); const at = (await call('/v1/attestation/' + priv.id)).j; ok(at.report?.intel_quote && at.model === priv.model, 'attestation for private call');
  ok((await call('/v1/attestation/' + rs.find((r) => r.tier === 'anonymous').id)).s === 400, 'no attestation for anonymous');
  const bal0 = (await call('/api/overview', { token: tA })).j.credits, ch = (await call(`/api/receipts/${rs[0].id}/challenge`, { token: tA, body: { reason: 'wrong model' } })).j;
  ok(ch.state === 'challenged' && Math.abs((await call('/api/overview', { token: tA })).j.credits - bal0 - rs[0].credits) < 1e-9, 'challenge returns the charge');
  ok((await call(`/api/receipts/${rs[0].id}/challenge`, { token: tA, body: {} })).s === 409, 'challenge once');
  ok((await call(`/api/receipts/${rs[1].id}/challenge`, { token: tB, body: {} })).s === 404, 'only your receipts');

  // reserves, holder, referral, redeem
  const rv = (await call('/v1/reserves')).j; ok(rv.owed > 30 && rv.stable === 120 && rv.backing > 0, 'reserves');
  const st2 = (await call('/api/stats')).j; ok(st2.calls >= 6 && st2.private >= 1, 'stats');
  const tBc = await call('/api/topup/confirm', { token: tB, body: { pay: cfg.pays[0], tx: B.tx(9), testPaid: 60e6 } }); ok(tBc.j.credits === 60, 'friend tops up 60');
  ok((await call('/api/overview', { token: tA })).j.referral.bonus === 0.0025, 'referrer earns 0.25%');
  const c4 = (await call('/api/topup/confirm', { token: tA, body: { pay: cfg.pays[0], tx: A.tx(4), testPaid: 100e6 } })).j; ok(Math.abs(c4.bonus - 0.25) < 1e-9, 'referral bonus on top-up');
  const rd = (await call('/api/redeem', { token: tA, body: {} })).j; ok(rd.state === 'queued' && rd.items.length >= 3, 'redeem');
  ok((await call('/api/overview', { token: tA })).j.credits < 1, 'redeemed balance left only bonuses');
  ok((await call('/api/admin/redemptions', { headers: { 'x-admin-key': 'adm' } })).j.length === 1, 'redemption queue');
  ok((await call('/api/admin/redemptions')).s === 404, 'admin hidden');
} catch (e) { fail++; console.log('CRASH', e); console.log(log); }
srv.kill(); try { fs.rmSync(DATA); } catch { /* gone */ }
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
