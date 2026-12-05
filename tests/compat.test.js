// Обратная совместимость данных: каждая версия открывает данные всех прежних (см. CLAUDE.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { open, close, state, stored, LS_KEY } = require('./helpers');

test.after(close);
const FIX = path.join(__dirname, 'fixtures');
const fixtures = fs.readdirSync(FIX).filter(f => f.endsWith('.json'));

for (const f of fixtures) {
  test(`данные ${f} открываются без потерь`, async () => {
    const data = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
    const p = await open({ data });
    const s = await state(p);
    assert.equal(s.dataVersion, await p.evaluate(() => window.__bochka.DATA_VERSION));
    assert.equal(s.barrels.length, data.barrels.length, 'бочки на месте');
    for (const b of data.barrels) {
      const n = s.barrels.find(x => x.id === b.id);
      assert.ok(n, b.name);
      assert.deepEqual([n.name, n.spirit, n.volume, n.start, n.done, n.tastings.length],
        [b.name, b.spirit, b.volume, b.start, b.done, b.tastings.length], b.name);
    }
    assert.equal(await p.locator('.barrel').count(), data.barrels.length);
    for (const b of data.barrels) {
      await p.click(`[data-open="${b.id}"]`);
      await p.waitForSelector('.verdict');
      assert.equal(await p.locator('.tastes li').count(), b.tastings.length, b.name);
      await p.click('#back');
      await p.waitForSelector('#new');
    }
    const from = Number(data.dataVersion) || 1, now = s.dataVersion;
    if (from < now) assert.ok(await p.evaluate(k => localStorage.getItem(k), `${LS_KEY}.backup.${from}`), 'копия сохранена');
    assert.deepEqual(p.errs, []);
  });
}

test('данные версии 1: температура и выбранная цель сохранены, но прогноз — по четырём параметрам', async () => {
  const data = JSON.parse(fs.readFileSync(path.join(FIX, 'data-1.json'), 'utf8'));
  const w = data.barrels.find(b => b.spirit === 'whisky');
  assert.equal(w.target, 24, 'в файле выбрана цель 2 года');
  const p = await open({ data });
  await p.click(`[data-open="${w.id}"]`);
  await p.waitForSelector('.verdict');
  assert.match(await p.textContent('.card:has(.dates)'), /готов за 3 года/);
  p.once('dialog', d => d.accept());
  await p.click('#done'); // сохранение
  await p.waitForSelector('.verdict.done');
  const n = (await stored(p)).barrels.find(b => b.id === w.id);
  assert.deepEqual([n.target, n.swings, n.temp], [w.target, w.swings, w.temp], 'старые поля не удалены');
  assert.deepEqual(p.errs, []);
});

test('бочки прежних выпусков без породы дуба считаются кавказскими', async () => {
  const data = JSON.parse(fs.readFileSync(path.join(FIX, 'data-1.json'), 'utf8'));
  const p = await open({ data });
  const s = await state(p);
  assert.ok(s.barrels.every(b => b.oak === 'caucasian'));
  await p.click(`[data-open="${data.barrels[0].id}"]`);
  assert.match(await p.textContent('.card:has(#edit)'), /Кавказский/);
  assert.deepEqual(p.errs, []);
});

test('неизвестные поля не теряются', async () => {
  const data = JSON.parse(fs.readFileSync(path.join(FIX, 'data-1.json'), 'utf8'));
  data.futureField = { x: 1 };
  data.barrels[0].wood = 'french';
  data.barrels[0].tastings[0].aroma = 4;
  const p = await open({ data });
  await p.click(`[data-open="${data.barrels[1].id}"]`);
  await p.click('#done'); // любое сохранение
  const s = await stored(p);
  assert.deepEqual(s.futureField, { x: 1 });
  assert.equal(s.barrels[0].wood, 'french');
  assert.equal(s.barrels[0].tastings[0].aroma, 4);
});

test('испорченные данные: приложение открывается, сырой текст сохранён', async () => {
  const p = await open({ data: '{не json' });
  assert.ok(await p.isVisible('#new'));
  assert.equal(await p.evaluate(k => localStorage.getItem(k + '.unreadable'), LS_KEY), '{не json');
  assert.deepEqual(p.errs, []);
});

test('странные значения не ломают экраны', async () => {
  const p = await open({ data: { barrels: [null, 5, { name: 7, spirit: 'ром', volume: 'много', char: 'x', fill: -1, start: 'вчера',
    done: 'никогда', tastings: [null, { date: '2026-10-01', color: 'тёмный', like: 9 }, { date: 'x' }] }] } });
  const s = await state(p);
  assert.equal(s.barrels.length, 1);
  const b = s.barrels[0];
  assert.deepEqual([b.spirit, b.volume, b.char, b.fill, b.done, b.name, b.tastings.length], ['samogon', 20, 'medium', 1, null, '', 1]);
  assert.equal(b.tastings[0].color, null);
  await p.click('[data-open]');
  await p.waitForSelector('.verdict');
  await p.click('#edit');
  await p.waitForSelector('#barrel-form');
  assert.deepEqual(p.errs, []);
});

test('данные более новой версии: работает, но ничего не записывает', async () => {
  const data = { dataVersion: 99, barrels: [] };
  const p = await open({ data });
  assert.ok(await p.isVisible('.card.warn'));
  await p.click('#new');
  await p.click('#barrel-form [type=submit]');
  assert.deepEqual(await stored(p), data);
  assert.deepEqual(p.errs, []);
});
