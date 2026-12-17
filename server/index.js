// One process, no dependencies: the site, the app API, and an inference API that speaks both the OpenAI and the Anthropic format.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import * as E from './engine.js';
import * as models from './models.js';
import * as tg from './tg.js';
import { BRAND } from './brand.js';

const PORT = +process.env.PORT || BRAND.port, ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client');
const okUrl = (u) => (/^https:\/\/[^\s"'<>]+$/.test(u || '') ? u : '');
const SITE = { x: okUrl(process.env.X_URL) || BRAND.x, gh: okUrl(process.env.GH_URL) || BRAND.gh, origin: okUrl(process.env.SITE_URL) || '', tg: process.env.TELEGRAM_BOT_NAME ? 'https://t.me/' + process.env.TELEGRAM_BOT_NAME : '' };
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const err = (status, message) => Object.assign(new Error(message), { status });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'" };
const json = (res, status, body, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
const bearer = (req) => { const h = req.headers.authorization || ''; if (h.startsWith('Bearer ')) return h.slice(7).trim(); return String(req.headers['x-api-key'] || '').trim(); };
const readBody = (req) => new Promise((ok, no) => { let n = 0; const parts = []; req.on('data', (c) => { n += c.length; if (n > 8e6) { no(err(413, 'Too large')); req.destroy(); } else parts.push(c); }); req.on('end', () => { if (!parts.length) return ok({}); try { ok(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch { no(err(400, 'Send JSON')); } }); req.on('error', no); });
const hits = new Map(); setInterval(() => hits.clear(), 60e3).unref();
const pages = { '/': 'index.html', '/app': 'app.html', '/docs': 'docs.html', '/token': 'token.html', '/reserves': 'token.html' };
function serveStatic(req, res, p) {
  const file = path.join(ROOT, pages[p] || p); if (!file.startsWith(ROOT)) return false;
  let st; try { st = fs.statSync(file); } catch { return false; } if (!st.isFile()) return false;
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': /\.(woff2|png|svg|jpg|mp4)$/.test(file) ? 'public, max-age=86400' : 'no-cache' });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res); return true;
}

// ---------- inference ----------
function afterPrivate(ctx, out, r) { if (ctx.m.tier === 'private' && out.id) models.signature(ctx.m, out.id).then((s) => E.attachEnclave(r.receipt, s)).catch(() => {}); }
async function chatCompletions(req, res, body) {
  const ctx = await E.prepare(E.auth(bearer(req)), body);
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const cid = 'chatcmpl-' + Date.now().toString(36), base = { id: cid, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: ctx.m.id };
    let out; try { out = await models.stream(ctx.m, ctx.body, (piece) => res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`)); }
    catch (e) { E.release(ctx); res.write(`data: ${JSON.stringify({ error: { message: e.message } })}\n\n`); return res.end(); }
    const r = E.finish(ctx, out); afterPrivate(ctx, out, r);
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: out.finish }], usage: { prompt_tokens: out.usage.prompt_tokens, completion_tokens: out.usage.completion_tokens }, [BRAND.slug]: r })}\n\n`); res.write('data: [DONE]\n\n'); return res.end();
  }
  let out; try { out = await models.call(ctx.m, ctx.body); } catch (e) { E.release(ctx); throw e; }
  const r = E.finish(ctx, out); afterPrivate(ctx, out, r);
  const msg = out.message || { role: 'assistant', content: out.text };
  json(res, 200, { id: out.id || 'chatcmpl-' + r.receipt, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: ctx.m.id, choices: [{ index: 0, message: msg, finish_reason: out.finish }], usage: { prompt_tokens: out.usage.prompt_tokens || 0, completion_tokens: out.usage.completion_tokens || 0, total_tokens: (out.usage.prompt_tokens || 0) + (out.usage.completion_tokens || 0) }, [BRAND.slug]: r });
}
// Anthropic Messages format in and out.
const blocks = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '');
async function anthropicMessages(req, res, body) {
  const messages = [...(body.system ? [{ role: 'system', content: blocks(body.system) }] : []), ...(body.messages || []).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks(m.content) }))];
  const ctx = await E.prepare(E.auth(bearer(req)), { model: body.model, messages, max_tokens: body.max_tokens, temperature: body.temperature, top_p: body.top_p, stop: body.stop_sequences, private: body.private, memory: body.memory });
  let out; try { out = await models.call(ctx.m, ctx.body); } catch (e) { E.release(ctx); throw e; }
  const r = E.finish(ctx, out); afterPrivate(ctx, out, r);
  const stop = out.finish === 'length' ? 'max_tokens' : out.finish === 'tool_calls' ? 'tool_use' : 'end_turn', mid = 'msg_' + r.receipt.slice(3), usage = { input_tokens: out.usage.prompt_tokens || 0, output_tokens: out.usage.completion_tokens || 0 };
  if (!body.stream) return json(res, 200, { id: mid, type: 'message', role: 'assistant', model: ctx.m.id, content: [{ type: 'text', text: out.text }], stop_reason: stop, stop_sequence: null, usage, [BRAND.slug]: r });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev('message_start', { message: { id: mid, type: 'message', role: 'assistant', model: ctx.m.id, content: [], stop_reason: null, usage: { input_tokens: usage.input_tokens, output_tokens: 0 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  for (let i = 0; i < out.text.length; i += 64) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: out.text.slice(i, i + 64) } });
  ev('content_block_stop', { index: 0 }); ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }); ev('message_stop', {}); res.end();
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x'), p = url.pathname.replace(/\/+$/, '') || '/', mth = req.method, origin = SITE.origin || 'http://' + req.headers.host;
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  if (p === '/healthz') return json(res, 200, { ok: true });
  const isApi = p.startsWith('/api') || p.startsWith('/v1');
  if (!isApi) { if ((mth === 'GET' || mth === 'HEAD') && serveStatic(req, res, p)) return; res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, '404.html'))); }
  res.setHeader('access-control-allow-origin', '*');
  if (mth === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-headers': 'authorization, content-type, x-api-key, anthropic-version', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE' }); return res.end(); }
  const ip = createHash('sha256').update((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '') + BRAND.slug).digest('hex').slice(0, 16), n = (hits.get(ip) || 0) + 1; hits.set(ip, n); if (n > 900) throw err(429, 'Slow down');
  const body = mth === 'GET' || mth === 'HEAD' ? {} : await readBody(req), seg = p.split('/').filter(Boolean);
  const user = () => E.auth(bearer(req)), wallet = () => { const u = user(); if (u.key) throw err(403, 'Only your wallet, signed in, does that'); return u.wallet; };

  // public
  if (p === '/api/config') return json(res, 200, { ...E.config(), brand: BRAND.name, ticker: BRAND.ticker, x: SITE.x, gh: SITE.gh, telegram: SITE.tg || null, test: E.TEST || undefined });
  if (p === '/api/stats') return json(res, 200, { ...E.stats(), models: models.counts() });
  if (p === '/api/roots') return json(res, 200, { roots: E.roots(), receiptKey: E.receiptKey });
  if (p === '/api/reserves' || p === '/v1/reserves') return json(res, 200, await E.reserves());
  if (p === '/v1/models' || p === '/api/models') { const list = models.all().map(models.publicModel); return json(res, 200, { object: 'list', data: list.map((m) => ({ object: 'model', owned_by: m.lab, ...m })), counts: models.counts() }); }
  if (p === '/api/route' && mth === 'POST') { const r = models.route(String(body.text || '').slice(0, 20000)); return json(res, 200, { model: r.model ? models.publicModel(r.model) : null, why: r.why, sensitive: models.sensitive(String(body.text || '')) }); }
  if (p === '/api/auth/nonce' && mth === 'POST') return json(res, 200, E.nonce(body.wallet));
  if (p === '/api/auth/verify' && mth === 'POST') return json(res, 200, E.signIn(body.wallet, body.signature, body.ref));

  // inference
  if ((p === '/v1/chat/completions' || p === '/api/chat') && mth === 'POST') return chatCompletions(req, res, body);
  if (p === '/v1/messages' && mth === 'POST') return anthropicMessages(req, res, body);
  if (seg[0] === 'v1' && seg[1] === 'receipts' && seg[2]) { const u = bearer(req) ? user().wallet : null; return json(res, 200, E.proof(seg[2], u)); }
  if (seg[0] === 'v1' && seg[1] === 'attestation' && seg[2]) { const r = E.getReceipt(seg[2]), m = models.model(r.model); if (!m || m.tier !== 'private') throw err(400, 'Only private calls run in an enclave'); return json(res, 200, { receipt: r.id, model: r.model, enclave: r.enclave || null, report: await models.attestation(m, createHash('sha256').update(r.id + r.response).digest('hex')) }); }
  if (p === '/v1/keys/self') { const u = user(); if (!u.key) throw err(400, 'Send an API key'); return json(res, 200, E.keySelf(u.key)); }

  // the signed-in wallet
  if (p === '/api/overview') return json(res, 200, await E.overview(wallet()));
  if (p === '/api/topup/intent' && mth === 'POST') return json(res, 200, await E.intent(wallet(), body.pay, body.amount));
  if (p === '/api/topup/confirm' && mth === 'POST') return json(res, 200, await E.confirm(wallet(), body.pay, body.tx, E.TEST ? body.testPaid : 0));
  if (p === '/api/redeem' && mth === 'POST') return json(res, 200, await E.redeem(wallet()));
  if (p === '/api/keys/draft' && mth === 'POST') return json(res, 200, E.keyDraft(wallet(), body));
  if (p === '/api/keys' && mth === 'GET') return json(res, 200, { keys: E.keysOf(wallet()) });
  if (p === '/api/keys' && mth === 'POST') return json(res, 201, E.makeKey(wallet(), body.terms || {}, body.signature));
  if (seg[1] === 'keys' && seg[2] && mth === 'PATCH') return json(res, 200, E.patchKey(wallet(), seg[2], body));
  if (seg[1] === 'keys' && seg[2] && mth === 'DELETE') { E.dropKey(wallet(), seg[2]); return json(res, 200, { deleted: seg[2] }); }
  if ((p === '/api/memory' || p === '/v1/memory') && mth === 'GET') return json(res, 200, E.memoryOf(user().wallet));
  if ((p === '/api/memory' || p === '/v1/memory') && mth === 'POST') return json(res, 201, E.remember(user().wallet, body.fact));
  if ((seg[1] === 'memory') && seg[2] && mth === 'DELETE') { E.forget(user().wallet, seg[2]); return json(res, 200, { forgot: seg[2] }); }
  if (p === '/api/receipts') return json(res, 200, { receipts: E.receiptsOf(user().wallet) });
  if (seg[1] === 'receipts' && seg[3] === 'challenge' && mth === 'POST') return json(res, 200, E.challenge(wallet(), seg[2], body.reason));
  if (p === '/api/telegram/link' && mth === 'POST') { if (!tg.bot.on) throw err(503, 'The Telegram agent is not connected yet'); return json(res, 200, { ...E.linkCode(wallet()), bot: tg.bot.name }); }
  if (seg[1] === 'admin') { if (!ADMIN_KEY || req.headers['x-admin-key'] !== ADMIN_KEY) throw err(404, 'Not found'); if (seg[2] === 'redemptions' && mth === 'GET') return json(res, 200, E.redemptionQueue()); if (seg[2] === 'redemptions' && seg[3] && mth === 'POST') return json(res, 200, E.settleRedemption(seg[3], body.tx)); if (seg[2] === 'seal' && mth === 'POST') return json(res, 200, { sealed: await E._test.sealMinutes(Infinity) }); }
  void origin; throw err(404, 'Not found');
}

const server = http.createServer((req, res) => { route(req, res).catch((e) => { const status = e.status >= 400 && e.status < 600 ? e.status : 500; if (status === 500) console.error(req.method, req.url, e); if (!res.headersSent) json(res, status, { error: { message: status === 500 ? 'Something went wrong on our side' : e.message, status } }); else res.end(); }); });
process.on('uncaughtException', (e) => console.error('uncaught', e)); process.on('unhandledRejection', (e) => console.error('unhandled', e));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { try { E.flush(); } catch { /* nothing to save */ } process.exit(0); });
server.listen(PORT, () => { console.log(`${BRAND.name} on :${PORT} · private ${models.connected().private ? 'on' : 'off'} · anonymous ${models.connected().anonymous ? 'on' : 'off'} · reserve ${E.treasury() || 'not set'}`); tg.start(); });
