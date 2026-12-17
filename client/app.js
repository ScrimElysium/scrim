import { $, $$, api, nav, money, cr, esc, copy, toast, short, ago, session, connect, disconnect, payIntent, signText, config, CHAIN } from '/common.js';

let cfg = {}, ov = null, MODELS = [], tab = 'chat';
const chat = { msgs: [], model: 'auto', busy: false };
const fail = (e) => toast(e.message || String(e), true);
const root = $('#root');

async function signIn() { try { const w = await connect(); if (w) { toast('Signed in as ' + short(w)); await load(); } } catch (e) { fail(e); } }
function header() {
  const b = $('#who');
  if (session.wallet) { b.textContent = short(session.wallet); b.title = 'Sign out'; b.onclick = () => { disconnect(); location.reload(); }; }
  else { b.textContent = 'Connect ' + CHAIN.wallet; b.onclick = signIn; }
}
async function load() {
  header();
  if (!session.wallet) { root.innerHTML = `<div class="signin"><h1><em>Step behind the curtain.</em></h1><p class="mute">Connect ${CHAIN.wallet} and sign one message. No password, no email, no gas.</p><button class="btn ink" id="go">Connect ${CHAIN.wallet}</button></div>`; $('#go').onclick = signIn; return; }
  try { ov = await api('/api/overview'); } catch (e) { return fail(e); }
  if (!MODELS.length) try { MODELS = (await api('/v1/models')).data; } catch { /* catalog later */ }
  shell();
}
function shell() {
  root.innerHTML = `<div class="app"><aside class="side">
    <div class="bal"><span>Credits</span><b id="bal">${cr(ov.credits)}</b><span>${cr(ov.held)} held in the 24h window${ov.pro.holder ? ` · ${cr(ov.pro.left)} holder allowance` : ''}</span></div>
    <div class="tabs">${[['chat', 'Chat'], ['topup', 'Top up'], ['receipts', 'Receipts'], ['memory', 'Memory'], ['keys', 'API keys'], ['more', 'Telegram & referrals']].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="bars" title="Spend, last 14 days">${(() => { const mx = Math.max(...ov.spend.map((d) => d.credits), 1e-9); return ov.spend.map((d) => `<i style="height:${Math.max(2, d.credits / mx * 70)}px" title="${d.day}: ${cr(d.credits)}"></i>`).join(''); })()}</div>
    <p class="mute" style="font:400 11px/1.5 var(--mono);margin:0">Spend, 14 days · ${cfg.chain}</p>
  </aside><main class="main" id="main"></main></div>`;
  $$('.tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.t; shell(); }));
  ({ chat: viewChat, topup: viewTopup, receipts: viewReceipts, memory: viewMemory, keys: viewKeys, more: viewMore })[tab]();
}
async function refresh() { try { ov = await api('/api/overview'); $('#bal').textContent = cr(ov.credits); } catch { /* quiet */ } }

// ---------- chat ----------
function modelOptions() {
  const opt = (v, l) => `<option value="${esc(v)}" ${chat.model === v ? 'selected' : ''}>${esc(l)}</option>`;
  const priv = MODELS.filter((m) => m.tier === 'private'), anon = MODELS.filter((m) => m.tier === 'anonymous');
  return opt('auto', 'Auto · router picks') + opt('auto:private', 'Auto · private only') + `<optgroup label="Private · enclave">${priv.map((m) => opt(m.id, m.name)).join('')}</optgroup><optgroup label="Anonymous · no name">${anon.map((m) => opt(m.id, m.name)).join('')}</optgroup>`;
}
function bubble(m) {
  if (m.role === 'user') return `<div class="msg user">${esc(m.content)}</div>`;
  const x = m.meta; return `<div class="msg bot">${esc(m.content)}${x ? `<div class="meta"><span class="${x.tier}">${x.tier === 'private' ? '◐ private' : '○ anonymous'}</span><span>${esc(x.model)}</span><span>${cr(x.credits)} cr</span>${x.routed ? `<span title="router">${esc(x.routed)}</span>` : ''}<a href="/v1/receipts/${x.receipt}" target="_blank" rel="noopener">receipt ↗</a>${x.tier === 'private' ? `<a href="/v1/attestation/${x.receipt}" target="_blank" rel="noopener">attestation ↗</a>` : ''}</div>` : ''}</div>`;
}
function viewChat() {
  $('#main').innerHTML = `<div class="chat"><div class="msgs" id="msgs">${chat.msgs.length ? chat.msgs.map(bubble).join('') : `<div class="empty"><h2>What should stay between us?</h2><p class="mute">Personal prompts go to an enclave on their own. Start a message with <code>remember:</code> to keep a fact in private memory.</p></div>`}</div>
    <div class="composer"><div class="box"><textarea id="q" placeholder="Ask anything…" rows="2"></textarea><div class="row"><select id="model">${modelOptions()}</select><span class="grow"></span><button class="btn small line" id="clear">New chat</button><button class="btn small ink" id="send">Send</button></div></div></div></div>`;
  const q = $('#q'); q.focus();
  q.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  q.oninput = () => { q.style.height = 'auto'; q.style.height = Math.min(260, q.scrollHeight) + 'px'; };
  $('#model').onchange = (e) => { chat.model = e.target.value; };
  $('#send').onclick = send; $('#clear').onclick = () => { chat.msgs = []; viewChat(); };
  scrollTo(0, document.body.scrollHeight);
}
async function send() {
  const q = $('#q'), text = q.value.trim(); if (!text || chat.busy) return;
  if (/^remember:/i.test(text)) { try { await api('/api/memory', { body: { fact: text.replace(/^remember:\s*/i, '') } }); toast('Kept in private memory'); q.value = ''; } catch (e) { fail(e); } return; }
  chat.busy = true; q.value = ''; chat.msgs.push({ role: 'user', content: text }); const bot = { role: 'assistant', content: '' }; chat.msgs.push(bot); viewChat();
  const el = $$('.msg.bot').at(-1); el.innerHTML = '<span class="mute">…</span>';
  try {
    const r = await fetch('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session.token }, body: JSON.stringify({ model: chat.model, stream: true, messages: chat.msgs.filter((m) => m !== bot).map(({ role, content }) => ({ role, content })) }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error?.message || 'The call failed'); }
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of r.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const d = ev.replace(/^data:\s*/, ''); if (d === '[DONE]') continue; let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw new Error(j.error.message); const piece = j.choices?.[0]?.delta?.content; if (piece) { bot.content += piece; el.textContent = bot.content; scrollTo(0, document.body.scrollHeight); } const meta = j.shade || j.scrim; if (meta) bot.meta = meta; } }
  } catch (e) { bot.content = bot.content || '—'; fail(e); if (!bot.content.trim() || bot.content === '—') chat.msgs.splice(-2, 2); }
  chat.busy = false; viewChat(); refresh();
}

// ---------- top up / redeem ----------
function viewTopup() {
  const pays = cfg.pays || [], label = (p) => (p === 'token' ? cfg.ticker : p === pays[0] ? cfg.stableSymbol : cfg.nativeSymbol);
  let pay = pays[0];
  $('#main').innerHTML = `<div style="max-width:720px">
    <div class="card"><h3>Top up</h3><p class="mute">One credit is one dollar of inference. Credits never expire. ${cfg.treasury ? `Reserve: <a href="${CHAIN.acct(cfg.treasury)}" target="_blank" rel="noopener">${short(cfg.treasury)}</a>` : 'Top-ups open the moment the reserve is set.'}</p>
      <div class="seg" id="pays">${pays.filter((p) => p !== 'token' || cfg.token).map((p) => `<button data-p="${p}" class="${p === pay ? 'on' : ''}">${label(p)}</button>`).join('')}</div>
      <div class="grid2" style="margin-top:16px"><label class="field">Credits<input id="amt" type="number" min="${cfg.minTopUp}" max="5000" value="20"></label><label class="field">You send<input id="quote" disabled value="—"></label></div>
      <button class="btn ink" id="buy" ${cfg.treasury ? '' : 'disabled'}>Send from ${CHAIN.wallet}</button>
      ${ov.referral.bonus ? `<p class="mute">Referral bonus: +${(ov.referral.bonus * 100).toFixed(2)}% on every top-up.</p>` : ''}</div>
    <div class="card"><h3>Redeem</h3><p class="mute">Unused credits go back to your wallet in the asset you paid with, at the price you paid. Referral bonuses and returned challenges stay as credits.</p><button class="btn line" id="redeem">Redeem unused credits</button></div>
    <div class="card"><h3>History</h3><div class="list">${ov.history.map((l) => `<div class="it"><span>${esc(l.kind)}${l.note ? ' · ' + esc(l.note) : ''}${l.n ? ` · ${l.n} calls` : ''}</span><span>${l.credits >= 0 ? '+' : ''}${cr(l.credits)}</span><small>${ago(l.ts)}${l.tx ? ` · <a href="${CHAIN.tx(l.tx)}" target="_blank" rel="noopener">tx ↗</a>` : ''}</small></div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div></div></div>`;
  const quote = async () => { const amount = +$('#amt').value; if (!(amount >= cfg.minTopUp)) return; try { const it = await api('/api/topup/intent', { body: { pay, amount } }); $('#quote').value = `${(Number(it.atomic) / 10 ** it.decimals).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${label(pay)}`; return it; } catch (e) { $('#quote').value = e.message; } };
  $$('#pays button').forEach((b) => (b.onclick = () => { pay = b.dataset.p; $$('#pays button').forEach((x) => x.classList.toggle('on', x === b)); quote(); }));
  $('#amt').oninput = quote; if (cfg.treasury) quote();
  $('#buy').onclick = async () => { const b = $('#buy'); b.disabled = true; try { const it = await quote(); if (!it) throw new Error('Pick an amount'); const tx = await payIntent(it); toast('Sent. Waiting for ' + cfg.chain + '…');
      for (let i = 0; i < 30; i++) { try { const c = await api('/api/topup/confirm', { body: { pay, tx } }); toast(`+${cr(c.credits)} credits${c.bonus ? ` (+${cr(c.bonus)} bonus)` : ''}`); await refresh(); return viewTopup(); } catch (e) { if (e.status !== 404) throw e; await new Promise((ok) => setTimeout(ok, 2000)); } }
      throw new Error('Not confirmed yet. It will credit once you retry with the same transaction.'); } catch (e) { fail(e); } b.disabled = false; };
  $('#redeem').onclick = async () => { if (!confirm('Redeem all unused credits to your wallet?')) return; try { const r = await api('/api/redeem', { body: {} }); toast(`${cr(r.credits)} credits redeemed · ${r.state}`); await refresh(); viewTopup(); } catch (e) { fail(e); } };
}

// ---------- receipts ----------
async function viewReceipts() {
  $('#main').innerHTML = '<div class="card"><h3>Receipts</h3><p class="mute">Each call is signed and batched into a Merkle root every minute, written to ' + esc(cfg.chain) + '. Charges settle after 24 hours. Until then you can challenge one and the charge comes back.</p><div class="list" id="rl">Loading…</div></div>';
  try { const { receipts } = await api('/api/receipts');
    $('#rl').innerHTML = receipts.map((r) => `<div class="it"><span>${esc(r.model)} · <b>${r.tier}</b> · ${r.tin}+${r.tout} tok</span><span>${cr(r.credits)} cr</span><small>${ago(r.ts)} · ${r.state}${r.explorer ? ` · <a href="${esc(r.explorer)}" target="_blank" rel="noopener">root tx ↗</a>` : ''} · <a href="/v1/receipts/${r.id}" target="_blank" rel="noopener">proof ↗</a>${r.state === 'held' ? ` · <a href="#" data-c="${r.id}">challenge</a>` : ''}</small></div>`).join('') || '<p class="mute">No calls yet.</p>';
    $$('[data-c]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const reason = prompt('Why are you challenging this charge?'); if (reason === null) return; try { await api(`/api/receipts/${a.dataset.c}/challenge`, { body: { reason } }); toast('Charge returned'); await refresh(); viewReceipts(); } catch (x) { fail(x); } }));
  } catch (e) { fail(e); }
}

// ---------- memory ----------
async function viewMemory() {
  $('#main').innerHTML = '<div class="card" style="max-width:720px"><h3>Private memory</h3><p class="mute">A few facts, encrypted at rest, read only by private models. Up to 1,500 tokens. No transcripts are kept.</p><div class="row" style="display:flex;gap:10px"><input id="fact" class="grow" style="flex:1;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--paper);font:400 16px var(--serif)" placeholder="I write Rust and like short answers"><button class="btn ink small" id="keep">Keep</button></div><div class="list" id="ml" style="margin-top:14px"></div><button class="btn line small" id="wipe" style="margin-top:14px">Forget everything</button></div>';
  const draw = async () => { const m = await api('/api/memory'); $('#ml').innerHTML = m.facts.map((f) => `<div class="it"><span>${esc(f.fact)}</span><a href="#" data-f="${f.id}">forget</a></div>`).join('') + `<p class="mute">${m.tokens} / ${m.cap} tokens</p>`; $$('[data-f]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); await api('/api/memory/' + a.dataset.f, { method: 'DELETE' }); draw(); })); };
  $('#keep').onclick = async () => { try { await api('/api/memory', { body: { fact: $('#fact').value } }); $('#fact').value = ''; draw(); } catch (e) { fail(e); } };
  $('#wipe').onclick = async () => { if (confirm('Forget every fact?')) { await api('/api/memory/all', { method: 'DELETE' }); draw(); } };
  draw().catch(fail);
}

// ---------- keys ----------
async function viewKeys() {
  $('#main').innerHTML = `<div style="max-width:820px"><div class="card"><h3>New API key</h3><p class="mute">Your wallet signs the terms. The key can never go past them, and a refused call costs nothing.</p>
    <div class="grid2"><label class="field">Name<input id="kn" value="my agent"></label><label class="field">Models (blank = all; ids, "private", "anonymous" or "lab/*")<input id="km" placeholder="private, anthropic/*"></label>
    <label class="field">Budget, credits (total)<input id="kb" type="number" placeholder="none"></label><label class="field">Daily cap, credits<input id="kc" type="number" placeholder="none"></label>
    <label class="field">Calls per minute<input id="kr" type="number" value="60"></label><label class="field">Expires in days<input id="kd" type="number" placeholder="never"></label></div>
    <button class="btn ink" id="mk">Sign and create</button><div id="newkey"></div></div><div class="card"><h3>Keys</h3><div class="list" id="kl"></div></div></div>`;
  const draw = async () => { const { keys } = await api('/api/keys'); $('#kl').innerHTML = keys.map((k) => `<div class="it"><span>${esc(k.name)} · …${esc(k.tail)}${k.stopped ? ' · stopped' : ''}</span><span><a href="#" data-s="${k.id}" data-v="${!k.stopped}">${k.stopped ? 'resume' : 'stop'}</a> · <a href="#" data-d="${k.id}">delete</a></span><small>spent ${cr(k.spent)}${k.budget ? ' of ' + k.budget : ''} · today ${cr(k.spentToday)}${k.cap ? ' of ' + k.cap : ''} · ${k.rpm}/min · ${k.models.length ? esc(k.models.join(', ')) : 'all models'}${k.expires ? ' · expires ' + new Date(k.expires).toISOString().slice(0, 10) : ''}</small></div>`).join('') || '<p class="mute">No keys yet.</p>';
    $$('[data-s]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); await api('/api/keys/' + a.dataset.s, { method: 'PATCH', body: { stopped: a.dataset.v === 'true' } }); draw(); }));
    $$('[data-d]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); if (confirm('Delete this key?')) { await api('/api/keys/' + a.dataset.d, { method: 'DELETE' }); draw(); } })); };
  $('#mk').onclick = async () => { try { const d = await api('/api/keys/draft', { body: { name: $('#kn').value, models: $('#km').value, budget: $('#kb').value, cap: $('#kc').value, rpm: $('#kr').value, days: $('#kd').value } });
      const signature = await signText(d.message), k = await api('/api/keys', { body: { terms: d.terms, signature } });
      $('#newkey').innerHTML = `<p style="margin-top:14px">Copy it now. It is shown once.</p><pre style="white-space:pre-wrap;word-break:break-all;background:var(--ink);color:var(--paper);padding:14px;border-radius:8px">${esc(k.key)}</pre>`; copy(k.key, 'Key copied'); draw(); } catch (e) { fail(e); } };
  draw().catch(fail);
}

// ---------- telegram & referrals ----------
function viewMore() {
  const link = location.origin + '/?ref=' + session.wallet;
  $('#main').innerHTML = `<div style="max-width:720px"><div class="card"><h3>Telegram</h3><p class="mute">Chat from Telegram with four desks: chat, market, research, assistant. ${ov.telegram ? 'Your wallet is linked.' : ''}</p><button class="btn ink" id="tg">Get a link code</button><div id="tgc"></div></div>
    <div class="card"><h3>Referrals</h3><p class="mute">Every friend who tops up 50 credits or more adds 0.25% to your top-ups, up to 5%. Friends so far: ${ov.referral.friends}. Your bonus: ${(ov.referral.bonus * 100).toFixed(2)}%.</p><pre style="white-space:pre-wrap;word-break:break-all;background:var(--ink);color:var(--paper);padding:14px;border-radius:8px">${esc(link)}</pre><button class="btn line small" id="cp">Copy link</button></div>
    <div class="card"><h3>Holder allowance</h3><p class="mute">Hold ${Number(ov.pro.need).toLocaleString()} ${esc(cfg.ticker)} in this wallet for ${ov.pro.monthly} credits a month, spent before your balance. ${ov.pro.holder ? `You qualify: ${cr(ov.pro.left)} left this month.` : 'This wallet does not qualify yet.'}</p></div></div>`;
  $('#cp').onclick = () => copy(link, 'Referral link copied');
  $('#tg').onclick = async () => { try { const r = await api('/api/telegram/link', { body: {} }); $('#tgc').innerHTML = `<p>Send this to <b>@${esc(r.bot)}</b> within 10 minutes:</p><pre style="background:var(--ink);color:var(--paper);padding:14px;border-radius:8px">/link ${esc(r.code)}</pre>`; } catch (e) { fail(e); } };
}

nav().then((c) => { cfg = c; load(); });
void money;
