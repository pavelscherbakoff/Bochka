// Бочка — готов ли выдержанный дистиллят
'use strict';
const VERSION = 6;          // номер выпуска приложения
const DATA_VERSION = 1;     // номер версии структуры данных (см. CLAUDE.md)
const LS_KEY = 'bochka.v1'; // не менять: по другому ключу старые данные не найдутся
const M = window.Model;
const { SPIRITS, OAKS, CHARS, COLORS, FILLS } = M;

// ---------- Данные ----------
// Шаги миграции: MIGRATIONS[n](d) переводит данные версии n-1 в версию n. Выпущенные шаги не менять.
const MIGRATIONS = {};
let S, readOnly = false;
let loaded = 'ok'; // 'ok' | 'empty' — данных нет | 'unreadable' — прочитать не удалось (тогда предложим копию)

function load() {
  const raw = localStorage.getItem(LS_KEY);
  if (raw == null) { loaded = 'empty'; return {}; }
  try {
    const d = JSON.parse(raw);
    if (d && typeof d === 'object' && !Array.isArray(d)) return d;
  } catch (e) { /* ниже */ }
  try { localStorage.setItem(LS_KEY + '.unreadable', raw); } catch (e) { /* нет места */ }
  loaded = 'unreadable';
  return {};
}
function migrate(d) {
  const from = Number(d.dataVersion) || (Object.keys(d).length ? 1 : DATA_VERSION);
  if (from > DATA_VERSION) { readOnly = true; return d; }
  if (from < DATA_VERSION) {
    try { localStorage.setItem(LS_KEY + '.backup.' + from, JSON.stringify(d)); } catch (e) { /* нет места */ }
    for (let v = from + 1; v <= DATA_VERSION; v++) if (MIGRATIONS[v]) d = MIGRATIONS[v](d) || d;
  }
  d.dataVersion = DATA_VERSION;
  return d;
}
const SCORES = ['wood', 'sweet', 'harsh', 'bitter', 'like'];
function ensureState() {
  if (!Array.isArray(S.barrels)) S.barrels = [];
  S.barrels = S.barrels.filter(b => b && typeof b === 'object' && !Array.isArray(b));
  for (const b of S.barrels) {
    if (typeof b.id !== 'string' || !b.id) b.id = uid();
    if (!SPIRITS[b.spirit]) b.spirit = 'samogon';
    if (!CHARS[b.char]) b.char = 'medium';
    if (!OAKS[b.oak]) b.oak = M.OAK_DEFAULT; // бочки выпусков 1–3 — кавказский дуб
    for (const [k, d] of [['volume', 20], ['abv', 62], ['fill', 1]]) if (!Number.isFinite(b[k]) || b[k] <= 0) b[k] = d;
    if (typeof b.name !== 'string') b.name = '';
    if (typeof b.notes !== 'string') b.notes = '';
    if (b.dims != null && !(b.dims && typeof b.dims === 'object' && ['h', 'bilge', 'head'].every(k => Number.isFinite(b.dims[k]) && b.dims[k] > 0))) b.dims = null;
    if (!M.isoOk(b.start)) b.start = today();
    if (b.done != null && !M.isoOk(b.done)) b.done = null;
    if (!Array.isArray(b.tastings)) b.tastings = [];
    b.tastings = b.tastings.filter(t => t && typeof t === 'object' && M.isoOk(t.date));
    for (const t of b.tastings) {
      if (typeof t.id !== 'string' || !t.id) t.id = uid();
      for (const k of ['color', ...SCORES]) if (t[k] != null && !Number.isFinite(t[k])) t[k] = null;
    }
  }
}
function save() {
  if (readOnly) return;
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); }
  catch (e) { toast('Не удалось сохранить: память телефона заполнена'); }
  backupSoon();
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- Резервные копии (IndexedDB) — так же, как в «Корзинке» ----------
// После каждого изменения (через BK.delay после последнего) копия данных пишется в IndexedDB этого телефона:
// «latest» — последняя, «day-ГГГГ-ММ-ДД» — по одной на день (хранятся BK.days последних дней),
// «delete» — перед удалением бочки, «restore» — перед восстановлением, «found» — копия, найденная при запуске
// без данных. Пустые данные не пишутся, чтобы не затереть хорошую копию. Копии — это сырой текст bochka.v1:
// при восстановлении он кладётся в localStorage, и приложение перезапускается (load → migrate, как обычно).
// От очистки данных браузера копии не спасают: IndexedDB очищается вместе с localStorage.
const BK = { db: 'bochka-backup', store: 'copies', days: 7, delay: window.BOCHKA_BK_DELAY || 1500 };
let bkTimer = null, bkDb = null;
function bkOpen() {
  return bkDb = bkDb || new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('IndexedDB недоступна'));
    const q = indexedDB.open(BK.db, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(BK.store);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  }).catch(e => { bkDb = null; throw e; });
}
// fn(store) делает запросы; если вернёт запрос — его результат станет результатом транзакции
const bkTx = (mode, fn) => bkOpen().then(db => new Promise((res, rej) => {
  const tx = db.transaction(BK.store, mode);
  let out; const r = fn(tx.objectStore(BK.store));
  if (r) r.onsuccess = () => { out = r.result; };
  tx.oncomplete = () => res(out);
  tx.onerror = tx.onabort = () => rej(tx.error);
}));
const worthKeeping = d => !!(d && Array.isArray(d.barrels) && d.barrels.length);
const dayKey = t => { const d = new Date(t); return `day-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function backupSoon() { clearTimeout(bkTimer); bkTimer = setTimeout(backupNow, BK.delay); }
// Данные берутся в момент вызова (синхронно), запись идёт в фоне
function backupNow(kind) {
  clearTimeout(bkTimer); bkTimer = null;
  if (readOnly || !worthKeeping(S)) return Promise.resolve(false);
  const at = Date.now(), rec = { at, text: JSON.stringify(S), barrels: S.barrels.length,
    tastings: S.barrels.reduce((n, b) => n + (b.tastings || []).length, 0), dataVersion: S.dataVersion };
  return bkTx('readwrite', st => {
    if (typeof kind === 'string') { st.put({ ...rec, id: kind, kind }, kind); return; }
    st.put({ ...rec, id: 'latest', kind: 'latest' }, 'latest');
    st.put({ ...rec, id: dayKey(at), kind: 'day' }, dayKey(at));
    const keys = st.getAllKeys();
    keys.onsuccess = () => keys.result.filter(k => String(k).startsWith('day-')).sort().reverse().slice(BK.days).forEach(k => st.delete(k));
  }).then(() => { fillBackups(); return true; }).catch(() => false);
}
const bkList = () => bkTx('readonly', st => st.getAll()).then(l => (l || []).sort((a, b) => b.at - a.at || (b.kind === 'latest') - (a.kind === 'latest')));
// Свернули или закрыли приложение — не ждём паузы, пишем сразу
document.addEventListener('visibilitychange', () => { if (document.hidden && bkTimer) backupNow(); });
addEventListener('pagehide', () => { if (bkTimer) backupNow(); });
const BK_NAMES = { latest: 'Последнее изменение', delete: 'Перед удалением бочки', restore: 'Перед восстановлением копии', found: 'Найдена при запуске' };
const bkName = c => BK_NAMES[c.kind] || (dayKey(Date.now()) === c.id ? 'Сегодня' : 'Конец дня');
const bkWhen = t => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const bkWhat = c => `${c.barrels} ${plural(c.barrels, 'бочка', 'бочки', 'бочек')}, ${c.tastings || 0} ${plural(c.tastings || 0, 'дегустация', 'дегустации', 'дегустаций')}`;
// Список копий на экране «Резервные копии»: дописывается после отрисовки, чтобы не ждать IndexedDB
function fillBackups() {
  if (!$('#bklist')) return;
  bkList().then(list => {
    const el = $('#bklist'); if (!el) return;
    el.innerHTML = list.length ? list.map(c => `<li><div><b>${esc(bkName(c))}</b><small>${esc(bkWhen(c.at))} · ${esc(bkWhat(c))}</small></div>
      <button class="btn" data-bkrestore="${esc(c.id)}" data-ask="1">Восстановить</button></li>`).join('')
      : '<li class="meta">Копий пока нет: первая появится после первого изменения.</li>';
  }).catch(() => { const el = $('#bklist'); if (el) el.innerHTML = '<li class="meta">В этом браузере копии недоступны.</li>'; });
}
async function restoreCopy(id, ask) {
  const c = (await bkList()).find(x => x.id === id);
  if (!c) return toast('Копия не найдена');
  if (ask && !confirm(`Заменить данные копией от ${bkWhen(c.at)} (${bkWhat(c)})? Текущие данные сохранятся в копию «Перед восстановлением копии».`)) return;
  if (id !== 'restore') await backupNow('restore');
  try { localStorage.setItem(LS_KEY, c.text); } catch (e) { return toast('Не удалось восстановить: ' + e.message); }
  location.reload();
}
// Запуск без данных (или с нечитаемыми), а копия есть — предложить восстановить
async function offerBackup() {
  if (loaded === 'ok' || worthKeeping(S)) return;
  const c = (await bkList().catch(() => [])).find(x => x.kind !== 'found');
  if (!c) return;
  // копия откладывается отдельно: если отказаться, новые изменения её не затрут
  await bkTx('readwrite', st => { st.put({ ...c, id: 'found', kind: 'found' }, 'found'); });
  const d = $('#dlg');
  if (d.open) return;
  d.innerHTML = `<div class="dlg">
  <h3 tabindex="-1" autofocus>Найдена резервная копия</h3>
  <p>${loaded === 'unreadable' ? 'Данные приложения не удалось прочитать.' : 'В приложении нет данных.'} На этом телефоне есть копия от ${esc(bkWhen(c.at))}: ${esc(bkWhat(c))}.</p>
  <div class="row two">
    <button class="btn" id="dlg-close">Не нужно</button>
    <button class="btn primary" data-bkrestore="found">Восстановить</button>
  </div>
  <p class="meta">Копию можно восстановить и потом: «Резервные копии» внизу главного экрана.</p></div>`;
  d.showModal();
}

// ---------- Помощники ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function today() {
  if (window.BOCHKA_TODAY) return window.BOCHKA_TODAY; // тесты подставляют дату
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
let toastTimer;
function toast(text) {
  const t = $('#toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const fmtNum = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toString().replace('.', ',');
const fmtDate = s => new Date(s + 'T00:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtShort = s => new Date(s + 'T00:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
// Реальный срок: «12 дней», «3 мес 5 дн», «1 год 2 мес»
function fmtAge(d) {
  if (d < 31) return `${d} ${plural(d, 'день', 'дня', 'дней')}`;
  const mAll = Math.floor(d / M.MONTH), y = Math.floor(mAll / 12), m = mAll % 12, dd = Math.round(d - mAll * M.MONTH);
  if (y) return `${y} ${plural(y, 'год', 'года', 'лет')}${m ? ` ${m} мес` : ''}`;
  return `${m} мес${dd ? ` ${dd} дн` : ''}`;
}
// Эквивалентная выдержка в месяцах: «4,3 мес», «1,5 года», «3 года»
function fmtEq(m) {
  if (m < 12) return `${fmtNum(m)} мес`;
  const y = Math.round(m / 12 * 10) / 10;
  return Number.isInteger(y) ? `${y} ${plural(y, 'год', 'года', 'лет')}` : `${fmtNum(y)} года`;
}
const barrel = id => S.barrels.find(b => b.id === id);
const fillName = n => (!Number.isFinite(n) || n < 1 ? '1-я' : n >= FILLS.length ? `${FILLS.length}-я и дальше` : `${n}-я`);
const swatch = c => `<i class="sw" style="background:${COLORS[Math.max(0, Math.min(COLORS.length - 1, Math.round(c)))].hex}"></i>`;

// ---------- Экраны ----------
// Адреса: #/ — список, #/backups — резервные копии, #/new — новая бочка, #/b/<id> — бочка, #/b/<id>/edit, #/b/<id>/taste
function route() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  if (h[0] === 'new') return { view: 'edit' };
  if (h[0] === 'backups') return { view: 'backups' };
  if (h[0] === 'b' && barrel(h[1])) return { view: h[2] === 'edit' ? 'edit' : h[2] === 'taste' ? 'taste' : 'barrel', b: barrel(h[1]) };
  return { view: 'home' };
}
// Переходы внутри приложения кладутся в историю браузера: системная кнопка «назад» работает как ← в шапке
const go = hash => { if (location.hash !== hash) history.pushState({ app: 1 }, '', hash); render(); };
// Уйти с формы (или удалённой бочки) на hash: шагом назад по истории, если пришли из приложения
function leave(hash) {
  if (history.state && history.state.app) return history.back();
  history.replaceState(null, '', hash);
  render();
}
function back() {
  const r = route();
  if (r.view === 'home') return;
  if (history.state && history.state.app) return history.back(); // вернёмся туда, откуда пришли (popstate)
  history.replaceState(null, '', r.b && r.view !== 'barrel' ? `#/b/${r.b.id}` : '#/');
  render();
}

function render() {
  const r = route();
  document.body.dataset.view = r.view;
  $('#back').hidden = r.view === 'home';
  $('#title').textContent = r.view === 'home' ? 'Бочка' : r.view === 'backups' ? 'Резервные копии' : r.view === 'edit' ? (r.b ? 'Параметры бочки' : 'Новая бочка')
    : r.view === 'taste' ? 'Дегустация' : r.b.name || 'Бочка';
  $('#main').innerHTML = (readOnly ? '<div class="card warn">Эти данные сохранены более новой версией. Обновите страницу, чтобы открыть новую версию. Пока ничего не сохраняется.</div>' : '')
    + (r.view === 'home' ? homeView() : r.view === 'backups' ? backupsView() : r.view === 'edit' ? editView(r.b) : r.view === 'taste' ? tasteView(r.b) : barrelView(r.b));
  window.scrollTo(0, 0);
  fillBackups();
}

function backupsView() {
  const n = S.barrels.length, t = S.barrels.reduce((k, b) => k + b.tastings.length, 0);
  return `
    <section class="card">
      <p class="meta first">Сейчас: ${n} ${plural(n, 'бочка', 'бочки', 'бочек')}, ${t} ${plural(t, 'дегустация', 'дегустации', 'дегустаций')}.
        Всё хранится в памяти этого телефона.</p>
      <p class="meta">Копия делается сама после каждого изменения и хранится на этом телефоне: последняя и по одной
        за каждый из 7 последних дней, а также перед удалением бочки. Если при открытии данных нет или их не удалось
        прочитать, приложение само предложит восстановить копию. Копии спасают от ошибок и случайного удаления,
        но пропадут вместе с данными, если очистить данные браузера или удалить приложение.</p>
    </section>
    <section class="card"><h2>Копии</h2><ul class="bklist" id="bklist"><li class="meta">Загрузка…</li></ul></section>
    <p class="meta ver">Версия приложения: ${VERSION}</p>`;
}

// Полоса готовности: зоны «рано / пробовать / готово / поздно / переэкстракт», отметка — сейчас
function progressBar(b, f) {
  const sp = SPIRITS[b.spirit], max = sp.over * 1.25, pc = x => (Math.min(x, max) / max * 100).toFixed(1);
  return `<div class="bar" role="img" aria-label="Готовность ${Math.round(f.p * 100)}%">
    <span class="z soon" style="left:${pc(sp.start)}%;width:${pc(sp.ready[0] - sp.start)}%"></span>
    <span class="z ready" style="left:${pc(sp.ready[0])}%;width:${pc(sp.ready[1] - sp.ready[0])}%"></span>
    <span class="z late" style="left:${pc(sp.ready[1])}%;width:${pc(sp.over - sp.ready[1])}%"></span>
    <span class="z over" style="left:${pc(sp.over)}%;right:0"></span>
    <span class="now" style="left:${pc(f.p)}%"></span></div>`;
}

function homeView() {
  const t = today();
  const card = b => {
    const f = M.forecast(b, t), v = M.verdict(b, t);
    return `<button class="barrel" data-open="${b.id}">
      <span class="head"><b>${esc(b.name || 'Бочка')}</b><span class="tag ${v.tone}">${v.title}</span></span>
      <span class="sub">${SPIRITS[b.spirit].name} · ${fmtNum(b.volume)} л · ${fmtAge(f.age)}</span>
      ${b.done ? '' : progressBar(b, f)}
      <span class="sub">${swatch(f.color)} ≈ ${fmtEq(f.te)} в бочке 200 л · готовность ${Math.round(f.p * 100)}%</span>
    </button>`;
  };
  const act = S.barrels.filter(b => !b.done), done = S.barrels.filter(b => b.done);
  return `
    ${act.length ? act.map(card).join('') : `<section class="card intro">
      <h2>Готов ли дистиллят в бочке?</h2>
      <p>Добавьте бочку: объём, обжиг, которая по счёту заливка и крепость заливки.
      Приложение посчитает, когда начинать пробовать и когда наступит окно готовности, а по вашим
      дегустациям (цвет на глаз и вкус) уточнит прогноз и скажет: рано, готово или пора снимать.</p></section>`}
    <button class="btn primary wide big" id="new">+ Новая бочка</button>
    ${done.length ? `<section class="card"><h2>Разлитые</h2><div class="done-list">${done.map(card).join('')}</div></section>` : ''}
    <button class="btn wide" id="backups">Резервные копии</button>`;
}

function barrelView(b) {
  const t = today(), f = M.forecast(b, t), v = M.verdict(b, t), next = M.nextTaste(b, t), sp = SPIRITS[b.spirit];
  const ts = [...b.tastings].sort((x, y) => (x.date < y.date ? 1 : -1));
  const fac = M.factors(b);
  const row = (k, val) => `<li><span>${k}</span><b>${val}</b></li>`;
  const dateRow = (k, d, cls = '') => `<li class="${cls}${d <= t ? ' past' : ''}"><span>${k}</span><b>${fmtDate(d)}</b></li>`;
  const scores = x => [['wood', 'Дерево'], ['sweet', 'Ваниль'], ['harsh', 'Резкость'], ['bitter', 'Горечь'], ['like', 'Нравится']]
    .filter(([k]) => Number.isFinite(x[k])).map(([k, n]) => `<span>${n} <b>${x[k]}</b></span>`).join('');
  return `
    <section class="card verdict ${v.tone}">
      <div class="vt">${v.title}</div>
      <p>${v.text}</p>
      <p class="meta">${v.source === 'taste' ? 'Вывод по последней дегустации' : v.source === 'model' ? 'Вывод по расчёту' : `Разлито ${fmtDate(b.done)}`}</p>
      ${next ? `<p class="next">Следующая проба: <b>${next === t ? 'сегодня' : fmtDate(next)}</b></p>` : ''}
    </section>
    ${b.done ? '' : '<button class="btn primary wide big" id="taste">Записать дегустацию</button>'}
    <section class="card">
      <h2>Выдержка</h2>
      ${progressBar(b, f)}
      <ul class="kv">
        ${row('В бочке', `${fmtAge(f.age)} (с ${fmtDate(b.start)})`)}
        ${row('Как в бочке 200 л', `≈ ${fmtEq(f.te)} · готовность ${Math.round(f.p * 100)}%`)}
        ${row('Ожидаемый цвет', `${swatch(f.color)} ${COLORS[Math.min(COLORS.length - 1, Math.round(f.color))].name}`)}
        ${row('Испарилось', `≈ ${fmtNum(b.volume - f.liters)} л (≈ ${fmtNum(f.lossYear * 100)}% в год)`)}
      </ul>
      ${f.calibrated ? `<p class="meta">Скорость уточнена по цвету на глаз (${f.calibrated} ${plural(f.calibrated, 'проба', 'пробы', 'проб')}): ×${fmtNum(f.k, 2)} к расчёту.</p>` : ''}
    </section>
    <section class="card">
      <h2>Прогноз</h2>
      <ul class="kv dates">
        ${dateRow('Начать пробовать', f.dates.start)}
        ${dateRow('Окно готовности с', f.dates.ready, 'ready')}
        ${dateRow('Лучше всего', f.dates.best, 'ready')}
        ${dateRow('Окно готовности до', f.dates.readyEnd, 'ready')}
        ${dateRow('Риск переэкстракта после', f.dates.over, 'over')}
      </ul>
      <p class="meta">Один день в этой бочке ≈ ${fmtNum(f.rate, 2)} дня в эталонной (200 л, новая, средний обжиг, 62%).
        ${sp.name}: в эталонной бочке готов за ${fmtEq(f.target)}. Прогноз приблизительный: решает вкус.</p>
    </section>
    <section class="card">
      <h2>Дегустации</h2>
      ${ts.length ? `<ul class="tastes">${ts.map(x => `<li>
        <div class="th"><b>${fmtDate(x.date)}</b> <span class="meta">${fmtAge(Math.max(0, M.days(b.start, x.date)))}</span>
          <button class="icon-btn small" data-deltaste="${x.id}" aria-label="Удалить дегустацию">✕</button></div>
        <div class="ts">${Number.isFinite(x.color) ? `<span>${swatch(x.color)} ${COLORS[x.color].name}</span>` : ''}${scores(x)}
          ${Number.isFinite(x.abv) ? `<span>${fmtNum(x.abv)}%</span>` : ''}${Number.isFinite(x.liters) ? `<span>${fmtNum(x.liters)} л</span>` : ''}</div>
        ${x.note ? `<div class="note">${esc(x.note)}</div>` : ''}</li>`).join('')}</ul>`
        : '<p class="meta">Пока нет. Отливайте немного из бочки, оцените цвет на белом фоне и вкус — так прогноз станет точнее.</p>'}
    </section>
    <section class="card">
      <h2>Параметры</h2>
      <ul class="kv">
        ${row('Что', sp.name)}
        ${row('Объём', `${fmtNum(b.volume)} л`)}
        ${row(b.dims ? `Дерево на литр (по размерам ${fmtNum(b.dims.h)} × ${fmtNum(b.dims.bilge)} × ${fmtNum(b.dims.head)} см)` : 'Дерево на литр',
          `${Math.round(M.contact(b).sv)} см² · ×${fmtNum(fac.volume, 2)}`)}
        ${row('Дуб', `${OAKS[b.oak].name} · ×${fmtNum(fac.oak, 2)}`)}
        ${row('Обжиг', `${CHARS[b.char].name} · ×${fmtNum(fac.char, 2)}`)}
        ${row('Заливка', `${fillName(b.fill)} · ×${fmtNum(fac.fill, 2)}`)}
        ${row('Крепость заливки', `${fmtNum(b.abv)}% · ×${fmtNum(fac.abv, 2)}`)}
      </ul>
      ${b.notes ? `<p class="note">${esc(b.notes)}</p>` : ''}
      <div class="row two">
        <button class="btn" id="edit">Изменить</button>
        <button class="btn" id="done">${b.done ? 'Вернуть в бочку' : 'Разлить'}</button>
      </div>
      <button class="btn danger wide" id="delete">Удалить бочку</button>
    </section>
    ${howCard()}`;
}

function howCard() {
  return `<details class="card how"><summary>Как считается</summary>
    <p>Прогноз — по пяти параметрам бочки. За эталон взята бочка 200 л из американского дуба, новая, средний обжиг,
      заливка 62%: в ней самогон готов за 1 год, виски — за 3 года.</p>
    <p><b>1. Объём → площадь дерева.</b> Скорость пропорциональна площади соприкосновения дистиллята с дубом
      на литр. У бочки 200 л это ≈ ${Math.round(M.REF_SV)} см²/л. Если указаны размеры бочки, площадь считается по ним
      (боковина с выпуклостью и два дна, изнутри — минус толщина клёпки). Если нет — форма берётся как у бочки 200 л:
      20 л ≈ 191 см²/л (×2,15), 5 л ≈ 304 см²/л (×3,4).</p>
    <p><b>2. Дуб.</b> Кавказский ×2,4, французский ×1,3, американский ×1: в европейском дубе в разы больше танинов,
      цвет и вкус он отдаёт быстрее. Кавказский подогнан по реальной бочке (виски на 20 л готов за ≈ 7,4 мес),
      французский — оценка.</p>
    <p><b>3. Обжиг.</b> Сильный ×1,2, средний ×1, слабый ×0,8.</p>
    <p><b>4. Заливка.</b> Каждая следующая отдаёт меньше: 1-я ×1, 2-я ×0,6, 3-я ×0,45, 4-я ×0,35, дальше ×0,25.</p>
    <p><b>5. Крепость.</b> Крепкий дистиллят (≈ 60–65%) быстрее берёт цвет и вкус из дуба, слабый — медленнее.</p>
    <p><b>Цвет.</b> Цвет набирается быстро в начале и всё медленнее потом (модель Пелега). Оценки цвета на глаз
      уточняют скорость именно вашей бочки.</p>
    <p><b>Вкус решает.</b> Горечь и вяжущие танины — переэкстракт, пора снимать. Мягко, дерево и ваниль на месте,
      а нравится на 4–5 — готово. Резкий спирт и мало дерева — рано.</p>
    <p class="meta">Коэффициенты взяты из исследований выдержки бренди и виски и опыта домашних дистилляторов;
      для конкретной бочки они приблизительные.</p></details>`;
}

// Кнопки-переключатели: группа .seg[data-name] с кнопками [data-v], выбранная — .on
function seg(name, opts, cur, cls = '') {
  return `<div class="seg ${cls}" data-name="${name}" role="radiogroup">${opts.map(([v, label]) =>
    `<button type="button" data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}" role="radio" aria-checked="${String(v) === String(cur)}">${label}</button>`).join('')}</div>`;
}
const segVal = name => { const b = $(`.seg[data-name="${name}"] .on`); return b ? b.dataset.v : null; };

function editView(b) {
  const x = b || { name: '', spirit: 'samogon', volume: 20, oak: M.OAK_DEFAULT, fill: 1, char: 'medium', abv: 62, start: today(), notes: '' };
  const n = S.barrels.length + 1;
  return `
    <form class="card form" id="barrel-form" autocomplete="off">
      <label>Название<input name="name" value="${esc(x.name)}" placeholder="Бочка ${n}" maxlength="60"></label>
      <div class="fld"><span>Что выдерживаете</span>
        ${seg('spirit', Object.entries(SPIRITS).map(([k, s]) => [k, s.name]), x.spirit)}
        <p class="meta" id="spirit-hint">${SPIRITS[x.spirit].hint}</p></div>
      <label>1. Объём бочки, л<input name="volume" type="number" inputmode="decimal" min="0.5" max="1000" step="0.5" value="${x.volume}" required></label>
      <details class="dims" ${x.dims ? 'open' : ''}><summary>Размеры бочки — площадь дерева точнее</summary><div class="dims-body">
        <p class="meta">Снаружи, в сантиметрах. Толщину клёпки видно на торце; не знаете — оставьте пустой.</p>
        <div class="three-col">
          <label>Высота<input name="dh" type="number" inputmode="decimal" min="5" max="300" step="0.5" value="${x.dims ? x.dims.h : ''}"></label>
          <label>Ø в середине<input name="dbilge" type="number" inputmode="decimal" min="5" max="200" step="0.5" value="${x.dims ? x.dims.bilge : ''}"></label>
          <label>Ø дна<input name="dhead" type="number" inputmode="decimal" min="5" max="200" step="0.5" value="${x.dims ? x.dims.head : ''}"></label>
        </div>
        <label>Толщина клёпки, см<input name="dstave" type="number" inputmode="decimal" min="0.3" max="6" step="0.1" value="${x.dims && x.dims.stave != null ? x.dims.stave : ''}" placeholder="≈ ${fmtNum(M.staveFor(x.volume))} — по объёму"></label>
      </div></details>
      <p class="meta contact" id="contact-info">${contactInfo(x)}</p>
      <div class="fld"><span>2. Дуб</span>${seg('oak', Object.entries(OAKS).map(([k, o]) => [k, o.name]), x.oak)}
        <p class="meta" id="oak-hint">${OAKS[x.oak].hint}</p></div>
      <div class="fld"><span>3. Обжиг</span>${seg('char', Object.entries(CHARS).map(([k, c]) => [k, c.name]), x.char)}</div>
      <div class="fld"><span>4. Которая по счёту заливка в эту бочку</span>
        ${seg('fill', FILLS.map((_, i) => [i + 1, i + 1 === FILLS.length ? `${i + 1}+` : String(i + 1)]), Math.min(FILLS.length, Math.max(1, Math.round(x.fill) || 1)))}</div>
      <label>5. Крепость заливки, %<input name="abv" type="number" inputmode="decimal" min="30" max="96" step="0.5" value="${x.abv}" required></label>
      <label>Дата заливки<input name="start" type="date" value="${x.start}" max="${today()}" required></label>
      <p class="meta">Дальше прогноз уточняется по дегустациям: цвету на глаз и вкусу.</p>
      <label>Заметки<textarea name="notes" rows="2" maxlength="500" placeholder="Сырьё, бочка, где куплена…">${esc(x.notes)}</textarea></label>
      <button class="btn primary wide big" type="submit">${b ? 'Сохранить' : 'Залить в бочку'}</button>
    </form>`;
}
// Размеры из формы: null — не заданы, false — заданы не все, иначе { h, bilge, head, stave? }
function formDims(fm) {
  const n = k => { const s = fm.elements[k].value.trim().replace(',', '.'); return s === '' ? null : Number(s); };
  const d = { h: n('dh'), bilge: n('dbilge'), head: n('dhead') }, st = n('dstave');
  const filled = Object.values(d).filter(x => x != null).length;
  if (!filled) return null;
  if (filled < 3) return false;
  if (st != null) d.stave = st;
  return d;
}
// Строка под объёмом: площадь дерева на литр и во сколько раз быстрее бочки 200 л
function contactInfo(x) {
  const c = M.contact(x);
  let s = `Дерево: ${Math.round(c.sv)} см² на литр (у бочки 200 л — ${Math.round(M.REF_SV)}) → в ${fmtNum(c.factor, 2)} раза ${c.factor >= 1 ? 'быстрее' : 'медленнее'}.`;
  if (c.measured) {
    s += ` Объём по размерам ≈ ${fmtNum(c.liters, c.liters < 20 ? 1 : 0)} л.`;
    if (Math.abs(c.liters / x.volume - 1) > 0.25) s += ' Сильно отличается от объёма бочки — проверьте размеры.';
  }
  return s;
}
function saveBarrel(b) {
  const fm = $('#barrel-form'), v = k => fm.elements[k].value.trim();
  if (!fm.reportValidity()) return;
  const dims = formDims(fm);
  if (dims === false) return toast('Заполните высоту и оба диаметра или оставьте размеры пустыми');
  if (dims && !M.geometry({ ...dims, stave: dims.stave ?? M.staveFor(Number(v('volume'))) })) return toast('Размеры не сходятся: диаметр в середине должен быть не меньше диаметра дна');
  const data = {
    name: v('name') || `Бочка ${S.barrels.length + (b ? 0 : 1)}`,
    spirit: segVal('spirit'), volume: Number(v('volume')), dims, oak: segVal('oak'), char: segVal('char'), fill: Number(segVal('fill')),
    abv: Number(v('abv')), start: v('start'), notes: v('notes'),
  };
  if (b) { Object.assign(b, data); save(); return leave(`#/b/${b.id}`); }
  b = { id: uid(), ...data, done: null, tastings: [] };
  S.barrels.unshift(b);
  save();
  history.replaceState(history.state, '', `#/b/${b.id}`); // форма новой бочки заменяется самой бочкой
  render();
}

function tasteView(b) {
  const sc = (name, label, hint, lo = 0) => `<div class="fld"><span>${label} <small>${hint}</small></span>
    ${seg(name, Array.from({ length: 6 - lo }, (_, i) => [i + lo, String(i + lo)]), '', 'nums')}</div>`;
  return `
    <form class="card form" id="taste-form" autocomplete="off">
      <label>Дата<input name="date" type="date" value="${today()}" min="${b.start}" max="${today()}" required></label>
      <div class="fld"><span>Цвет <small>в прозрачном стакане на белом фоне</small></span>
        <div class="seg colors" data-name="color" role="radiogroup">${COLORS.map((c, i) =>
          `<button type="button" data-v="${i}" role="radio" aria-checked="false" aria-label="${c.name}"><i style="background:${c.hex}"></i></button>`).join('')}</div>
        <p class="meta" id="color-name">Не выбран</p></div>
      ${sc('wood', 'Дерево, дуб', '0 — нет, 5 — очень много')}
      ${sc('sweet', 'Ваниль, карамель, сухофрукты', '0 — нет, 5 — ярко')}
      ${sc('harsh', 'Резкость спирта, сивушность', '0 — мягко, 5 — обжигает')}
      ${sc('bitter', 'Горечь, вяжет язык', '0 — нет, 5 — сильно')}
      ${sc('like', 'Нравится', '1 — нет, 5 — очень', 1)}
      <div class="two-col">
        <label>Крепость, % <small>если мерили</small><input name="abv" type="number" inputmode="decimal" min="20" max="96" step="0.1"></label>
        <label>Осталось, л <small>если мерили</small><input name="liters" type="number" inputmode="decimal" min="0" max="1000" step="0.1"></label>
      </div>
      <label>Заметка<textarea name="note" rows="2" maxlength="500" placeholder="Аромат, послевкусие…"></textarea></label>
      <button class="btn primary wide big" type="submit">Сохранить дегустацию</button>
      <p class="meta">Можно заполнить не всё: хватит цвета или одной оценки.</p>
    </form>`;
}
function saveTaste(b) {
  const fm = $('#taste-form');
  if (!fm.reportValidity()) return;
  const n = k => { const s = fm.elements[k].value.trim().replace(',', '.'); return s === '' ? null : Number(s); };
  const sv = k => { const s = segVal(k); return s == null ? null : Number(s); };
  const t = { id: uid(), date: fm.elements.date.value, color: sv('color') };
  for (const k of SCORES) t[k] = sv(k);
  t.abv = n('abv'); t.liters = n('liters');
  t.note = fm.elements.note.value.trim();
  if (t.color == null && SCORES.every(k => t[k] == null) && !t.note && t.abv == null && t.liters == null) return toast('Отметьте хотя бы цвет или одну оценку');
  b.tastings.push(t);
  save();
  leave(`#/b/${b.id}`);
  const v = M.verdict(b, today());
  toast(`${v.title}${v.source === 'taste' ? ' — по вкусу' : ''}`);
}

// ---------- События ----------
document.addEventListener('click', e => {
  const btn = e.target.closest('button'); if (!btn || btn.disabled) return;
  const r = route();
  const segEl = btn.closest('.seg');
  if (segEl) {
    const was = btn.classList.contains('on');
    segEl.querySelectorAll('button').forEach(x => { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
    // в дегустации выбор можно снять повторным нажатием; в параметрах бочки что-то всегда выбрано
    if (!(was && r.view === 'taste')) { btn.classList.add('on'); btn.setAttribute('aria-checked', 'true'); }
    if (segEl.dataset.name === 'color') { const on = segEl.querySelector('.on'); $('#color-name').textContent = on ? COLORS[on.dataset.v].name : 'Не выбран'; }
    if (segEl.dataset.name === 'oak') $('#oak-hint').textContent = OAKS[btn.dataset.v].hint;
    if (segEl.dataset.name === 'spirit') {
      const sp = SPIRITS[btn.dataset.v];
      $('#spirit-hint').textContent = sp.hint;
    }
    return;
  }
  if (btn.id === 'back') return back();
  if (btn.id === 'new') return go('#/new');
  if (btn.id === 'backups') return go('#/backups');
  if (btn.id === 'dlg-close') return $('#dlg').close();
  if (btn.dataset.bkrestore) return restoreCopy(btn.dataset.bkrestore, !!btn.dataset.ask);
  if (btn.dataset.open) return go(`#/b/${btn.dataset.open}`);
  if (!r.b) return;
  const b = r.b;
  if (btn.id === 'taste') return go(`#/b/${b.id}/taste`);
  if (btn.id === 'edit') return go(`#/b/${b.id}/edit`);
  if (btn.id === 'done') {
    if (b.done) b.done = null;
    else {
      if (!confirm('Разлить? Расчёт остановится на сегодняшней дате.')) return;
      b.done = today();
    }
    save(); return render();
  }
  if (btn.id === 'delete') {
    if (!confirm(`Удалить «${b.name}» вместе с дегустациями? Перед удалением делается резервная копия.`)) return;
    backupNow('delete'); // данные берутся сразу, до удаления
    S.barrels = S.barrels.filter(x => x !== b);
    save(); return leave('#/');
  }
  if (btn.dataset.deltaste) {
    if (!confirm('Удалить дегустацию?')) return;
    b.tastings = b.tastings.filter(t => t.id !== btn.dataset.deltaste);
    save(); return render();
  }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const r = route();
  if (e.target.id === 'barrel-form') return saveBarrel(r.b);
  if (e.target.id === 'taste-form' && r.b) return saveTaste(r.b);
});
document.addEventListener('input', e => {
  const fm = e.target.form;
  if (!fm || fm.id !== 'barrel-form') return;
  const volume = Number(fm.elements.volume.value.replace(',', '.')) || 20, dims = formDims(fm);
  $('#contact-info').textContent = contactInfo({ volume, dims: dims || null });
});
window.addEventListener('popstate', render);

// ---------- Запуск ----------
S = migrate(load());
ensureState();
render();
offerBackup().catch(() => {});
window.__bochka = { get state() { return S; }, VERSION, DATA_VERSION, render, today, backupNow, bkList };
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
