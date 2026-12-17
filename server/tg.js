// The Telegram agent. Four desks, private memory, groups. Runs when TELEGRAM_BOT_TOKEN is set.
import * as E from './engine.js';
import * as models from './models.js';
import * as chain from './chain.js';
import { BRAND } from './brand.js';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '', API = 'https://api.telegram.org/bot' + TOKEN;
export const bot = { on: !!TOKEN, name: process.env.TELEGRAM_BOT_NAME || '' };
const DESKS = {
  chat: 'You are a sharp, warm assistant. Answer plainly and briefly.',
  market: 'You are a crypto market desk. Use the live prices given. Be concrete: levels, sizes, risks. Never invent prices.',
  research: 'You are a research desk. Answer in sections: Summary, Evidence, Open questions. Say what you are unsure of.',
  assistant: 'You are a personal assistant. Turn requests into short checklists, drafts and next steps.',
};
const chats = new Map();   // chatId -> { desk, history, private }
const send = (chat_id, text, extra = {}) => fetch(API + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id, text: text.slice(0, 4000), ...extra }) }).catch(() => {});
async function prices() { try { const p = await chain.nativeUsd(); return `${chain.NATIVE_SYMBOL} = $${p.toFixed(2)} (live)`; } catch { return 'live prices unavailable right now'; } }

async function handle(msg) {
  const chatId = msg.chat.id, group = msg.chat.type !== 'private', raw = String(msg.text || '').trim(); if (!raw) return;
  let text = raw; if (group) { const tag = bot.name ? '@' + bot.name : ''; if (raw.startsWith('/ask')) text = raw.replace(/^\/ask(@\w+)?\s*/, ''); else if (tag && raw.includes(tag)) text = raw.replace(tag, '').trim(); else if (!raw.startsWith('/')) return; }
  const st = chats.get(chatId) || { desk: 'chat', history: [], private: false }; chats.set(chatId, st);
  const [cmd, ...rest] = text.split(/\s+/), arg = rest.join(' ');
  const w = E.walletOfChat(chatId);
  if (cmd === '/start' || cmd === '/help') return send(chatId, `${BRAND.name}: ${models.counts().total} models, paid per message in credits.\n\n/link CODE  connect your wallet (make the code in the app)\n/desk chat|market|research|assistant\n/private on|off  keep every message in an enclave\n/memory, /remember FACT, /forget all\n/balance\n/unlink`);
  if (cmd.startsWith('/link')) { try { const wl = E.claimLink(arg, chatId); return send(chatId, 'Linked to ' + wl.slice(0, 6) + '…' + wl.slice(-4)); } catch (e) { return send(chatId, e.message); } }
  if (cmd.startsWith('/unlink')) { E.unlinkChat(chatId); return send(chatId, 'Unlinked.'); }
  if (!w) return send(chatId, `Link a wallet first: open ${BRAND.site}/app, press Telegram, then send /link CODE here.`);
  if (cmd.startsWith('/desk')) { if (!DESKS[arg]) return send(chatId, 'Desks: chat, market, research, assistant'); st.desk = arg; st.history = []; return send(chatId, 'Desk: ' + arg); }
  if (cmd.startsWith('/private')) { st.private = arg !== 'off'; return send(chatId, st.private ? 'Private: every message runs in an enclave.' : 'Auto: the router picks.'); }
  if (cmd.startsWith('/balance')) { const o = await E.overview(w); return send(chatId, `${o.credits.toFixed(4)} credits · ${o.held.toFixed(4)} in the 24h window`); }
  if (cmd.startsWith('/memory')) { const m = E.memoryOf(w); return send(chatId, m.facts.length ? m.facts.map((f) => '• ' + f.fact).join('\n') + `\n\n${m.tokens}/${m.cap} tokens` : 'Memory is empty. /remember FACT'); }
  if (cmd.startsWith('/remember')) { try { E.remember(w, arg); return send(chatId, 'Kept, encrypted.'); } catch (e) { return send(chatId, e.message); } }
  if (cmd.startsWith('/forget')) { E.forget(w, 'all'); return send(chatId, 'Memory cleared.'); }
  const sys = DESKS[st.desk] + (st.desk === 'market' ? '\nLive: ' + await prices() : '');
  st.history.push({ role: 'user', content: text }); st.history = st.history.slice(-12);
  try {
    const ctx = await E.prepare({ wallet: w, key: null }, { model: st.private ? 'auto:private' : 'auto', messages: [{ role: 'system', content: sys }, ...st.history], max_tokens: 900 });
    let out; try { out = await models.call(ctx.m, ctx.body); } catch (e) { E.release(ctx); throw e; }
    const r = E.finish(ctx, out); st.history.push({ role: 'assistant', content: out.text });
    return send(chatId, `${out.text}\n\n— ${ctx.m.name} · ${ctx.m.tier} · ${r.credits.toFixed(5)} cr`);
  } catch (e) { return send(chatId, e.message); }
}
export async function start() {
  if (!TOKEN) return; let offset = 0;
  try { const me = await (await fetch(API + '/getMe')).json(); bot.name = me.result?.username || bot.name; } catch { /* offline */ }
  for (;;) {
    try { const j = await (await fetch(`${API}/getUpdates?timeout=50&offset=${offset}`, { signal: AbortSignal.timeout(60000) })).json();
      for (const u of j.result || []) { offset = u.update_id + 1; if (u.message) handle(u.message).catch((e) => console.error('tg', e.message)); } }
    catch { await new Promise((ok) => setTimeout(ok, 3000)); }
  }
}
