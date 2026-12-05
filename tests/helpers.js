// Общие помощники для тестов в браузере (Playwright).
// Приложение отдаётся с диска через перехват запросов к http://app.test/, сервер не нужен.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = 'http://app.test/';
const LS_KEY = 'bochka.v1';
const TODAY = '2026-12-05'; // дата «сегодня» в тестах по умолчанию
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.woff2': 'font/woff2' };

let browser;
async function launch() { browser = browser || await chromium.launch(); return browser; }
async function close() { if (browser) await browser.close(); browser = null; }

/** Открыть приложение на дату today. data — содержимое localStorage['bochka.v1'] (объект, строка или undefined — пустой телефон). */
async function open({ data, today = TODAY } = {}) {
  const b = await launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  await p.route('**/*', async r => {
    const url = r.request().url();
    if (!url.startsWith(APP)) return r.abort(); // в тестах интернета нет
    let u = new URL(url).pathname; if (u === '/') u = '/index.html';
    const fp = path.join(ROOT, u);
    if (!fp.startsWith(ROOT) || !fs.existsSync(fp)) return r.fulfill({ status: 404, body: '' });
    await r.fulfill({ status: 200, contentType: TYPES[path.extname(fp)] || 'application/octet-stream', body: fs.readFileSync(fp) });
  });
  // данные кладём до запуска приложения (только при первом открытии: перезагрузка их не трогает)
  await p.addInitScript(t => { window.BOCHKA_TODAY = t; }, today); // «сегодня» в приложении — заданная дата
  await p.addInitScript(([d, key]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    if (d !== null) localStorage.setItem(key, d);
  }, [data === undefined ? null : typeof data === 'string' ? data : JSON.stringify(data), LS_KEY]);
  await p.goto(APP);
  await p.waitForFunction(() => window.__bochka);
  return p;
}

const state = p => p.evaluate(() => JSON.parse(JSON.stringify(window.__bochka.state)));
const stored = p => p.evaluate(k => JSON.parse(localStorage.getItem(k)), LS_KEY);

// Нажать ← в шапке и дождаться смены экрана (возврат идёт через history.back — асинхронно)
async function back(p) {
  const was = await p.evaluate(() => location.hash + '|' + document.body.dataset.view);
  await p.click('#back');
  await p.waitForFunction(w => location.hash + '|' + document.body.dataset.view !== w, was);
}
// Заполнить форму новой бочки. opts: name, spirit, volume, abv, fill, char, temp, start, swings, target
async function newBarrel(p, o = {}) {
  await p.click('#new');
  if (o.name != null) await p.fill('[name=name]', o.name);
  if (o.spirit) await p.click(`.seg[data-name=spirit] [data-v=${o.spirit}]`);
  for (const k of ['volume', 'abv', 'temp', 'start']) if (o[k] != null) await p.fill(`[name=${k}]`, String(o[k]));
  for (const k of ['fill', 'char', 'target']) if (o[k] != null) await p.click(`.seg[data-name=${k}] [data-v="${o[k]}"]`);
  if (o.swings) await p.check('[name=swings]');
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
}
// Записать дегустацию. t: date, color, wood, sweet, harsh, bitter, like, abv, liters, note
async function taste(p, t = {}) {
  await p.click('#taste');
  if (t.date) await p.fill('[name=date]', t.date);
  for (const k of ['color', 'wood', 'sweet', 'harsh', 'bitter', 'like']) if (t[k] != null) await p.click(`.seg[data-name=${k}] [data-v="${t[k]}"]`);
  for (const k of ['abv', 'liters', 'note']) if (t[k] != null) await p.fill(`[name=${k}]`, String(t[k]));
  await p.click('#taste-form [type=submit]');
  await p.waitForSelector('.verdict');
}

module.exports = { ROOT, APP, LS_KEY, TODAY, launch, close, open, state, stored, newBarrel, taste, back };
