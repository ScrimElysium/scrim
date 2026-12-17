import { $, esc, api, nav } from '/common.js';

// ---------- hero: the empty-set sign, drawn with 36,000 points. Near the cursor the points scatter into nothing. ----------
const cv = $('#void'), gl = cv.getContext('webgl', { antialias: false, alpha: false });
if (gl) {
  const N = innerWidth < 700 ? 16000 : 36000, home = new Float32Array(N * 2), seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let x, y; const u = Math.random();
    if (u < .74) { const a = Math.random() * Math.PI * 2, r = .62 + (Math.random() - .5) * .07 * (1 + Math.random()); x = Math.cos(a) * r; y = Math.sin(a) * r; }
    else { const t = Math.random() * 2 - 1, w = (Math.random() - .5) * .06; x = t * .95 * .62 / .7 + w * .7; y = t * 1.25 * .62 / .7 - w * .7; x *= .72; y *= .72; }
    home[i * 2] = x; home[i * 2 + 1] = y; seed[i] = Math.random();
  }
  const vs = `attribute vec2 h;attribute float s;uniform float T;uniform vec2 M;uniform float A;uniform float D;varying float v;varying float g;
  void main(){
    vec2 p=h; float br=1.+.012*sin(T*.8+s*6.28); p*=br;
    float c=cos(T*.05),sn=sin(T*.05); p=mat2(c,-sn,sn,c)*p;
    vec2 q=vec2(p.x/A,p.y)*.78+vec2(.18,.06);
    vec2 d=q-M; d.x*=A; float dist=length(d);
    float f=smoothstep(.42,.0,dist);
    vec2 dir=normalize(d+vec2(.0001));
    float ang=s*6.2831+T*(.4+s);
    q+=dir*f*(.18+.5*s)/vec2(A,1.)+vec2(cos(ang),sin(ang))*f*.06*s;
    q+=vec2(sin(T*.3+s*40.),cos(T*.27+s*31.))*.0025;
    v=1.-f*(.75+.25*s); g=f;
    gl_Position=vec4(q,0.,1.); gl_PointSize=D*(1.2+.9*step(.985,s));
  }`;
  const fs = `precision mediump float;varying float v;varying float g;void main(){vec2 c=gl_PointCoord-.5;if(dot(c,c)>.25)discard;vec3 white=vec3(.9,.96,.94),green=vec3(.31,.89,.76);gl_FragColor=vec4(mix(white,green,g*.9+.12)*v,1.);}`;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr); gl.useProgram(pr);
  const buf = (data, name, size) => { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); const l = gl.getAttribLocation(pr, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0); };
  buf(home, 'h', 2); buf(seed, 's', 1);
  const uT = gl.getUniformLocation(pr, 'T'), uM = gl.getUniformLocation(pr, 'M'), uA = gl.getUniformLocation(pr, 'A'), uD = gl.getUniformLocation(pr, 'D');
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  let want = [2, 2], m = [2, 2], vis = true;
  addEventListener('pointermove', (e) => { want = [e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2]; });
  addEventListener('pointerleave', () => { want = [2, 2]; });
  new IntersectionObserver(([e]) => { vis = e.isIntersecting; }).observe($('.hero'));
  let dpr = 1; const size = () => { dpr = Math.min(devicePixelRatio, 1.5); cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; gl.viewport(0, 0, cv.width, cv.height); };
  size(); addEventListener('resize', size);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frame = (t) => { if (vis) { m = m.map((v, i) => v + (want[i] - v) * .08); gl.clearColor(.016, .02, .016, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.uniform1f(uT, still ? 3 : t / 1000); gl.uniform2f(uM, m[0], m[1]); gl.uniform1f(uA, cv.width / cv.height); gl.uniform1f(uD, 1.6 * dpr); gl.drawArrays(gl.POINTS, 0, N); } requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
}
addEventListener('scroll', () => $('.top').classList.toggle('solid', scrollY > 40), { passive: true });

// ---------- live data ----------
const fmt = (n) => (n >= 1 ? n.toFixed(2) : n >= .1 ? n.toFixed(3) : n.toFixed(4));
let MODELS = [];
async function catalog() {
  try {
    const j = await api('/v1/models'); MODELS = j.data; if (j.counts.total) $('#mcount').textContent = j.counts.total.toLocaleString();
    const clean = (m) => !/uncensored|heretic|abliterat/i.test(m.id);
    const STAR = /claude-(sonnet|opus)|gpt-5|gemini-2.5|grok-4|deepseek|qwen3|gemma-4|kimi|llama|gpt-oss|glm|mistral/i, pick = (tier, n) => MODELS.filter((m) => m.tier === tier && !/uncensored|heretic|abliterat|free|lora/i.test(m.id + m.name)).sort((a, b) => STAR.test(b.id) - STAR.test(a.id)).slice(0, n).map((m) => `<span>${esc(m.name)}</span>`).join('');
    $('#chips-private').innerHTML = pick('private', 12); $('#chips-anon').innerHTML = pick('anonymous', 12);
    const want = [/anthropic\/claude-opus-[\d.]+$/, /anthropic\/claude-sonnet-[\d.]+$/, /openai\/gpt-5[\d.]*$/, /google\/gemini-4-\w+$/, /x-ai\/grok-4[\d.]*$/, /^tee\/.*deepseek-v[\d.]+/, /^tee\/.*kimi-k[\d.]+/, /^tee\/.*gemma-4-31b/, /^tee\/.*glm-[\d.]+$/, /^tee\/.*gpt-oss-120b/];
    const items = want.map((re) => MODELS.filter((m) => re.test(m.id) && !/:batch|cyber/.test(m.id)).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0]).filter(Boolean).map((m) => `<span><b>${m.tier === 'private' ? 'ENCLAVE' : 'NO NAME'}</b>${esc(m.name)} · $${fmt(m.perMillion.input)}/M</span>`);
    $('#marquee').innerHTML = (items.join('') || '<span>every model, one API</span>').repeat(2);
    table();
  } catch { $('#marquee').innerHTML = '<span>every model, one API</span>'.repeat(10); }
}
function table() {
  const q = $('#pq').value.trim().toLowerCase(), star = /claude-(sonnet|opus)-[\d.]+$|openai\/gpt-5[\d.]*$|gemini-[\d.]+-(pro|flash)$|grok-4[\d.]*$|deepseek-v[\d.]+$|gemma-4-31b|kimi-k[\d.]+$|glm-[\d.]+$/;
  const pool = q ? MODELS.filter((m) => (m.id + ' ' + m.name).toLowerCase().includes(q)) : [...MODELS].filter((m) => !/uncensored|heretic/i.test(m.id)).sort((a, b) => star.test(b.id) - star.test(a.id));
  const rows = pool.slice(0, 14);
  $('#ptable').innerHTML = '<div class="row head"><span>Model</span><span>Id</span><span>Tier</span><span>In / M</span><span>Out / M</span></div>' + rows.map((m) => `<div class="row"><span>${esc(m.name)}</span><span>${esc(m.id)}</span><span class="t ${m.tier}">${m.tier}</span><span>$${fmt(m.perMillion.input)}</span><span>$${fmt(m.perMillion.output)}</span></div>`).join('') + (rows.length ? '' : '<p class="mute">Nothing matches.</p>');
}
$('#pq').addEventListener('input', table);
let rtT; async function router() {
  const text = $('#rt-in').value; if (!text.trim()) return;
  try { const r = await api('/api/route', { body: { text } }); if (!r.model) { $('#rt-out').innerHTML = '<span class="mute">catalog loading</span>'; return; }
    $('#rt-out').innerHTML = `<span class="tierbadge ${r.model.tier}">${r.model.tier === 'private' ? '▥ Private · enclave' : 'Anonymous · no name'}</span><div class="mname">${esc(r.model.name)}</div><div class="why">Because ${esc(r.why)}.</div><div class="pr">${esc(r.model.id)} · $${fmt(r.model.perMillion.input)} in · $${fmt(r.model.perMillion.output)} out per million</div>`;
  } catch (e) { $('#rt-out').innerHTML = `<span class="mute">${esc(e.message)}</span>`; }
}
$('#rt-in').addEventListener('input', () => { clearTimeout(rtT); rtT = setTimeout(router, 350); });
async function roots() {
  try { const { roots: rs } = await api('/api/roots'); if (!rs.length) return;
    $('#roottag').textContent = '▥ last root ' + new Date(rs[0].at).toISOString().slice(11, 16) + ' UTC · ' + rs[0].root.slice(0, 10) + '…';
    $('#roots').innerHTML = rs.slice(0, 7).map((r) => `<li><span>${new Date(r.at).toISOString().slice(11, 16)}</span><span>${r.root}</span><span>${r.count}</span>${r.explorer ? `<a href="${esc(r.explorer)}" target="_blank" rel="noopener">tx ↗</a>` : '<span class="mute">sealing</span>'}</li>`).join('');
  } catch { /* quiet */ }
}
nav().then((c) => { if (c.proHold) { $('#prohold').textContent = Number(c.proHold).toLocaleString(); $('#promo').textContent = c.proMonthly; } });
catalog().then(router); roots(); setInterval(roots, 30000);
