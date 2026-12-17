// Shared by every page: the API and the EVM wallet on Elysium.
export const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const money = (n, d = 2) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, n < 0.1 ? 5 : d) });
export const cr = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: n < 1 ? 5 : 2, maximumFractionDigits: n < 1 ? 5 : 2 });
export const short = (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '');
export const ago = (t) => { const s = Math.max(1, Math.round((Date.now() - t) / 1000)); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? Math.round(s / 3600) + 'h ago' : Math.round(s / 86400) + 'd ago'; };
let toastTimer; export function toast(msg, bad) { let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.append(t); } t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 5200 : 3000); }
export const copy = async (text, what = 'Copied') => { try { await navigator.clipboard.writeText(text); toast(what); } catch { toast('Copy it by hand: ' + text); } };
export const CHAIN = { name: 'Elysium', addr: 'wallet address', tx: (t) => 'https://elysium.kinetiq.xyz/explorer/tx/' + t, acct: (a) => 'https://elysium.kinetiq.xyz/explorer/address/' + a, wallet: 'wallet' };

const K = 'scrim_';
export const session = { get token() { try { return sessionStorage.getItem(K + 'token') || ''; } catch { return ''; } }, get wallet() { try { return sessionStorage.getItem(K + 'wallet') || ''; } catch { return ''; } },
  set(token, wallet) { try { sessionStorage.setItem(K + 'token', token); sessionStorage.setItem(K + 'wallet', wallet); } catch { /* private window */ } }, clear() { try { sessionStorage.removeItem(K + 'token'); sessionStorage.removeItem(K + 'wallet'); } catch { /* private window */ } } };
export async function api(path, { method, body, raw } = {}) {
  const r = await fetch(path, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(session.token ? { authorization: 'Bearer ' + session.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return r; let j = {}; try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401 && session.token && !path.includes('/auth/')) { session.clear(); location.reload(); }
  if (!r.ok) throw Object.assign(new Error(j.error?.message || j.error || 'Request failed'), { status: r.status }); return j;
}
let cfg; export const config = () => (cfg ||= api('/api/config'));

// ---------- the wallet: any EIP-1193 browser wallet (MetaMask, Rabby, Rabby) on Elysium ----------
const NET = { chainId: '0x1863d', chainName: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: ['https://rpc.elysium.kinetiq.xyz'], blockExplorerUrls: ['https://elysium.kinetiq.xyz/explorer'] };
export const provider = () => window.ethereum || null;
const hexOf = (text) => '0x' + [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join('');
const friendly = (e) => new Error(e?.code === 4001 ? 'You declined it in your wallet' : e?.message || 'The wallet refused it');
async function onChain() {
  const hype = provider(); if ((await hype.request({ method: 'eth_chainId' })) === NET.chainId) return;
  try { await hype.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: NET.chainId }] }); }
  catch (e) { if (e?.code === 4902 || /unrecognized|not been added|unknown chain/i.test(e?.message || '')) await hype.request({ method: 'wallet_addEthereumChain', params: [NET] }); else throw friendly(e); }
}
export async function signText(text) { const hype = provider(); if (!hype) throw new Error('Open your wallet to sign'); try { return await hype.request({ method: 'personal_sign', params: [hexOf(text), session.wallet || (await hype.request({ method: 'eth_requestAccounts' }))[0]] }); } catch (e) { throw friendly(e); } }
export async function connect() {
  const hype = provider(); if (!hype) { toast('Install a wallet such as MetaMask or Rabby to connect', true); return null; }
  try { const [account] = await hype.request({ method: 'eth_requestAccounts' }), wallet = account.toLowerCase();
    const { message } = await api('/api/auth/nonce', { body: { wallet } });
    const signature = await hype.request({ method: 'personal_sign', params: [hexOf(message), wallet] }), ref = new URLSearchParams(location.search).get('ref') || localStorage.getItem(K + 'ref') || undefined;
    const v = await api('/api/auth/verify', { body: { wallet, signature, ref } }); session.set(v.token, v.wallet); return v.wallet;
  } catch (e) { throw e.status ? e : friendly(e); }
}
export const disconnect = () => session.clear();
// Send the deposit described by an intent; returns the transaction hash.
export async function payIntent(it) { const hype = provider(); if (!hype) throw new Error('Open your wallet to send it'); await onChain(); try { return await hype.request({ method: 'eth_sendTransaction', params: [{ from: session.wallet, to: it.to, value: it.value, data: it.data }] }); } catch (e) { throw friendly(e); } }
try { const ref = new URLSearchParams(location.search).get('ref'); if (ref) localStorage.setItem(K + 'ref', ref); } catch { /* storage off */ }

export async function nav() { try { const c = await config(); for (const [cls, u] of [['xlink', c.x], ['ghlink', c.gh], ['tglink', c.telegram]]) for (const a of $$('.' + cls)) { if (u) { a.href = u; a.hidden = false; } } return c; } catch { return {}; } }
