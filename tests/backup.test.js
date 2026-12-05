// Резервные копии в IndexedDB: копия после каждого изменения, восстановление при запуске и с экрана копий.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { open, close, state, stored, newBarrel, taste, back, LS_KEY } = require('./helpers');

test.after(close);
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'data-1.json'), 'utf8'));
const copies = p => p.evaluate(() => window.__bochka.bkList().then(l => l.map(c => ({ ...c, data: JSON.parse(c.text) }))));
async function until(fn, ms = 5000) {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) throw new Error('не дождались');
    await new Promise(r => setTimeout(r, 100));
  }
}
const copy = (p, id) => until(async () => (await copies(p)).find(c => c.id === id));
const reload = async p => { await p.reload(); await p.waitForFunction(() => window.__bochka); };
const openBackups = async p => { await p.click('#backups'); await p.waitForSelector('#bklist'); };

test('после изменения копия пишется сама: последняя и копия дня', async () => {
  const p = await open();
  assert.equal((await copies(p)).length, 0, 'пустые данные копией не пишутся');
  const t0 = Date.now();
  await newBarrel(p, { name: 'Первая' });
  const latest = await copy(p, 'latest');
  assert.ok(Date.now() - t0 >= 1000, 'копия пишется после паузы, а не на каждое нажатие');
  assert.equal(latest.barrels, 1);
  assert.deepEqual(latest.data, await stored(p), 'копия совпадает с данными');
  const day = (await copies(p)).find(c => c.kind === 'day');
  assert.ok(day && /^day-\d{4}-\d\d-\d\d$/.test(day.id));
  await taste(p, { color: 2 });
  await until(async () => (await copy(p, 'latest')).tastings === 1);
  // экран копий
  await back(p);
  await openBackups(p);
  assert.equal(await p.textContent('#title'), 'Резервные копии');
  await until(async () => (await p.locator('#bklist li:has(button)').count()) === 2);
  assert.match(await p.textContent('#bklist'), /Последнее изменение.*1 бочка, 1 дегустация.*Сегодня/s);
  assert.match(await p.textContent('main'), /Версия приложения: \d+/);
  assert.deepEqual(p.errs, []);
});

test('приложение свернули — копия пишется сразу, без паузы', async () => {
  const p = await open({ data: fixture() });
  await p.click('[data-open]');
  p.once('dialog', d => d.accept());
  await p.click('#done'); // разлить — изменение данных
  await p.waitForSelector('.verdict.done');
  const t0 = Date.now();
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const c = await copy(p, 'latest');
  assert.ok(Date.now() - t0 < 1000, 'без паузы');
  assert.equal(c.barrels, fixture().barrels.length);
});

test('хранятся копии только за 7 последних дней', async () => {
  const p = await open({ data: fixture() });
  await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('bochka-backup', 1); q.onupgradeneeded = () => q.result.createObjectStore('copies'); q.onsuccess = () => r(q.result); });
    const tx = db.transaction('copies', 'readwrite');
    for (let d = 1; d <= 10; d++) { const id = `day-2020-01-${String(d).padStart(2, '0')}`; tx.objectStore('copies').put({ id, kind: 'day', at: Date.UTC(2020, 0, d), text: '{"barrels":[]}', barrels: 0 }, id); }
    await new Promise(r => { tx.oncomplete = r; });
  });
  await p.evaluate(() => window.__bochka.backupNow());
  const days = (await copies(p)).filter(c => c.kind === 'day').map(c => c.id).sort();
  assert.equal(days.length, 7);
  assert.ok(!days.includes('day-2020-01-04') && days.includes('day-2020-01-05'));
});

test('запуск без данных: предлагается копия, «Восстановить» возвращает всё', async () => {
  const data = fixture();
  const p = await open({ data });
  await p.evaluate(() => window.__bochka.backupNow());
  await p.evaluate(k => localStorage.removeItem(k), LS_KEY);
  await reload(p);
  await p.waitForSelector('#dlg[open]');
  assert.match(await p.textContent('#dlg'), new RegExp(`В приложении нет данных.*${data.barrels.length} бочки`, 's'));
  await Promise.all([p.waitForNavigation(), p.click('#dlg [data-bkrestore]')]);
  await p.waitForFunction(() => window.__bochka);
  const s = await stored(p);
  assert.deepEqual(s.barrels.map(b => b.id), data.barrels.map(b => b.id));
  assert.equal(await p.locator('.barrel').count(), data.barrels.length);
  assert.equal(await p.locator('#dlg[open]').count(), 0, 'после восстановления не предлагается снова');
  assert.deepEqual(p.errs, []);
});

test('нечитаемые данные: предлагается копия', async () => {
  const p = await open({ data: fixture() });
  await p.evaluate(() => window.__bochka.backupNow());
  await p.evaluate(k => localStorage.setItem(k, '{испорчено'), LS_KEY);
  await reload(p);
  await p.waitForSelector('#dlg[open]');
  assert.match(await p.textContent('#dlg'), /не удалось прочитать/);
  assert.deepEqual(p.errs, []);
});

test('отказ от копии: она не затирается новыми изменениями и восстанавливается с экрана копий', async () => {
  const data = fixture();
  const p = await open({ data });
  await p.evaluate(() => window.__bochka.backupNow());
  await p.evaluate(k => localStorage.removeItem(k), LS_KEY);
  await reload(p);
  await p.waitForSelector('#dlg[open]');
  await p.click('#dlg-close');
  assert.equal(await p.locator('#dlg[open]').count(), 0);
  await newBarrel(p, { name: 'Новая' }); // новые данные — одна бочка
  await until(async () => (await copy(p, 'latest')).barrels === 1);
  const found = await copy(p, 'found');
  assert.equal(found.barrels, data.barrels.length);
  await back(p);
  await openBackups(p);
  await until(async () => (await p.textContent('#bklist')).includes('Найдена при запуске'));
  p.on('dialog', d => d.accept());
  const row = p.locator('#bklist li', { hasText: 'Найдена при запуске' });
  await Promise.all([p.waitForNavigation(), row.locator('[data-bkrestore]').click()]);
  await p.waitForFunction(() => window.__bochka);
  assert.deepEqual((await stored(p)).barrels.map(b => b.id), data.barrels.map(b => b.id));
  // текущие данные перед восстановлением сохранились
  const before = await copy(p, 'restore');
  assert.equal(before.data.barrels[0].name, 'Новая');
  assert.deepEqual(p.errs, []);
});

test('удаление бочки: перед ним делается копия, из неё бочка возвращается', async () => {
  const data = fixture();
  const p = await open({ data });
  p.on('dialog', d => d.accept());
  await p.click(`[data-open="${data.barrels[0].id}"]`);
  await p.click('#delete');
  await p.waitForSelector('#new');
  assert.equal((await state(p)).barrels.length, data.barrels.length - 1);
  const del = await copy(p, 'delete');
  assert.equal(del.barrels, data.barrels.length);
  await openBackups(p);
  await until(async () => (await p.textContent('#bklist')).includes('Перед удалением бочки'));
  const row = p.locator('#bklist li', { hasText: 'Перед удалением бочки' });
  await Promise.all([p.waitForNavigation(), row.locator('[data-bkrestore]').click()]);
  await p.waitForFunction(() => window.__bochka);
  assert.equal((await stored(p)).barrels.length, data.barrels.length);
  assert.deepEqual(p.errs, []);
});

test('отказ в подтверждении — данные не меняются', async () => {
  const p = await open({ data: fixture() });
  await p.evaluate(() => window.__bochka.backupNow());
  const before = await stored(p);
  await openBackups(p);
  await until(async () => (await p.locator('#bklist [data-bkrestore]').count()) > 0);
  p.once('dialog', d => d.dismiss());
  await p.click('#bklist [data-bkrestore]');
  assert.deepEqual(await stored(p), before);
  assert.deepEqual(p.errs, []);
});

test('данные более новой версии: копия не пишется', async () => {
  const p = await open({ data: { dataVersion: 99, barrels: [{ id: 'x', name: 'Будущая', start: '2026-01-01', tastings: [] }] } });
  assert.equal(await p.evaluate(() => window.__bochka.backupNow()), false);
  assert.equal((await copies(p)).length, 0);
});
