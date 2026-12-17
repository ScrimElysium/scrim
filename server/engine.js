// The ledger: credits, the spend escrow, wallet-signed API keys, signed receipts batched into a Merkle root every minute,
// a 24-hour challenge window, private memory, the reserve, the holder allowance and referrals.
// Money is integer micro-dollars: 1,000,000 = 1 credit = $1 of inference.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, createCipheriv, createDecipheriv, generateKeyPairSync, createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';
import * as chain from './chain.js';
import * as models from './models.js';
import { BRAND } from './brand.js';

export const M = 1e6, TEST = process.env.APP_TEST === '1';
export const TREASURY = chain.isAddress(process.env.TREASURY) ? chain.norm(process.env.TREASURY) : '';
export const TOKEN = chain.isAddress(process.env.TOKEN_ADDRESS) ? chain.norm(process.env.TOKEN_ADDRESS) : '';
const DATA = process.env.DATA_PATH || path.resolve(BRAND.slug + '.data.json');
const MIN_BUY = 5, MAX_BUY = 5000, DAY = 86400e3, MIN = 60e3, WINDOW = 24 * 3600e3, MEM_CAP = 1500;
const PRO_HOLD = Number(process.env.PRO_HOLD || 1_000_000), PRO_MONTHLY = Number(process.env.PRO_MONTHLY || 5);
let key = null; try { if (process.env.TREASURY_SECRET) key = chain.signer(process.env.TREASURY_SECRET); } catch (e) { console.error('TREASURY_SECRET ignored:', e.message); }
export const treasury = () => TREASURY || (key ? chain.norm(key.address) : '');
export const canSeal = () => !!key;
const sha = (s) => createHash('sha256').update(s).digest('hex'), now = () => Date.now(), day = (t = now()) => new Date(t).toISOString().slice(0, 10), month = (t = now()) => new Date(t).toISOString().slice(0, 7);
const E = (status, message) => Object.assign(new Error(message), { status });
const id = (p) => p + randomBytes(9).toString('base64url');

let db = { accounts: {}, paid: {}, receipts: [], roots: {}, redemptions: [], sessions: {}, links: {}, secret: '', totals: { calls: 0, tokens: 0, spent: 0, deposited: 0, private: 0, anonymous: 0 } };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DATA, 'utf8')) }; } catch { /* first run */ }
// The receipt key signs every receipt. Its public half is published, so anyone can check a receipt offline.
if (!db.secret) db.secret = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const rkey = createPrivateKey({ key: Buffer.from(process.env.RECEIPT_SECRET || db.secret, 'base64'), format: 'der', type: 'pkcs8' });
export const receiptKey = createPublicKey(rkey).export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
const memKey = createHash('sha256').update('memory|' + (process.env.MEMORY_SECRET || db.secret)).digest();
let timer = null; const save = () => { if (timer) return; timer = setTimeout(() => { timer = null; try { fs.writeFileSync(DATA + '.tmp', JSON.stringify(db)); fs.renameSync(DATA + '.tmp', DATA); } catch (e) { console.error('save failed:', e.message); } }, 300); };
export const flush = () => { clearTimeout(timer); timer = null; fs.writeFileSync(DATA, JSON.stringify(db)); };
save();

const acct = (w) => (db.accounts[w] ||= { lots: [], keys: [], lines: [], mem: [], ref: null, refs: [], refBonus: 0, deposited: 0, pro: { month: '', used: 0 }, challenges: { day: '', n: 0 }, tg: null, since: now() });
const line = (a, l) => { a.lines.unshift({ ts: now(), ...l }); if (a.lines.length > 500) a.lines.length = 500; };
export const balance = (w) => (db.accounts[w]?.lots || []).reduce((s, l) => s + l.left, 0);

// ---------- sign-in: one signed message, no password, no email ----------
const nonces = new Map();
export function nonce(w) {
  if (!chain.isAddress(w)) throw E(400, `That is not a ${chain.NAME} address`); w = chain.norm(w);
  const n = randomBytes(12).toString('hex'), message = `${BRAND.name} sign-in\nWallet: ${w}\nNonce: ${n}\nSigning costs nothing and moves no funds.`;
  nonces.set(w, { message, exp: now() + 300e3 }); return { message };
}
export function signIn(w, signature, ref) {
  w = chain.norm(w); const n = nonces.get(w); if (!n || n.exp < now()) throw E(400, 'Ask for a new sign-in message');
  if (!chain.verifySignIn(w, n.message, signature)) throw E(401, 'That signature does not match the wallet');
  nonces.delete(w); const fresh = !db.accounts[w], a = acct(w);
  if (fresh && ref && db.accounts[chain.norm(ref)] && chain.norm(ref) !== w) { a.ref = chain.norm(ref); db.accounts[a.ref].refs.push(w); }
  const token = BRAND.session + randomBytes(24).toString('hex'); db.sessions[sha(token)] = { wallet: w, exp: now() + 7 * DAY }; save(); return { token, wallet: w };
}
// -> { wallet, key|null }. A session acts as the wallet; an API key acts for it inside its limits.
export function auth(bearer) {
  if (!bearer) throw E(401, 'Sign in, or send an API key');
  if (bearer.startsWith(BRAND.session)) { const s = db.sessions[sha(bearer)]; if (!s || s.exp < now()) throw E(401, 'Sign in again'); return { wallet: s.wallet, key: null }; }
  if (bearer.startsWith(BRAND.key)) { const h = sha(bearer); for (const [w, a] of Object.entries(db.accounts)) { const k = a.keys.find((x) => x.hash === h); if (k) return { wallet: w, key: k }; } }
  throw E(401, 'Unknown key');
}

// ---------- deposits ----------
const px = { samples: [], dec: null };
async function tokenQuote() {          // the lower of spot and the 30-minute average
  if (!TOKEN) throw E(400, `${BRAND.ticker} is not live yet`);
  const spot = TEST ? 0.002 : await chain.tokenUsd(TOKEN); px.samples.push([now(), spot]); px.samples = px.samples.filter(([t]) => now() - t < 1800e3);
  if (px.dec === null) px.dec = TEST ? 6 : await chain.tokenDecimals(TOKEN);
  return { usd: Math.min(spot, px.samples.reduce((s, [, p]) => s + p, 0) / px.samples.length), decimals: px.dec };
}
if (TOKEN && !TEST) setInterval(() => tokenQuote().catch(() => {}), 60e3).unref();
const nativeUsd = async () => (TEST ? 150 : chain.nativeUsd());
const label = (pay) => (pay === 'token' ? BRAND.ticker : pay === chain.PAYS[0] ? chain.STABLE_SYMBOL : chain.NATIVE_SYMBOL);

export async function intent(w, pay, amount) {
  if (!treasury()) throw E(503, 'Top-ups open the moment the reserve is set');
  amount = Number(amount); if (!(amount >= MIN_BUY && amount <= MAX_BUY)) throw E(400, `Top up from ${MIN_BUY} to ${MAX_BUY} credits`);
  const asset = chain.assetOf(pay, TOKEN); if (asset === undefined || (pay === 'token' && !asset)) throw E(400, `Pay with ${chain.PAYS.join(', ')}`);
  let atomic, decimals, price;
  if (!asset) { price = await nativeUsd(); decimals = chain.NATIVE_DECIMALS; atomic = BigInt(Math.ceil(amount / price * 10 ** decimals)); }
  else if (pay === 'token') { const q = await tokenQuote(); price = q.usd; decimals = q.decimals; atomic = BigInt(Math.ceil(amount / price * 10 ** decimals)); }
  else { price = 1; decimals = 6; atomic = BigInt(Math.round(amount * 1e6)); }
  return { pay, treasury: treasury(), credits: amount, bonus: +(amount * acct(w).refBonus).toFixed(6), price, ...(await chain.intent(w, treasury(), pay, asset, atomic, decimals, TEST)) };
}
function addLot(w, src, micro, paid, tx, from, note) {
  const a = acct(w), lot = { id: id('lot_'), src, credits: micro, left: micro, paid: String(paid), tx, from: from || null, ts: now() };
  a.lots.push(lot); if (tx) db.paid[tx] = w; db.totals.deposited += micro; line(a, { kind: 'topup', micro, note, tx }); return lot;
}
// The wallet says "this transaction paid you". The chain decides what it is worth.
export async function confirm(w, pay, tx, testPaid) {
  if (!treasury()) throw E(503, 'Top-ups open the moment the reserve is set');
  if (!chain.isTx(tx)) throw E(400, 'Send the transaction id'); if (db.paid[tx]) throw E(409, 'That payment is already credited');
  const asset = chain.assetOf(pay, TOKEN); if (asset === undefined || (pay === 'token' && !asset)) throw E(400, `Pay with ${chain.PAYS.join(', ')}`);
  const p = TEST ? { signed: true, atomic: BigInt(testPaid || 0), from: w } : await chain.readPayment(tx, w, treasury(), asset);
  if (!p) throw E(404, `${chain.NAME} has not confirmed it yet`); if (p.failed) throw E(400, 'That transaction failed'); if (!p.signed) throw E(403, 'That transaction was not sent by this wallet'); if (!(p.atomic > 0n)) throw E(400, 'It sent nothing to the reserve');
  let usd; if (pay === 'token') { const q = await tokenQuote(); usd = Number(p.atomic) / 10 ** q.decimals * q.usd; } else if (!asset) usd = Number(p.atomic) / 10 ** chain.NATIVE_DECIMALS * await nativeUsd(); else usd = Number(p.atomic) / 1e6;
  const micro = Math.floor(usd * M); if (micro < 1) throw E(400, 'Too small to credit');
  const a = acct(w); addLot(w, pay, micro, p.atomic, tx, p.from, label(pay));
  // referral: the first time a referred wallet passes 50 credits, its referrer's top-ups earn 0.25% more, up to 5%
  const before = a.deposited; a.deposited += micro;
  if (a.ref && before < 50 * M && a.deposited >= 50 * M) { const r = acct(a.ref); r.refBonus = Math.min(0.05, +(r.refBonus + 0.0025).toFixed(4)); line(r, { kind: 'referral', micro: 0, note: 'a friend topped up 50+' }); }
  let bonus = 0; if (a.refBonus > 0) { bonus = Math.floor(micro * a.refBonus); if (bonus) addLot(w, 'bonus', bonus, 0, null, null, `referral bonus ${(a.refBonus * 100).toFixed(2)}%`); }
  save(); return { credits: micro / M, bonus: bonus / M, balance: balance(w) / M };
}

// Spend from the escrow: the holder allowance first, then token lots, then the oldest.
function take(w, micro) {
  const a = acct(w), took = []; let need = micro;
  if (a.pro.month !== month()) a.pro = { month: month(), used: 0 };
  if (a.pro.ok) { const t = Math.min(need, PRO_MONTHLY * M - a.pro.used); if (t > 0) { a.pro.used += t; took.push(['pro', t]); need -= t; } }
  for (const lot of [...a.lots].sort((x, y) => (y.src === 'token') - (x.src === 'token') || x.ts - y.ts)) { if (!need) break; const t = Math.min(lot.left, need); if (!t) continue; lot.left -= t; need -= t; took.push([lot.id, t]); }
  if (need > 0) { giveBack(w, took); throw E(402, 'Not enough credits. Top up to keep going'); }
  return took;
}
function giveBack(w, took, upTo = Infinity) {
  const a = acct(w); let sum = 0;
  for (const [lotId, t0] of [...took].reverse()) { const t = Math.min(t0, upTo - sum); if (t <= 0) break; if (lotId === 'pro') a.pro.used = Math.max(0, a.pro.used - t); else { const lot = a.lots.find((l) => l.id === lotId); if (lot) lot.left += t; } sum += t; }
  return sum;
}
export const spendable = (w) => { const a = acct(w); const pro = a.pro.ok && a.pro.month === month() ? PRO_MONTHLY * M - a.pro.used : a.pro.ok ? PRO_MONTHLY * M : 0; return balance(w) + Math.max(0, pro); };

// ---------- holders: hold the token, get a monthly allowance. Nothing is locked or sent. ----------
const holdCache = new Map();
export async function holder(w) {
  if (!TOKEN) return false; const c = holdCache.get(w); if (c && now() - c.at < 300e3) return c.ok; let ok = false;
  try { if (TEST) ok = /^Ho1der|f00d$/.test(w); else { const q = await tokenQuote(); ok = (await chain.balanceOf(w, TOKEN)) >= BigInt(PRO_HOLD) * 10n ** BigInt(q.decimals); } } catch { ok = c?.ok || false; }
  holdCache.set(w, { at: now(), ok }); acct(w).pro.ok = ok; return ok;
}

// ---------- API keys: signed by the wallet, with a budget, a daily cap, a rate, a model list and an expiry ----------
export const keyTerms = (w, t) => `${BRAND.name} API key\nWallet: ${w}\nName: ${t.name}\nBudget: ${t.budget || 'none'}\nDaily cap: ${t.cap || 'none'}\nPer minute: ${t.rpm}\nModels: ${t.models.length ? t.models.join(',') : 'all'}\nExpires: ${t.expires ? new Date(t.expires).toISOString() : 'never'}\nNonce: ${t.nonce}`;
function terms(body) {
  const num = (v, lo, hi, what) => { if (v === null || v === undefined || v === '' || v === 0) return 0; v = Number(v); if (!(v >= lo && v <= hi)) throw E(400, `${what} is from ${lo} to ${hi}`); return v; };
  const models0 = (Array.isArray(body.models) ? body.models : String(body.models || '').split(',')).map((s) => String(s).trim()).filter(Boolean).slice(0, 40);
  const days = num(body.days, 1, 3650, 'Expiry in days');
  return { name: String(body.name || 'key').slice(0, 40), budget: num(body.budget, 0.01, 100000, 'A budget'), cap: num(body.cap, 0.01, 10000, 'A daily cap'), rpm: num(body.rpm, 1, 600, 'Calls per minute') || 60, models: models0, expires: body.expires || (days ? now() + days * DAY : 0), nonce: String(body.nonce || '') };
}
const kpub = (k) => ({ id: k.id, name: k.name, budget: k.budget || null, cap: k.cap || null, rpm: k.rpm, models: k.models, expires: k.expires || null, stopped: !!k.stopped, spent: (k.spent || 0) / M, spentToday: k.day === day() ? (k.today || 0) / M : 0, created: k.ts, tail: k.tail, signed: !!k.sig });
export function keyDraft(w, body) { const t = terms({ ...body, nonce: randomBytes(8).toString('hex') }); return { terms: t, message: keyTerms(w, t) }; }
export function makeKey(w, body, signature) {
  const a = acct(w); if (a.keys.length >= 20) throw E(400, 'A wallet keeps up to 20 keys');
  const t = terms(body); if (!t.nonce) throw E(400, 'Ask for the key terms first');
  if (!chain.verifySignIn(w, keyTerms(w, t), signature)) throw E(401, 'Sign the key terms with this wallet');
  const raw = BRAND.key + randomBytes(24).toString('hex'), k = { id: id('key_'), ...t, hash: sha(raw), tail: raw.slice(-4), sig: String(signature), ts: now(), day: day(), today: 0, spent: 0, minute: [] };
  a.keys.push(k); save(); return { ...kpub(k), key: raw };
}
export const keysOf = (w) => acct(w).keys.map(kpub);
export function patchKey(w, kid, body) { const k = acct(w).keys.find((x) => x.id === kid); if (!k) throw E(404, 'No such key'); if ('stopped' in body) k.stopped = !!body.stopped; save(); return kpub(k); }
export function dropKey(w, kid) { const a = acct(w), n = a.keys.length; a.keys = a.keys.filter((k) => k.id !== kid); if (a.keys.length === n) throw E(404, 'No such key'); save(); }
export const keySelf = (k) => kpub(k);
// A call past any limit is refused before it costs anything.
function keyGate(k, m, hold) {
  if (!k) return;
  if (k.stopped) throw E(403, 'This key is stopped');
  if (k.expires && now() > k.expires) throw E(401, 'This key has expired');
  if (k.models.length && !k.models.some((x) => x === m.id || x === m.tier || (x.endsWith('/*') && m.id.startsWith(x.slice(0, -1))))) throw E(403, 'This key may not use that model');
  k.minute = (k.minute || []).filter((t) => now() - t < MIN); if (k.minute.length >= k.rpm) throw E(429, 'This key reached its calls per minute');
  if (k.day !== day()) { k.day = day(); k.today = 0; }
  if (k.cap && k.today + hold > k.cap * M) throw E(402, 'This key reached its daily cap');
  if (k.budget && (k.spent || 0) + hold > k.budget * M) throw E(402, 'This key reached its budget');
}

// ---------- private memory: a few facts, encrypted at rest, read only by private models ----------
const enc = (text) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', memKey, iv), body = Buffer.concat([c.update(text, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64'); };
const dec = (b64) => { const b = Buffer.from(b64, 'base64'), d = createDecipheriv('aes-256-gcm', memKey, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
const toks = (s) => Math.ceil(String(s).length / 4);
export const memoryOf = (w) => { const facts = acct(w).mem.map((m) => ({ id: m.id, fact: dec(m.box), ts: m.ts })); return { facts, tokens: facts.reduce((s, f) => s + toks(f.fact), 0), cap: MEM_CAP }; };
export function remember(w, fact) {
  fact = String(fact || '').replace(/\s+/g, ' ').trim().slice(0, 400); if (!fact) throw E(400, 'Write the fact to keep');
  const cur = memoryOf(w); if (cur.tokens + toks(fact) > MEM_CAP) throw E(400, `Memory holds ${MEM_CAP} tokens. Forget something first`);
  const m = { id: id('mem_'), box: enc(fact), ts: now() }; acct(w).mem.push(m); save(); return { id: m.id, fact };
}
export function forget(w, mid) { const a = acct(w), n = a.mem.length; a.mem = mid === 'all' ? [] : a.mem.filter((m) => m.id !== mid); if (a.mem.length === n && mid !== 'all') throw E(404, 'No such fact'); save(); }

// ---------- receipts ----------
const receiptFields = ['id', 'wallet', 'model', 'tier', 'prompt', 'response', 'tin', 'tout', 'micro', 'ts'];
const leafOf = (r) => sha(receiptFields.map((f) => r[f]).join('|'));
const pair = (a, b) => sha(a < b ? a + b : b + a);
function tree(leaves) { const levels = [leaves]; while (levels.at(-1).length > 1) { const l = levels.at(-1), n = []; for (let i = 0; i < l.length; i += 2) n.push(i + 1 < l.length ? pair(l[i], l[i + 1]) : l[i]); levels.push(n); } return levels; }
const minOf = (ts) => Math.floor(ts / MIN), inMin = (m) => db.receipts.filter((r) => minOf(r.ts) === m).sort((a, b) => (a.id < b.id ? -1 : 1));
const state = (r) => (r.challenged ? 'challenged' : now() - r.ts >= WINDOW ? 'settled' : 'held');
const rpub = (r) => ({ ...r, credits: r.micro / M, state: state(r), settles: r.ts + WINDOW, root: db.roots[minOf(r.ts)]?.root || null, tx: db.roots[minOf(r.ts)]?.tx || null, explorer: db.roots[minOf(r.ts)]?.tx ? chain.explorerTx(db.roots[minOf(r.ts)].tx) : null });
// Batch every closed minute into one Merkle root and write the root onchain. Only hashes leave this server.
export async function sealMinutes(upTo = minOf(now())) {
  const mins = [...new Set(db.receipts.map((r) => minOf(r.ts)))].filter((m) => m < upTo && !db.roots[m]);
  for (const m of mins) { const rs = inMin(m); db.roots[m] = { root: tree(rs.map(leafOf)).at(-1)[0], count: rs.length, tx: null, ts: now() }; }
  if (key && !TEST) for (const [m, s] of Object.entries(db.roots)) if (!s.tx && !s.failed) { try { s.tx = await chain.seal(key, `${BRAND.slug}:receipts:v1:${m}:${s.root}`); } catch (e) { s.error = e.message; s.tries = (s.tries || 0) + 1; if (s.tries > 5) s.failed = true; break; } }
  if (mins.length) save(); return mins.length;
}
export function proof(rid, w) {
  const r = db.receipts.find((x) => x.id === rid); if (!r || (w && r.wallet !== w)) throw E(404, 'No such receipt');
  const m = minOf(r.ts), rs = inMin(m), levels = tree(rs.map(leafOf)); let i = rs.findIndex((x) => x.id === r.id); const up = [];
  for (let l = 0; l < levels.length - 1; l++) { const sib = i ^ 1; if (sib < levels[l].length) up.push(levels[l][sib]); i >>= 1; }
  return { receipt: rpub(r), leaf: leafOf(r), fields: receiptFields.join('|'), path: up, root: levels.at(-1)[0], minute: m, sealed: !!db.roots[m]?.tx, receiptKey };
}
export const receiptsOf = (w) => db.receipts.filter((r) => r.wallet === w).slice(-300).reverse().map(rpub);
export function challenge(w, rid, reason) {
  const r = db.receipts.find((x) => x.id === rid); if (!r || r.wallet !== w) throw E(404, 'No such receipt');
  if (r.challenged) throw E(409, 'Already challenged'); if (now() - r.ts >= WINDOW) throw E(409, 'The 24-hour window has closed. This charge is settled');
  const a = acct(w); if (a.challenges.day !== day()) a.challenges = { day: day(), n: 0 }; if (a.challenges.n >= 5) throw E(429, 'Five challenges a day');
  a.challenges.n++; r.challenged = { reason: String(reason || '').slice(0, 300), ts: now() };
  if (r.micro) addLot(w, 'credit', r.micro, 0, null, null, 'challenge returned'); db.totals.spent -= r.micro; save(); return rpub(r);
}

// ---------- a call ----------
const textOf = (messages) => messages.map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => p.text || '').join(' ') : '')).join('\n');
// Everything before the upstream call: pick the model, check limits, hold the most it can cost.
export async function prepare(who, body) {
  const w = who.wallet, a = acct(w); if (!Array.isArray(body?.messages) || !body.messages.length) throw E(400, 'Send messages');
  let messages = body.messages.slice(-200).map((m) => ({ role: ['system', 'user', 'assistant', 'tool'].includes(m.role) ? m.role : 'user', content: m.content ?? '', ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}), ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}) }));
  const prompt = textOf(messages), want = String(body.model || 'auto');
  let m, why = null;
  if (want === 'auto' || want === 'auto:private') { const r = models.route(prompt, { forcePrivate: want === 'auto:private' || body.private === true }); m = r.model; why = r.why; }
  else m = models.model(want);
  if (!m) throw E(404, 'Unknown model. GET /v1/models lists them');
  if (body.private === true && m.tier !== 'private') throw E(400, 'That model is anonymous, not private. Pick a tee/ model or auto:private');
  if (!models.connected()[m.tier]) throw E(503, `The ${m.tier} tier is not connected yet`);
  const facts = m.tier === 'private' && body.memory !== false ? memoryOf(w).facts : [];
  if (facts.length) messages = [{ role: 'system', content: 'Facts the user asked you to remember:\n- ' + facts.map((f) => f.fact).join('\n- ') }, ...messages];
  const tin = Math.ceil(textOf(messages).length / 3.2) + 16 * messages.length, maxOut = Math.min(Math.max(16, Number(body.max_tokens) || 2048), 32768);
  const hold = models.cost(m, tin, maxOut);
  keyGate(who.key, m, hold); await holder(w);
  const took = take(w, hold); if (who.key) who.key.minute.push(now());
  return { w, key: who.key, m, why, hold, took, prompt, body: { ...body, messages, max_tokens: maxOut }, t0: now() };
}
export function release(ctx) { giveBack(ctx.w, ctx.took); save(); }
// After the call: charge what it really cost, give back the rest, sign the receipt.
export function finish(ctx, out) {
  const tin = out.usage.prompt_tokens || Math.ceil(ctx.prompt.length / 4), tout = out.usage.completion_tokens || Math.ceil(String(out.text).length / 4);
  const micro = Math.min(ctx.hold, models.cost(ctx.m, tin, tout)); giveBack(ctx.w, ctx.took, ctx.hold - micro);
  const a = acct(ctx.w), k = ctx.key; if (k) { k.today += micro; k.spent = (k.spent || 0) + micro; }
  const r = { id: id('rc_'), wallet: ctx.w, model: ctx.m.id, tier: ctx.m.tier, prompt: sha(ctx.prompt), response: sha(String(out.text)), tin, tout, micro, ts: now(), key: k?.id || null, upstream: out.id || null, ms: now() - ctx.t0 };
  r.sig = edSign(null, Buffer.from(leafOf(r), 'hex'), rkey).toString('hex');
  db.receipts.push(r); if (db.receipts.length > 200000) db.receipts.splice(0, 20000);
  db.totals.calls++; db.totals.tokens += tin + tout; db.totals.spent += micro; db.totals[ctx.m.tier]++;
  const l = a.lines[0]; if (l && l.kind === 'calls' && day(l.ts) === day()) { l.micro -= micro; l.n++; } else line(a, { kind: 'calls', micro: -micro, n: 1, note: 'inference' });
  save(); return { receipt: r.id, credits: micro / M, model: ctx.m.id, tier: ctx.m.tier, routed: ctx.why || undefined, sig: r.sig };
}
export function attachEnclave(rid, enclave) { const r = db.receipts.find((x) => x.id === rid); if (r && enclave) { r.enclave = { signature: enclave.signature || null, signer: enclave.signing_address || null }; save(); } }
export const getReceipt = (rid, w) => { const r = db.receipts.find((x) => x.id === rid); if (!r || (w && r.wallet !== w)) throw E(404, 'No such receipt'); return rpub(r); };

// ---------- redeem: unused credits back to the wallet at the price paid, in the asset paid ----------
export async function redeem(w) {
  const a = acct(w), items = []; let micro = 0;
  for (const lot of a.lots) { if (!lot.left || ['bonus', 'credit'].includes(lot.src)) continue; items.push({ src: lot.src, atomic: (BigInt(lot.paid) * BigInt(lot.left) / BigInt(lot.credits)).toString(), to: lot.from }); micro += lot.left; }
  if (micro < M) throw E(400, 'Redeeming starts at 1 credit');
  for (const lot of a.lots) if (!['bonus', 'credit'].includes(lot.src) && lot.left) { const keep = lot.credits - lot.left; lot.paid = (BigInt(lot.paid) * BigInt(keep) / BigInt(lot.credits)).toString(); lot.credits = keep; lot.left = 0; }
  a.lots = a.lots.filter((l) => l.credits > 0 || l.left > 0);
  const r = { id: id('rd_'), wallet: w, items, micro, ts: now(), state: 'queued', txs: [] }; db.redemptions.push(r); line(a, { kind: 'redeem', micro: -micro, ref: r.id }); save();
  if (key && !TEST) await payRedemption(r).catch((e) => { r.error = e.message; save(); });
  return { id: r.id, credits: micro / M, state: r.state, items };
}
async function payRedemption(r) {
  for (const it of r.items) { if (it.done || !(BigInt(it.atomic) > 0n)) continue; it.done = await chain.payOut(key, r.wallet, chain.assetOf(it.src, TOKEN), it.atomic, it.to); r.txs.push(it.done); }
  r.state = 'sent'; save();
}
export const redemptionQueue = () => db.redemptions.filter((r) => r.state === 'queued');
export function settleRedemption(rid, tx) { const r = db.redemptions.find((x) => x.id === rid); if (!r) throw E(404, 'No such redemption'); r.state = 'sent'; if (tx) r.txs.push(tx); save(); return r; }

// ---------- the reserve, read from the chain ----------
let resv = { at: 0, v: null };
export async function reserves() {
  if (resv.v && now() - resv.at < 60e3) return resv.v;
  const owed = Object.values(db.accounts).reduce((s, a) => s + a.lots.reduce((x, l) => x + l.left, 0), 0) / M;
  const byPay = {}; for (const a of Object.values(db.accounts)) for (const l of a.lots) if (l.left) byPay[l.src] = (byPay[l.src] || 0) + l.left / M;
  let stable = null, native = null, token = null, nativePx = null;
  if (treasury() && !TEST) { try { stable = Number(await chain.balanceOf(treasury(), chain.STABLE)) / 1e6; } catch { /* rpc */ } try { native = Number(await chain.nativeBalance(treasury())) / 10 ** chain.NATIVE_DECIMALS; nativePx = await nativeUsd(); } catch { /* rpc */ } if (TOKEN) try { token = Number(await chain.balanceOf(treasury(), TOKEN)) / 10 ** (await tokenQuote()).decimals; } catch { /* rpc */ } }
  if (TEST) { stable = 120; native = 1; nativePx = 150; }
  const v = { treasury: treasury() || null, explorer: treasury() ? chain.explorerAddr(treasury()) : null, owed: +owed.toFixed(6), owedBy: byPay, stable, stableSymbol: chain.STABLE_SYMBOL, native, nativeSymbol: chain.NATIVE_SYMBOL, nativeUsd: nativePx, token, tokenSymbol: BRAND.ticker, backing: stable === null ? null : +((stable + (native || 0) * (nativePx || 0)) / Math.max(owed, 1e-9)).toFixed(4), at: now() };
  resv = { at: now(), v }; return v;
}

// ---------- telegram links ----------
export function linkCode(w) { const code = randomBytes(4).toString('hex').toUpperCase(); db.links[code] = { wallet: w, exp: now() + 600e3 }; save(); return { code }; }
export function claimLink(code, chatId) { const l = db.links[String(code || '').toUpperCase()]; if (!l || l.exp < now()) throw E(400, 'That code expired. Make a new one in the app'); delete db.links[String(code).toUpperCase()]; acct(l.wallet).tg = String(chatId); save(); return l.wallet; }
export const walletOfChat = (chatId) => Object.entries(db.accounts).find(([, a]) => a.tg === String(chatId))?.[0] || null;
export function unlinkChat(chatId) { const w = walletOfChat(chatId); if (w) { acct(w).tg = null; save(); } return w; }

// ---------- reads ----------
export async function overview(w) {
  const a = acct(w), days = {}; for (let d = 13; d >= 0; d--) days[day(now() - d * DAY)] = 0;
  for (const r of db.receipts) if (r.wallet === w && !r.challenged && day(r.ts) in days) days[day(r.ts)] += r.micro / M;
  const isPro = await holder(w), held = db.receipts.filter((r) => r.wallet === w && !r.challenged && now() - r.ts < WINDOW).reduce((s, r) => s + r.micro, 0);
  return { wallet: w, credits: balance(w) / M, held: held / M, spend: Object.entries(days).map(([d, c]) => ({ day: d, credits: +c.toFixed(6) })), pro: { holder: isPro, need: PRO_HOLD, monthly: PRO_MONTHLY, left: isPro ? +((PRO_MONTHLY * M - (a.pro.month === month() ? a.pro.used : 0)) / M).toFixed(6) : 0 }, referral: { code: w, friends: a.refs.length, bonus: a.refBonus }, telegram: !!a.tg, history: a.lines.slice(0, 80).map((l) => ({ ...l, credits: l.micro / M, micro: undefined })), memory: memoryOf(w).tokens };
}
export const stats = () => ({ ...db.totals, spent: +(db.totals.spent / M).toFixed(4), deposited: +(db.totals.deposited / M).toFixed(2), wallets: Object.keys(db.accounts).length, receipts: db.receipts.length, roots: Object.keys(db.roots).length });
export const roots = () => Object.entries(db.roots).sort((a, b) => b[0] - a[0]).slice(0, 60).map(([m, s]) => ({ minute: +m, at: new Date(m * MIN).toISOString(), root: s.root, count: s.count, tx: s.tx, explorer: s.tx ? chain.explorerTx(s.tx) : null }));
export const config = () => ({ treasury: treasury() || null, token: TOKEN || null, network: chain.NETWORK, chain: chain.NAME, stable: chain.STABLE, stableSymbol: chain.STABLE_SYMBOL, nativeSymbol: chain.NATIVE_SYMBOL, pays: chain.PAYS, sealing: canSeal(), tiers: models.connected(), fee: models.FEE, receiptKey, proHold: PRO_HOLD, proMonthly: PRO_MONTHLY, minTopUp: MIN_BUY, models: models.counts() });

const every = (ms, f) => setInterval(() => f().catch((e) => console.error(f.name || 'job', e.message)), ms).unref();
every(TEST ? 3600e3 : 15e3, () => sealMinutes());
export const _test = { db: () => db, sealMinutes, minOf, age: (rid, ms) => { const r = db.receipts.find((x) => x.id === rid); r.ts -= ms; } };
