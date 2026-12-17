import { $, api, nav, esc, short, CHAIN } from '/common.js';
const n = (v, d = 2) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }));
nav().then((c) => {
  $('#ph').textContent = n(c.proHold, 0); $('#pm').textContent = c.proMonthly; for (const el of document.querySelectorAll('.tk')) el.textContent = c.ticker;
  if (c.token) $('#ca').innerHTML = `<a href="${CHAIN.acct(c.token)}" target="_blank" rel="noopener">${esc(c.token)}</a>`;
});
api('/v1/reserves').then((r) => {
  $('#owed').textContent = n(r.owed); $('#stl').textContent = r.stableSymbol + ' in reserve'; $('#ntl').textContent = r.nativeSymbol + ' in reserve';
  $('#stable').textContent = n(r.stable); $('#native').textContent = n(r.native, 4); $('#backing').textContent = r.backing === null ? '—' : (r.backing * 100).toFixed(0) + '%';
  $('#rmeta').innerHTML = r.treasury ? `Reserve wallet <a href="${esc(r.explorer)}" target="_blank" rel="noopener">${esc(short(r.treasury))}</a> on ${CHAIN.name}${r.token !== null ? ` · ${n(r.token, 0)} ${esc(r.tokenSymbol)} held` : ''} · read ${new Date(r.at).toISOString().slice(11, 19)} UTC` : 'The reserve wallet is not set yet.';
}).catch(() => {});
api('/api/stats').then((s) => { $('#calls').textContent = n(s.calls, 0); $('#pc').textContent = n(s.private, 0); $('#toks').textContent = n(s.tokens, 0); $('#roots').textContent = n(s.roots, 0); }).catch(() => {});
