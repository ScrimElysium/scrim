// The model catalog and the two upstreams.
//   private:   open models served inside a TEE (GPU enclave). Each answer can be checked against the enclave's attestation.
//   anonymous: every other model, called from our account with zero-data-retention routing, so the lab never sees who asked.
// Prices are the upstream's own per-token prices times a fixed fee: 20% private, 15% anonymous.
import { createHash } from 'node:crypto';

const TEST = process.env.APP_TEST === '1';
const ANON_URL = (process.env.OPENROUTER_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''), ANON_KEY = process.env.OPENROUTER_API_KEY || '';
const TEE_URL = (process.env.TEE_URL || 'https://api.redpill.ai/v1').replace(/\/+$/, ''), TEE_KEY = process.env.TEE_API_KEY || '';
export const FEE = { private: 1.20, anonymous: 1.15 };
export const connected = () => ({ private: TEST || !!TEE_KEY, anonymous: TEST || !!ANON_KEY });
const E = (status, message) => Object.assign(new Error(message), { status });

const FIXTURE = [
  { id: 'tee/deepseek/deepseek-v3.2', name: 'DeepSeek V3.2', tier: 'private', lab: 'deepseek', in: 0.27e-6, out: 0.41e-6, ctx: 163840 },
  { id: 'tee/qwen/qwen3-235b-a22b', name: 'Qwen3 235B', tier: 'private', lab: 'qwen', in: 0.2e-6, out: 0.6e-6, ctx: 131072 },
  { id: 'tee/google/gemma-4-31b-it', name: 'Gemma 4 31B', tier: 'private', lab: 'google', in: 0.15e-6, out: 0.46e-6, ctx: 262144 },
  { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', tier: 'anonymous', lab: 'anthropic', in: 3e-6, out: 15e-6, ctx: 200000 },
  { id: 'openai/gpt-5-mini', name: 'GPT-5 mini', tier: 'anonymous', lab: 'openai', in: 0.25e-6, out: 2e-6, ctx: 400000 },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', tier: 'anonymous', lab: 'google', in: 0.3e-6, out: 2.5e-6, ctx: 1048576 },
];
let cat = { at: 0, list: TEST ? FIXTURE : [], byId: new Map(TEST ? FIXTURE.map((m) => [m.id, m]) : []) };
const textOut = (m) => !m.architecture || (m.architecture.output_modalities || ['text']).includes('text') && !(m.architecture.output_modalities || []).includes('image');
const textOut2 = (m) => (m.output_modalities || ['text']).includes('text') && !(m.output_modalities || []).includes('image');
async function getJson(url, key) { const r = await fetch(url, { headers: key ? { authorization: 'Bearer ' + key } : {}, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }
export async function refresh() {
  if (TEST) return cat.list;
  const [anon, tee] = await Promise.allSettled([getJson(ANON_URL + '/models'), getJson(TEE_URL + '/models', TEE_KEY)]);
  const list = [];
  if (tee.status === 'fulfilled') for (const m of tee.value.data || []) { if (!m.is_tee || !textOut2(m)) continue; const p = m.pricing || {}; list.push({ id: 'tee/' + m.id, up: m.id, name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''), tier: 'private', lab: m.id.split('/')[0], in: +p.prompt || 0, out: +p.completion || 0, ctx: m.context_length || 0 }); }
  if (anon.status === 'fulfilled') for (const m of anon.value.data || []) { if (!textOut(m) || /^openrouter\//.test(m.id)) continue; const p = m.pricing || {}; if (+p.prompt < 0 || +p.completion < 0) continue; list.push({ id: m.id, up: m.id, name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''), tier: 'anonymous', lab: m.id.split('/')[0], in: +p.prompt || 0, out: +p.completion || 0, ctx: m.context_length || 0 }); }
  if (list.length) cat = { at: Date.now(), list, byId: new Map(list.map((m) => [m.id, m])) };
  return cat.list;
}
if (!TEST) { refresh().catch((e) => console.error('catalog:', e.message)); setInterval(() => refresh().catch(() => {}), 15 * 60e3).unref(); }
export const all = () => cat.list;
export const model = (id) => cat.byId.get(String(id || ''));
export const counts = () => ({ total: cat.list.length, private: cat.list.filter((m) => m.tier === 'private').length, anonymous: cat.list.filter((m) => m.tier === 'anonymous').length });
export const publicModel = (m) => ({ id: m.id, name: m.name, tier: m.tier, lab: m.lab, context: m.ctx, perMillion: { input: +(m.in * FEE[m.tier] * 1e6).toFixed(4), output: +(m.out * FEE[m.tier] * 1e6).toFixed(4) } });
// micro-dollars (1,000,000 = $1) for this many tokens, fee included, rounded up
export const cost = (m, tin, tout) => Math.max(1, Math.ceil((m.in * tin + m.out * tout) * FEE[m.tier] * 1e6));

// ---------- the router: picks a model from the prompt when the caller asks for "auto" ----------
const SENSITIVE = [/[\w.+-]+@[\w-]+\.[\w.]+/, /\+?\d[\d\s().-]{8,}\d/, /\b(?:\d[ -]?){13,19}\b/, /\b(password|passphrase|seed phrase|private key|mnemonic|ssn|social security|passport|diagnos|symptom|prescription|therapy|lawyer|lawsuit|salary|my (?:address|bank|doctor|wife|husband|boss))\b/i];
const HARD = [/```/, /\b(prove|derive|refactor|debug|stack trace|architecture|step by step|optimi[sz]e|theorem|regex|sql|typescript|python|rust|solidity)\b/i];
export function sensitive(text) { return SENSITIVE.some((r) => r.test(text)); }
const ODD = /uncensored|heretic|abliterat|lora|preview|free|:batch|cyber/i;
const ver = (id) => (id.match(/\d+(?:\.\d+)?/g) || []).map(Number);
const newer = (a, b) => { const x = ver(a.id), y = ver(b.id); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((y[i] || 0) !== (x[i] || 0)) return (y[i] || 0) - (x[i] || 0); } return 0; };
const pick = (tier, prefs, fallback) => { const pool = cat.list.filter((m) => m.tier === tier && !ODD.test(m.id + m.name)); for (const re of prefs) { const hit = pool.filter((m) => re.test(m.id)).sort(newer)[0]; if (hit) return hit; } return fallback(pool); };
export function route(text, { forcePrivate = false } = {}) {
  const priv = forcePrivate || sensitive(text), hard = text.length > 2400 || HARD.some((r) => r.test(text));
  const cheapest = (p) => [...p].sort((a, b) => (a.in + a.out) - (b.in + b.out))[0], richest = (p) => [...p].sort((a, b) => (b.in + b.out) - (a.in + a.out))[0];
  let m;
  if (priv) m = hard ? pick('private', [/deepseek-v[\d.]+$/, /qwen3[\d.]*-235b/, /kimi-k[\d.]+$/, /glm-[\d.]+$/, /gpt-oss-120b/], richest) : pick('private', [/gemma-4-31b/, /gpt-oss-120b/, /qwen3[\d.]*-27b$/, /gemma/], cheapest);
  else m = hard ? pick('anonymous', [/anthropic\/claude-sonnet-[\d.]+$/, /openai\/gpt-5[\d.]*$/, /google\/gemini-[\d.]+-pro$/], richest) : pick('anonymous', [/google\/gemini-[\d.]+-flash$/, /anthropic\/claude-haiku-[\d.]+$/, /openai\/gpt-5[\d.]*-mini$/], cheapest);
  if (!m) m = cat.list[0];
  return { model: m, why: priv ? 'it looked personal, so it stays in an enclave' : hard ? 'it looked hard, so it went to a strong model' : 'it looked light, so it went to a fast model' };
}

// ---------- calling upstream (OpenAI chat format on both sides) ----------
const ZDR = { data_collection: 'deny', zdr: true, allow_fallbacks: true };
function request(m, body, stream) {
  const b = { model: m.up, messages: body.messages, stream: !!stream };
  for (const k of ['max_tokens', 'temperature', 'top_p', 'stop', 'tools', 'tool_choice', 'response_format', 'seed', 'frequency_penalty', 'presence_penalty']) if (body[k] !== undefined) b[k] = body[k];
  if (stream) b.stream_options = { include_usage: true };
  if (m.tier === 'anonymous') { b.provider = ZDR; b.usage = { include: true }; }
  return { url: (m.tier === 'private' ? TEE_URL : ANON_URL) + '/chat/completions', key: m.tier === 'private' ? TEE_KEY : ANON_KEY, b };
}
const fakeText = (messages) => { const last = [...messages].reverse().find((x) => x.role === 'user'); const t = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content || ''); return 'Shaded reply to: ' + t.slice(0, 80); };
export async function call(m, body) {
  if (TEST) { if (/FAIL_UPSTREAM/.test(JSON.stringify(body.messages))) throw E(503, 'The model did not answer. Nothing was charged'); const text = fakeText(body.messages); return { id: 'gen-' + createHash('sha1').update(text + Date.now()).digest('hex').slice(0, 16), text, raw: null, usage: { prompt_tokens: 40, completion_tokens: 12 }, finish: 'stop' }; }
  const { url, key, b } = request(m, body, false); if (!key) throw E(503, `The ${m.tier} tier is not connected yet`);
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-title': 'scrim' }, body: JSON.stringify(b), signal: AbortSignal.timeout(180000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw E(r.status === 400 ? 400 : 503, (r.status === 400 ? '' : 'The model did not answer. Nothing was charged. ') + (j.error?.message || r.status));
  const c = j.choices?.[0] || {}; return { id: j.id, text: c.message?.content ?? '', message: c.message, raw: j, usage: j.usage || {}, finish: c.finish_reason || 'stop' };
}
// Streams Server-Sent Events. onDelta(text) for each piece; resolves with { id, text, usage }.
export async function stream(m, body, onDelta) {
  if (TEST) { const r = await call(m, body); for (const w of r.text.split(/(?<= )/)) onDelta(w, null); return r; }
  const { url, key, b } = request(m, body, true); if (!key) throw E(503, `The ${m.tier} tier is not connected yet`);
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-title': 'scrim' }, body: JSON.stringify(b), signal: AbortSignal.timeout(300000) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw E(503, 'The model did not answer. Nothing was charged. ' + (j.error?.message || r.status)); }
  const dec = new TextDecoder(); let buf = '', text = '', usage = {}, id = '', finish = 'stop';
  for await (const chunk of r.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!ln.startsWith('data:')) continue; const d = ln.slice(5).trim(); if (d === '[DONE]') continue; let j; try { j = JSON.parse(d); } catch { continue; }
    id ||= j.id; if (j.usage) usage = j.usage; const c = j.choices?.[0]; if (c?.finish_reason) finish = c.finish_reason; const piece = c?.delta?.content; if (piece) { text += piece; onDelta(piece, j); } } }
  return { id, text, usage, finish };
}
// The enclave's attestation report for a private model, and the enclave's signature over one answer.
export async function attestation(m, nonceHex) {
  if (m.tier !== 'private') return null;
  if (TEST) return { model: m.id, signing_address: '0xtee', intel_quote: 'test-quote', nonce: nonceHex };
  const r = await fetch(`${TEE_URL}/attestation/report?model=${encodeURIComponent(m.up)}&nonce=${nonceHex}`, { headers: { authorization: 'Bearer ' + TEE_KEY }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('attestation ' + r.status); return r.json();
}
export async function signature(m, chatId) {
  if (m.tier !== 'private' || !chatId) return null; if (TEST) return { text: 'test', signature: '0xsig', signing_address: '0xtee' };
  try { const r = await fetch(`${TEE_URL}/signature/${encodeURIComponent(chatId)}?model=${encodeURIComponent(m.up)}&signing_algo=ecdsa`, { headers: { authorization: 'Bearer ' + TEE_KEY }, signal: AbortSignal.timeout(15000) }); return r.ok ? r.json() : null; } catch { return null; }
}
