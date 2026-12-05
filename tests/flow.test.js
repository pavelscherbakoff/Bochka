// Приложение целиком в Chromium: бочки, прогноз, дегустации, вывод, сохранение.
const test = require('node:test');
const assert = require('node:assert/strict');
const { open, close, state, stored, newBarrel, taste, back } = require('./helpers');
const M = require('../model.js');

test.after(close);

test('пустой телефон: подсказка и кнопка новой бочки', async () => {
  const p = await open();
  assert.ok(await p.isVisible('.intro'));
  assert.ok(await p.isHidden('#back'));
  await p.click('#new');
  assert.equal(await p.textContent('#title'), 'Новая бочка');
  assert.equal(await p.inputValue('[name=volume]'), '20', 'по умолчанию 20 л');
  assert.equal(await p.inputValue('[name=start]'), '2026-12-05', 'дата заливки — сегодня');
  await back(p);
  assert.ok(await p.isVisible('.intro'));
  assert.deepEqual(p.errs, []);
});

test('новая бочка самогона: параметры сохранены, прогноз и даты как в модели', async () => {
  const p = await open();
  await newBarrel(p, { name: 'Яблочный', volume: 20, abv: 60, start: '2026-08-01', char: 'strong', fill: 2 });
  const b = (await stored(p)).barrels[0];
  assert.deepEqual([b.name, b.spirit, b.volume, b.abv, b.start, b.char, b.fill, b.done],
    ['Яблочный', 'samogon', 20, 60, '2026-08-01', 'strong', 2, null]);
  assert.equal(await p.textContent('#title'), 'Яблочный');
  const f = M.forecast(b, '2026-12-05'), v = M.verdict(b, '2026-12-05');
  assert.equal(await p.textContent('.verdict .vt'), v.title);
  assert.match(await p.textContent('.dates'), new RegExp(new Date(f.dates.best + 'T00:00:00Z').getUTCFullYear()));
  assert.match(await p.textContent('.card .kv'), new RegExp(`готовность ${Math.round(f.p * 100)}%`));
  await back(p);
  assert.equal(await p.locator('.barrel').count(), 1);
  assert.match(await p.textContent('.barrel'), /Яблочный.*Самогон · 20 л · 4 мес/s);
  assert.deepEqual(p.errs, []);
});

test('форма бочки: пять параметров по порядку — объём, дуб, обжиг, заливка, крепость; цели и температуры нет', async () => {
  const p = await open();
  await p.click('#new');
  const labels = await p.locator('#barrel-form label, #barrel-form .fld > span').allTextContents();
  const order = ['1. Объём', '2. Дуб', '3. Обжиг', '4. Которая', '5. Крепость'].map(x => labels.findIndex(l => l.startsWith(x)));
  assert.ok(order.every((x, k) => x >= 0 && (k === 0 || x > order[k - 1])), JSON.stringify(labels));
  assert.equal(await p.locator('[name=temp], [name=swings], .seg[data-name=target]').count(), 0);
  await p.click('.seg[data-name=spirit] [data-v=whisky]');
  assert.match(await p.textContent('#spirit-hint'), /Зерновой/);
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
  const b = (await state(p)).barrels[0];
  assert.deepEqual([b.spirit, b.name, b.oak, 'target' in b, 'temp' in b], ['whisky', 'Бочка 1', 'caucasian', false, false]);
  assert.match(await p.textContent('.card:has(.dates)'), /Виски: в эталонной бочке готов за 3 года/);
  assert.deepEqual(p.errs, []);
});

test('дегустация: горечь — «Риск переэкстракта» по вкусу; потом мягко — «Готово»', async () => {
  const p = await open();
  await newBarrel(p, { start: '2026-09-01' });
  await taste(p, { date: '2026-12-01', color: 4, wood: 5, bitter: 4, like: 2, abv: 58.5, note: 'вяжет' });
  assert.equal(await p.textContent('.verdict .vt'), 'Риск переэкстракта');
  assert.match(await p.textContent('.verdict .meta'), /по последней дегустации/);
  assert.match(await p.textContent('.tastes'), /1 декабря.*Янтарный.*Дерево 5.*Горечь 4.*Нравится 2.*58,5%.*вяжет/s);
  assert.match(await p.textContent('.next'), /12 декабря|8 декабря/, 'поздно — проба через неделю');
  const t = (await stored(p)).barrels[0].tastings[0];
  assert.deepEqual([t.color, t.wood, t.sweet, t.bitter, t.abv, t.liters], [4, 5, null, 4, 58.5, null]);
  await taste(p, { date: '2026-12-05', wood: 3, harsh: 1, bitter: 1, like: 5 });
  assert.equal(await p.textContent('.verdict .vt'), 'Готово');
  assert.equal(await p.locator('.tastes li').count(), 2);
  assert.match(await p.textContent('.tastes li'), /5 декабря/, 'новые сверху');
  assert.deepEqual(p.errs, []);
});

test('цвет на глаз уточняет скорость', async () => {
  const p = await open();
  await newBarrel(p, { start: '2026-11-01' });
  const before = await p.textContent('.dates');
  await taste(p, { date: '2026-12-01', color: 5 });
  assert.match(await p.textContent('.card:has(.bar)'), /уточнена по цвету/);
  assert.notEqual(await p.textContent('.dates'), before, 'даты сдвинулись');
  assert.ok((await state(p)).barrels[0].tastings[0].color === 5);
  assert.deepEqual(p.errs, []);
});

test('пустую дегустацию не сохранить; выбор можно снять повторным нажатием', async () => {
  const p = await open();
  await newBarrel(p, {});
  await p.click('#taste');
  await p.click('.seg[data-name=like] [data-v="3"]');
  await p.click('.seg[data-name=like] [data-v="3"]');
  assert.equal(await p.locator('.seg[data-name=like] .on').count(), 0);
  await p.click('.seg[data-name=color] [data-v="2"]');
  assert.equal(await p.textContent('#color-name'), 'Светло-золотой');
  await p.click('.seg[data-name=color] [data-v="2"]');
  await p.click('#taste-form [type=submit]');
  assert.match(await p.textContent('#toast'), /хотя бы цвет/);
  assert.equal((await state(p)).barrels[0].tastings.length, 0);
  assert.deepEqual(p.errs, []);
});

test('изменить параметры, разлить, вернуть, удалить дегустацию и бочку', async () => {
  const p = await open();
  await newBarrel(p, { name: 'Первая', start: '2026-06-01' });
  await taste(p, { date: '2026-11-01', like: 3 });
  await p.click('#edit');
  assert.equal(await p.inputValue('[name=name]'), 'Первая');
  await p.fill('[name=name]', 'Переименованная');
  await p.fill('[name=volume]', '10');
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
  let b = (await state(p)).barrels[0];
  assert.deepEqual([b.name, b.volume, b.tastings.length], ['Переименованная', 10, 1]);

  p.on('dialog', d => d.accept());
  await p.click('#done');
  assert.equal(await p.textContent('.verdict .vt'), 'Разлито');
  assert.ok(await p.isHidden('#taste'));
  assert.equal((await state(p)).barrels[0].done, '2026-12-05');
  await back(p);
  assert.match(await p.textContent('.done-list'), /Переименованная/);
  await p.click('[data-open]');
  await p.click('#done');
  assert.equal((await state(p)).barrels[0].done, null);

  await p.click('[data-deltaste]');
  assert.equal((await state(p)).barrels[0].tastings.length, 0);
  await p.click('#delete');
  assert.ok(await p.isVisible('.intro'));
  assert.deepEqual((await stored(p)).barrels, []);
  assert.deepEqual(p.errs, []);
});

test('после перезагрузки всё на месте, адрес бочки открывается напрямую', async () => {
  const p = await open();
  await newBarrel(p, { name: 'Дубовая', spirit: 'whisky', fill: 3 });
  const url = p.url();
  await p.reload();
  await p.waitForSelector('.verdict');
  assert.equal(p.url(), url);
  assert.equal(await p.textContent('#title'), 'Дубовая');
  assert.equal((await state(p)).barrels[0].fill, 3);
  await p.goto(url.replace(/#.*/, '#/b/нет-такой'));
  assert.ok(await p.isVisible('#new'), 'неизвестная бочка — список');
  assert.deepEqual(p.errs, []);
});

test('время идёт: та же бочка через полгода — другой вывод', async () => {
  const data = { dataVersion: 1, barrels: [{ id: 'a', name: 'Тест', spirit: 'samogon', volume: 20, oak: 'american', fill: 1, char: 'medium',
    abv: 62, temp: 20, swings: false, target: 12, start: '2026-01-01', done: null, notes: '', tastings: [] }] };
  const early = await open({ data, today: '2026-01-20' });
  assert.match(await early.textContent('.barrel .tag'), /Рано/);
  const late = await open({ data, today: '2026-06-20' });
  assert.match(await late.textContent('.barrel .tag'), /Готово/);
  const over = await open({ data, today: '2026-12-20' });
  assert.match(await over.textContent('.barrel .tag'), /переэкстракт/i);
});

test('системная кнопка «назад»: дегустация → бочка → список', async () => {
  const p = await open();
  await newBarrel(p, { name: 'Назад' });
  await p.click('#taste');
  assert.equal(await p.textContent('#title'), 'Дегустация');
  await p.goBack();
  await p.waitForSelector('.verdict');
  assert.equal(await p.textContent('#title'), 'Назад');
  await p.goBack();
  await p.waitForSelector('#new');
  assert.equal(await p.textContent('#title'), 'Бочка');
  assert.deepEqual(p.errs, []);
});

test('размеры бочки: площадь дерева считается сразу, сохраняется и видна на странице бочки', async () => {
  const p = await open();
  await p.click('#new');
  assert.match(await p.textContent('#contact-info'), /191 см² на литр.*89.*2,15 раза быстрее/);
  await p.fill('[name=volume]', '5');
  assert.match(await p.textContent('#contact-info'), /304 см² на литр.*3,42/);
  await p.fill('[name=volume]', '20');
  await p.click('details.dims summary');
  await p.fill('[name=dh]', '42');
  await p.fill('[name=dbilge]', '33');
  assert.match(await p.textContent('#contact-info'), /191 см²/, 'пока не все размеры — по объёму');
  await p.fill('[name=dhead]', '27');
  const info = await p.textContent('#contact-info');
  assert.match(info, /Объём по размерам ≈ \d+ л/);
  assert.doesNotMatch(info, /проверьте/);
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
  const b = (await state(p)).barrels[0];
  assert.deepEqual(b.dims, { h: 42, bilge: 33, head: 27 });
  assert.match(await p.textContent('.card:has(#edit)'), /по размерам 42 × 33 × 27 см/);
  // изменить: размеры на месте, неполные — не сохранить
  await p.click('#edit');
  assert.ok(await p.isVisible('[name=dh]'), 'блок размеров открыт');
  await p.fill('[name=dhead]', '');
  await p.click('#barrel-form [type=submit]');
  assert.match(await p.textContent('#toast'), /высоту и оба диаметра/);
  await p.fill('[name=dh]', '');
  await p.fill('[name=dbilge]', '');
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
  assert.equal((await state(p)).barrels[0].dims, null);
  assert.deepEqual(p.errs, []);
});

test('размеры, которые не сходятся с объёмом, — предупреждение', async () => {
  const p = await open();
  await p.click('#new');
  await p.click('details.dims summary');
  await p.fill('[name=dh]', '88');
  await p.fill('[name=dbilge]', '65');
  await p.fill('[name=dhead]', '53');
  assert.match(await p.textContent('#contact-info'), /проверьте размеры/);
  await p.fill('[name=dhead]', '70');
  await p.click('#barrel-form [type=submit]');
  assert.match(await p.textContent('#toast'), /не сходятся/);
  assert.deepEqual(p.errs, []);
});

test('дуб: по умолчанию кавказский, американский — дольше, видно в параметрах', async () => {
  const p = await open();
  await p.click('#new');
  assert.equal(await p.getAttribute('.seg[data-name=oak] .on', 'data-v'), 'caucasian');
  assert.match(await p.textContent('#oak-hint'), /танинов/);
  await p.click('.seg[data-name=oak] [data-v=american]');
  assert.match(await p.textContent('#oak-hint'), /эталон/);
  await p.fill('[name=name]', 'Американка');
  await p.click('#barrel-form [type=submit]');
  await p.waitForSelector('.verdict');
  assert.match(await p.textContent('.card:has(#edit)'), /Дуб\s*Американский · ×1/);
  const am = (await state(p)).barrels[0];
  await back(p);
  await newBarrel(p, { name: 'Кавказ', start: am.start });
  assert.match(await p.textContent('.card:has(#edit)'), /Дуб\s*Кавказский · ×2,4/);
  const st = await state(p);
  const best = b => M.forecast(b, '2026-12-05').dates.best;
  assert.ok(best(st.barrels[0]) < best(st.barrels.find(b => b.name === 'Американка')), 'кавказский быстрее');
  assert.deepEqual(p.errs, []);
});
