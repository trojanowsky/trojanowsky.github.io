// UI: language, trail map, clock, terminal, command palette, 3D forest bootstrap.
const root = document.documentElement;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
window.__appOk = true;
const sections = $$('main .st');
const lang = () => (root.getAttribute('data-lang') === 'en' ? 'en' : 'pl');
const L = (pl, en) => (lang() === 'en' ? en : pl);
const store = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

const META = {
  pl: { title: 'Mikołaj Trojanowski – aplikacje, AI, strony, gry i animacje 3D', desc: 'Mikołaj Trojanowski, technik informatyk z Lublina i student Inżynierii Multimediów. Aplikacje mobilne (Android, Expo), narzędzia z Claude API, strony internetowe, gry w Roblox i animacje 3D. Portfolio jako spacer przez las w 3D.' },
  en: { title: 'Mikołaj Trojanowski – apps, AI, websites, games and 3D animation', desc: 'Mikołaj Trojanowski, IT technician from Lublin, Poland and Multimedia Engineering student. Mobile apps (Android, Expo), Claude API tools, websites, Roblox games and 3D animation. A portfolio as a walk through a 3D forest.' },
};

/* ---------- language ---------- */
function setLang(l, save) {
  root.setAttribute('data-lang', l); root.lang = l;
  document.title = META[l].title;
  const m = $('meta[name=description]'); if (m) m.content = META[l].desc;
  $$('[data-aria-' + l + ']').forEach((el) => el.setAttribute('aria-label', el.getAttribute('data-aria-' + l)));
  $$('[data-ph-' + l + ']').forEach((el) => { el.placeholder = el.getAttribute('data-ph-' + l); });
  $$('[data-alt-' + l + ']').forEach((el) => { el.alt = el.getAttribute('data-alt-' + l); });
  $$('#rail a').forEach((a, i) => { a.querySelector('span').textContent = sections[i].dataset[l]; });
  if (save) store('lang', l);
  tickUI(true);
}
$('#lang').addEventListener('click', () => setLang(lang() === 'en' ? 'pl' : 'en', true));

/* ---------- trail map ---------- */
const rail = $('#rail');
sections.forEach((s) => {
  const li = document.createElement('li'); const a = document.createElement('a');
  a.href = '#' + s.id; a.innerHTML = '<i aria-hidden="true"></i><span></span>';
  a.querySelector('span').textContent = s.dataset[lang()];
  li.append(a); rail.append(li);
});
const railLinks = $$('#rail a');

/* ---------- scroll position → section, clock ---------- */
let tops = [], vh = innerHeight;
function measure() { vh = innerHeight; tops = sections.map((s) => s.getBoundingClientRect().top + scrollY); }
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const times = sections.map((s) => toMin(s.dataset.time || '12:00'));
let lastIdx = -1, ticking = false;
function tickUI(force) {
  const y = scrollY + vh * 0.5; let u = 0;
  const mob = innerWidth / innerHeight < 0.85 || innerWidth < 720, A = mob ? 0.85 : 0.75, B = mob ? 0.05 : 0.15; // same as the 3D camera
  for (let k = 1; k < sections.length; k++) { const x = Math.max(0, Math.min(1, (y - (tops[k] - vh * A)) / (vh * (A + B)))); u += x * x * (3 - 2 * x); }
  const i = Math.min(sections.length - 1, Math.floor(u)), f = u - i;
  const mins = i >= sections.length - 1 ? times[i] : times[i] + (times[i + 1] - times[i]) * f;
  const hh = Math.floor(mins / 60) % 24, mm = Math.floor(mins % 60);
  $('#clock').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  const cur = Math.round(u);
  if (cur !== lastIdx || force) {
    lastIdx = cur;
    railLinks.forEach((a, k) => { a.classList.toggle('on', k === cur); a.classList.toggle('done', k < cur); if (k === cur) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current'); });
    $('#crumb').textContent = sections[cur].dataset.file;
  }
  ticking = false;
}
addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => tickUI()); } }, { passive: true });
addEventListener('resize', () => { measure(); tickUI(true); });
if ('ResizeObserver' in window) new ResizeObserver(() => { measure(); tickUI(); }).observe(document.body);
measure();

/* ---------- reveal panels ---------- */
if ('IntersectionObserver' in window && !reduce) {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.08 });
  $$('.win').forEach((w) => io.observe(w));
} else $$('.win').forEach((w) => w.classList.add('in'));

/* ---------- copy e-mail ---------- */
const toast = $('#toast'); let tt;
function say(msg) { toast.textContent = msg; toast.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => toast.classList.remove('show'), 1900); }
function copyMail(mail = 'trojanowskyyyy@gmail.com') {
  if (navigator.clipboard) navigator.clipboard.writeText(mail).then(() => say(L('Skopiowano e-mail', 'E-mail copied')), () => { location.href = 'mailto:' + mail; });
  else location.href = 'mailto:' + mail;
}
$$('[data-copy]').forEach((b) => b.addEventListener('click', () => copyMail(b.dataset.copy)));

/* ---------- navigation helper ---------- */
function go(id) {
  const el = document.getElementById(id); if (!el) return false;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  history.replaceState(null, '', '#' + id);
  const h = headOf(el); if (h) setTimeout(() => h.focus({ preventScroll: true }), reduce ? 0 : 600);
  return true;
}
const headOf = (s) => s.querySelector('h1, h2');
const titleOf = (s, l) => { const h = headOf(s); if (!h) return ''; const sp = h.querySelector('.l-' + l); return (sp ? sp.textContent : Array.from(h.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')).trim(); };
const PLACES = sections.map((s) => ({ id: s.id, file: s.dataset.file, pl: s.dataset.pl, en: s.dataset.en, sec: s }));
sections.forEach((s) => { const h = headOf(s); if (h) h.setAttribute('tabindex', '-1'); });

/* ---------- 3D forest ---------- */
let world = null, starting = null;
const status = $('#status');
function webgl() { try { const c = document.createElement('canvas'); const g = c.getContext('webgl2', { failIfMajorPerformanceCaveat: true }); if (!g) return false; const x = g.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); return true; } catch (e) { return false; } }
function startForest() {
  if (world || starting) return starting;
  if (!webgl()) { root.classList.add('no3d'); return null; }
  status.textContent = L('ładowanie lasu…', 'loading the forest…');
  starting = import('./world/world.js')
    .then((m) => m.startWorld({
      canvas: $('#world'), sections: sections.filter((s) => !('stay' in s.dataset)), reduce, // data-stay: another panel at the same place, the camera stays
      onFirstFrame: () => root.classList.add('has3d'),
      onStatus: (s) => { status.textContent = s === 'ready' ? '' : L('ładowanie lasu…', 'loading the forest…'); },
      onTooSlow: () => { set3d(false, false); say(L('Las 3D wyłączony: ten komputer nie daje rady płynnie go wyświetlić.', 'The 3D forest is off: this device can’t render it smoothly.')); },
    }))
    .then((w) => { world = w; return w; })
    .catch((e) => { console.warn('[forest] off:', e); root.classList.add('no3d'); status.textContent = ''; });
  return starting;
}
function set3d(on, save = true) {
  root.classList.toggle('no3d', !on); if (save) store('3d', on ? 'on' : 'off');
  if (on) { if (world) world.setEnabled(true); else startForest(); } else if (world) world.setEnabled(false);
  measure(); tickUI(true);
}
$('#toggle3d').addEventListener('click', () => set3d(root.classList.contains('no3d')));
const updateToggle = () => { const off = root.classList.contains('no3d'); $('#toggle3d').innerHTML = off ? '<span class="l-pl">Włącz las 3D</span><span class="l-en">Turn on the 3D forest</span>' : '<span class="l-pl">Wyłącz las 3D</span><span class="l-en">Turn off the 3D forest</span>'; };
new MutationObserver(updateToggle).observe(root, { attributes: true, attributeFilter: ['class'] }); updateToggle();
if (!root.classList.contains('no3d')) {
  const boot = () => startForest();
  if (document.readyState === 'complete') setTimeout(boot, 30); else addEventListener('load', () => setTimeout(boot, 30), { once: true });
}

/* ---------- terminal ---------- */
const out = $('#termOut'), input = $('#termIn');
const hist = []; let hi = 0;
function line(html, cls) { const d = document.createElement('div'); if (cls) d.className = cls; d.innerHTML = html; out.append(d); out.scrollTop = out.scrollHeight; }
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const link = (id, text) => `<a href="#${id}" data-go="${id}">${esc(text)}</a>`;
const CMDS = {
  help: () => L(
    'polecenia: whoami · ls · cd &lt;miejsce&gt; · skills · kontakt · date · lang en · 3d off · clear\nskrót: Ctrl+K otwiera menu',
    'commands: whoami · ls · cd &lt;place&gt; · skills · contact · date · lang pl · 3d off · clear\nshortcut: Ctrl+K opens the menu'),
  whoami: () => L(
    'Mikołaj Trojanowski · technik informatyk (INF.02, INF.03) · student Inżynierii Multimediów (Politechnika Lubelska) · Lublin\nszukam pracy: junior IT / AI / Android',
    'Mikołaj Trojanowski · IT technician (INF.02, INF.03) · Multimedia Engineering student (Lublin University of Technology) · Lublin, Poland\nlooking for: a junior role in IT / AI / Android'),
  ls: () => PLACES.slice(1).map((p) => link(p.id, p.file.padEnd(22, ' ')) + ' ' + esc(p[lang()])).join('\n'),
  skills: () => L('Kotlin · Compose · Expo/React Native · React · TypeScript · Node.js · Python · Luau · Firebase · Supabase · Three.js · Claude API … ', 'Kotlin · Compose · Expo/React Native · React · TypeScript · Node.js · Python · Luau · Firebase · Supabase · Three.js · Claude API … ') + link('umiejetnosci', 'package.json'),
  kontakt: () => '<a href="mailto:trojanowskyyyy@gmail.com">trojanowskyyyy@gmail.com</a> · <a href="https://github.com/trojanowsky">github.com/trojanowsky</a>',
  date: () => L('na szlaku jest ', 'trail time: ') + $('#clock').textContent,
  clear: () => { out.textContent = ''; return null; },
  zatrudnij: () => L('świetny wybór. ', 'great choice. ') + CMDS.kontakt(),
};
CMDS.contact = CMDS.kontakt; CMDS.hire = CMDS.zatrudnij; CMDS.pomoc = CMDS.help; CMDS.projekty = CMDS.ls; CMDS.projects = CMDS.ls; CMDS.umiejetnosci = CMDS.skills;
function run(raw) {
  const cmd = raw.trim(); if (!cmd) return;
  line(esc(cmd), 'c'); hist.push(cmd); hi = hist.length;
  const [c, ...args] = cmd.split(/\s+/); const name = c.toLowerCase(), arg = (args[0] || '').toLowerCase();
  if (name === 'sudo') return line(L('nie potrzebujesz sudo, żeby napisać: ', 'no sudo needed to say hi: ') + CMDS.kontakt());
  if (name === 'cd' || name === 'open') {
    const p = PLACES.find((x) => x.id === arg || x.file.toLowerCase().startsWith(arg) || x.pl.toLowerCase().startsWith(arg) || x.en.toLowerCase().startsWith(arg));
    if (arg && p) { go(p.id); return line(L('idę do: ', 'walking to: ') + esc(p[lang()])); }
    return line(L('nie ma takiego miejsca. ', 'no such place. ') + 'ls', 'e');
  }
  if (name === 'lang') { const l = arg === 'en' || arg === 'pl' ? arg : (lang() === 'en' ? 'pl' : 'en'); setLang(l, true); return line(l === 'en' ? 'language: English' : 'język: polski'); }
  if (name === '3d') { set3d(arg !== 'off'); return line(arg === 'off' ? L('las wyłączony', 'forest off') : L('las włączony', 'forest on')); }
  const f = CMDS[name];
  if (!f) return line(esc(name) + L(': nie znaleziono polecenia. wpisz help', ': command not found. type help'), 'e');
  const r = f(args); if (r) line(r);
}
$('#termForm').addEventListener('submit', (e) => { e.preventDefault(); run(input.value); input.value = ''; });
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' && hi > 0) { input.value = hist[--hi]; e.preventDefault(); }
  else if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; e.preventDefault(); }
  else if (e.key === 'Tab' && input.value) { const v = input.value.toLowerCase(), m = Object.keys(CMDS).find((k) => k.startsWith(v)); if (m && m !== v) { input.value = m; e.preventDefault(); } }
});
out.addEventListener('click', (e) => { const a = e.target.closest('[data-go]'); if (a) { e.preventDefault(); go(a.dataset.go); } });
// short intro: typed when motion is allowed
(async function intro() {
  const steps = ['whoami', 'ls'];
  for (const s of steps) {
    if (!reduce) {
      const d = document.createElement('div'); d.className = 'c'; d.setAttribute('aria-hidden', 'true'); out.append(d);
      for (let k = 1; k <= s.length; k++) { d.textContent = s.slice(0, k); await new Promise((r) => setTimeout(r, 70)); }
      d.remove();
    }
    line(esc(s), 'c'); line(CMDS[s]());
    await new Promise((r) => setTimeout(r, reduce ? 0 : 350));
  }
})();

/* ---------- command palette ---------- */
const pal = $('#pal'), palIn = $('#palIn'), palList = $('#palList');
let items = [], sel = 0;
function actions() {
  return [
    ...PLACES.map((p) => ({ k: '⌖', label: p[lang()] + ' — ' + titleOf(p.sec, lang()), hint: p.file, run: () => go(p.id) })),
    { k: '✉', label: L('Napisz e-mail', 'Send an e-mail'), hint: 'mailto', run: () => { location.href = 'mailto:trojanowskyyyy@gmail.com'; } },
    { k: '⧉', label: L('Kopiuj adres e-mail', 'Copy e-mail address'), hint: 'clipboard', run: () => copyMail() },
    { k: '↗', label: 'GitHub', hint: 'github.com/trojanowsky', run: () => { location.href = 'https://github.com/trojanowsky'; } },
    { k: '⇄', label: L('Switch to English', 'Przełącz na polski'), hint: 'lang', run: () => setLang(lang() === 'en' ? 'pl' : 'en', true) },
    { k: '◐', label: root.classList.contains('no3d') ? L('Włącz las 3D', 'Turn on the 3D forest') : L('Wyłącz las 3D', 'Turn off the 3D forest'), hint: '3d', run: () => set3d(root.classList.contains('no3d')) },
  ];
}
function render() {
  const q = palIn.value.trim().toLowerCase();
  items = actions().filter((a) => !q || (a.label + ' ' + a.hint).toLowerCase().includes(q));
  sel = Math.min(sel, Math.max(0, items.length - 1));
  palList.innerHTML = '';
  items.forEach((a, i) => {
    const li = document.createElement('li'); li.id = 'pal-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', i === sel ? 'true' : 'false');
    li.innerHTML = `<span class="k" aria-hidden="true">${a.k}</span><span></span><small></small>`;
    li.children[1].textContent = a.label; li.children[2].textContent = a.hint;
    li.addEventListener('click', () => choose(i)); li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
    palList.append(li);
  });
  mark();
}
function mark() { $$('li', palList).forEach((li, i) => li.setAttribute('aria-selected', i === sel ? 'true' : 'false')); palIn.setAttribute('aria-activedescendant', items.length ? 'pal-' + sel : ''); const c = $('#pal-' + sel); if (c) c.scrollIntoView({ block: 'nearest' }); }
function choose(i) { const a = items[i]; if (!a) return; pal.close(); a.run(); }
function openPal() { if (pal.open) return; palIn.value = ''; sel = 0; render(); if (pal.showModal) pal.showModal(); else pal.setAttribute('open', ''); palIn.focus(); }
palIn.addEventListener('input', () => { sel = 0; render(); });
palIn.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { sel = (sel + 1) % Math.max(1, items.length); mark(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sel = (sel - 1 + items.length) % Math.max(1, items.length); mark(); e.preventDefault(); }
  else if (e.key === 'Enter') { choose(sel); e.preventDefault(); }
});
pal.addEventListener('click', (e) => { if (e.target === pal) pal.close(); });
$('#palBtn').addEventListener('click', openPal);
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); pal.open ? pal.close() : openPal(); }
  else if (e.key === '/' && !pal.open && !/input|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); openPal(); }
});

setLang(lang(), false);

/* ---------- screenshots: viewer ---------- */
{
  const lb = $('#lb'), img = $('#lbImg'), cap = $('#lbCap');
  let list = [], cur = 0;
  const show = (i) => {
    cur = (i + list.length) % list.length; const b = list[cur], t = b.querySelector('img'), l = lang();
    img.src = b.dataset.full; img.alt = t.alt;
    cap.textContent = b.getAttribute('data-cap-' + l) || t.alt;
    $('#lbT').textContent = b.closest('.shots').getAttribute('data-title-' + l) || '';
    $('#lbN').textContent = list.length > 1 ? (cur + 1) + ' / ' + list.length : '';
    $('#lbP').hidden = $('#lbNx').hidden = list.length < 2;
    const nx = list[(cur + 1) % list.length]; if (nx) { const p = new Image(); p.src = nx.dataset.full; }
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.shot'); if (!b) return;
    list = $$('.shot', b.closest('.shots')); show(list.indexOf(b));
    if (lb.showModal) lb.showModal(); else lb.setAttribute('open', '');
  });
  $('#lbP').addEventListener('click', () => show(cur - 1));
  $('#lbNx').addEventListener('click', () => show(cur + 1));
  $('#lbX').addEventListener('click', () => lb.close());
  lb.addEventListener('click', (e) => { if (e.target === lb || e.target.classList.contains('lb-stage')) lb.close(); });
  lb.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') show(cur - 1); else if (e.key === 'ArrowRight') show(cur + 1); });
  lb.addEventListener('close', () => { img.removeAttribute('src'); const b = list[cur]; if (b) b.focus(); });
  // swipe on phones
  let sx = null;
  lb.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
  lb.addEventListener('touchend', (e) => { if (sx === null) return; const dx = e.changedTouches[0].clientX - sx; sx = null; if (Math.abs(dx) > 50) show(cur + (dx < 0 ? 1 : -1)); });
}
