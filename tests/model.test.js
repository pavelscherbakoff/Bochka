// Модель выдержки: поправки, прогноз, уточнение по цвету, вывод по вкусу (Node, без браузера).
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');

// В тестах по умолчанию — американский дуб (эталон, ×1), чтобы проверять остальные поправки в чистом виде
const base = o => ({ spirit: 'samogon', volume: 20, oak: 'american', fill: 1, char: 'medium', abv: 62,
  start: '2026-01-01', tastings: [], ...o });
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≈ ${b}`);

test('эталонная бочка: rate = 1, 12 месяцев — цель самогона', () => {
  const b = base({ volume: 200 });
  near(M.rate(b), 1, 1e-9, 'rate');
  const f = M.forecast(b, M.addDays('2026-01-01', 365));
  near(f.p, 1, 0.01, 'готовность через год');
});

test('объём: таблица «12 мес в 200 л» = 58–62 дня в 1 л, ≈105 в 5 л, ≈134 в 10 л', () => {
  for (const [v, d] of [[1, 62], [5, 107], [10, 135], [20, 170]]) {
    const f = M.forecast(base({ volume: v }), '2026-01-01');
    near(M.days('2026-01-01', f.dates.best), d, 2, `${v} л`);
  }
});

test('прогноз только по пяти параметрам: объём, дуб, обжиг, заливка, крепость', () => {
  assert.deepEqual(Object.keys(M.factors(base())), ['volume', 'oak', 'char', 'fill', 'abv']);
  // поля версии 1 (температура, перепады, выбранная цель) остаются в данных, но не влияют на расчёт
  const old = base({ temp: 30, swings: true, target: 60 });
  assert.equal(M.rate(old), M.rate(base()));
  assert.deepEqual(M.forecast(old, '2026-05-01'), M.forecast(base(), '2026-05-01'));
  assert.equal(M.target(base()), 12);
  assert.equal(M.target(base({ spirit: 'whisky', target: 6 })), 36);
});

test('дуб: кавказский ×2,4, французский ×1,3, американский ×1; без поля — кавказский', () => {
  assert.deepEqual(['caucasian', 'french', 'american'].map(oak => M.factors(base({ oak })).oak), [2.4, 1.3, 1]);
  assert.equal(M.factors(base({ oak: undefined })).oak, 2.4, 'бочки прежних выпусков');
  assert.equal(M.factors(base({ oak: 'бук' })).oak, 2.4);
  // 20 л, кавказский дуб: самогон ≈ 2,3 мес, виски ≈ 7 мес
  near(M.days('2026-01-01', M.forecast(base({ oak: 'caucasian' }), '2026-01-01').dates.best) / M.MONTH, 2.3, 0.2, 'самогон');
  near(M.days('2026-01-01', M.forecast(base({ oak: 'caucasian', spirit: 'whisky' }), '2026-01-01').dates.best) / M.MONTH, 7.0, 0.3, 'виски');
});

test('реальная бочка владельца: виски, кавказский дуб, первая заливка 12.11.2025 — готов 25.06.2026', () => {
  // Без поправки на дуб у этой бочки «1 день ≈ 2 эталонных» (снимок экрана выпуска 3): 20 л, крепость ≈ 58%
  const b = base({ spirit: 'whisky', oak: 'caucasian', abv: 58, start: '2025-11-12' });
  near(M.rate(b) / M.factors(b).oak, 2, 0.05, 'скорость без дуба');
  const f = M.forecast(b, '2026-06-25');
  near(M.days('2026-06-25', f.dates.best), 0, 10, 'лучше всего — около 25 июня 2026');
  assert.equal(f.phase, 'ready', 'в день снятия — окно готовности');
  assert.equal(M.forecast(b, '2026-03-01').phase !== 'ready', true, 'в марте ещё не готов');
});

test('заливка, обжиг, крепость', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(n => M.factors(base({ fill: n })).fill), [1, 0.6, 0.45, 0.35, 0.25, 0.25]);
  assert.equal(M.factors(base({ char: 'strong' })).char, 1.2);
  assert.equal(M.factors(base({ char: '???' })).char, 1);
  assert.ok(M.factors(base({ abv: 50 })).abv < 1 && M.factors(base({ abv: 70 })).abv > 1);
});

test('фазы идут по порядку дат, виски выдерживается дольше самогона', () => {
  for (const spirit of ['samogon', 'whisky']) {
    const d = M.forecast(base({ spirit }), '2026-01-01').dates;
    assert.ok(d.start < d.ready && d.ready < d.best && d.best < d.readyEnd && d.readyEnd < d.over, spirit);
  }
  const s = M.forecast(base(), '2026-01-01').dates.best, w = M.forecast(base({ spirit: 'whisky' }), '2026-01-01').dates.best;
  assert.ok(w > s);
  // 20 л: самогон ≈ 5,5 мес, виски ≈ 17 мес
  near(M.days('2026-01-01', s) / M.MONTH, 5.6, 0.3, 'самогон 20 л');
  near(M.days('2026-01-01', w) / M.MONTH, 16.8, 0.5, 'виски 20 л');
});

test('прогноз по дням: рано → скоро → готово → поздно → переэкстракт', () => {
  const b = base(), d = M.forecast(b, '2026-01-01').dates;
  const at = day => M.verdict(b, day).key;
  assert.equal(at('2026-01-10'), 'early');
  assert.equal(at(M.addDays(d.start, 1)), 'soon');
  assert.equal(at(d.best), 'ready');
  assert.equal(at(M.addDays(d.readyEnd, 3)), 'late');
  assert.equal(at(M.addDays(d.over, 3)), 'over');
  assert.equal(M.verdict(b, d.best).source, 'model');
});

test('цвет: модель Пелега растёт всё медленнее, обратная функция сходится', () => {
  const c = [0, 3, 6, 12, 24, 48].map(M.colorAt);
  for (let i = 1; i < c.length; i++) assert.ok(c[i] > c[i - 1]);
  assert.ok((c[2] - c[1]) / 3 > (c[5] - c[4]) / 24, 'прирост за месяц падает');
  near(M.teForColor(M.colorAt(10)), 10, 1e-9, 'обратная');
});

test('уточнение по цвету: темнее расчёта — быстрее, светлее — медленнее, без цвета — ×1', () => {
  const b = base();
  assert.equal(M.calibration(b).k, 1);
  const r = M.rate(b), day = '2026-03-02', te = M.days(b.start, day) / M.MONTH * r;
  const expected = M.colorAt(te);
  const dark = M.calibration(base({ tastings: [{ date: day, color: Math.min(6, Math.round(expected) + 2) }] }));
  const light = M.calibration(base({ tastings: [{ date: day, color: Math.max(1, Math.round(expected) - 1) }] }));
  assert.ok(dark.k > 1 && light.k < 1, `${dark.k} ${light.k}`);
  // больше совпадающих наблюдений — поправка ближе к полной
  const one = M.calibration(base({ tastings: [{ date: day, color: 5 }] })).k;
  const three = M.calibration(base({ tastings: [{ date: day, color: 5 }, { date: day, color: 5 }, { date: day, color: 5 }] })).k;
  assert.ok(three > one);
  // пределы
  assert.ok(M.calibration(base({ tastings: [{ date: '2026-01-05', color: 6 }] })).k <= 3);
  // цвет в первые дни и «бесцветный» не учитываются
  assert.equal(M.calibration(base({ tastings: [{ date: '2026-01-02', color: 4 }, { date: day, color: 0 }] })).k, 1);
  // ускорение сдвигает даты раньше
  const f0 = M.forecast(b, day), f1 = M.forecast(base({ tastings: [{ date: day, color: 6 }] }), day);
  assert.ok(f1.dates.best < f0.dates.best);
});

test('вкус: горечь — переэкстракт, нравится и мягко — готово, резко — рано, хуже прошлого — пик', () => {
  const v = (...ts) => M.tasteVerdict(base({ tastings: ts.map((t, i) => ({ date: M.addDays('2026-03-01', i * 14), ...t })) }));
  assert.equal(v({ bitter: 4, like: 5 }), 'over');
  assert.equal(v({ like: 4, harsh: 2, bitter: 1, wood: 3 }), 'ready');
  assert.equal(v({ harsh: 5, wood: 1 }), 'early');
  assert.equal(v({ wood: 1 }), 'early');
  assert.equal(v({ like: 3, harsh: 3, wood: 3 }), null);
  assert.equal(v({ like: 5, wood: 3, bitter: 1 }, { like: 3, wood: 4, bitter: 2 }), 'peak');
  assert.equal(v({ like: 3, wood: 2 }, { like: 4, wood: 3, bitter: 0, harsh: 1 }), 'ready');
  assert.equal(v(), null);
});

test('свежая дегустация важнее расчёта, старая — нет', () => {
  const b = base({ tastings: [{ date: '2026-01-20', harsh: 5, wood: 0 }] });
  assert.deepEqual([M.verdict(b, '2026-01-25').key, M.verdict(b, '2026-01-25').source], ['early', 'taste']);
  const late = M.forecast(b, '2026-01-01').dates.best;
  assert.equal(M.verdict(b, late).source, 'model', 'дегустации больше месяца');
  const r = base({ tastings: [{ date: '2026-02-01', like: 5, harsh: 1, bitter: 0 }] });
  assert.equal(M.verdict(r, '2026-02-03').key, 'ready', 'по вкусу готово, хотя по расчёту рано');
});

test('разлитая бочка: расчёт останавливается на дате разлива', () => {
  const b = base({ done: '2026-04-01' });
  assert.equal(M.verdict(b, '2027-01-01').key, 'done');
  assert.equal(M.forecast(b, '2027-01-01').age, M.days('2026-01-01', '2026-04-01'));
  assert.equal(M.nextTaste(b, '2027-01-01'), null);
});

test('следующая проба: до окна — дата начала проб; в окне — через 1–4 недели; поздно — через неделю', () => {
  const b = base(), d = M.forecast(b, '2026-01-01').dates;
  assert.equal(M.nextTaste(b, '2026-01-10'), d.start);
  const inWin = M.nextTaste(b, d.best);
  const gap = M.days(d.best, inWin);
  assert.ok(gap >= 7 && gap <= 30, String(gap));
  assert.equal(M.days(M.addDays(d.over, 5), M.nextTaste(b, M.addDays(d.over, 5))), 7);
  // считается от последней дегустации в окне
  const t = base({ tastings: [{ date: d.ready, color: 3 }] });
  assert.ok(M.nextTaste(t, d.ready) > d.ready);
});

test('мусор во входных данных не даёт NaN', () => {
  const b = { spirit: 'x', volume: 'abc', fill: null, char: 1, abv: undefined, temp: 'жарко', start: '2026-01-01', tastings: [null, { date: 'вчера', color: 9 }] };
  const f = M.forecast(b, '2026-06-01');
  for (const k of ['rate', 'te', 'p', 'color', 'liters']) assert.ok(Number.isFinite(f[k]), k);
  assert.ok(M.verdict(b, '2026-06-01').title);
});

test('площадь дерева: бочка 200 л ≈ 89 см²/л, геометрия типичной бочки даёт ≈ 200 л', () => {
  const g = M.geometry(M.REF_DIMS);
  near(g.liters, 200, 5, 'объём типичной бочки 88 × 65 × 53 см');
  near(M.REF_SV, 89, 1, 'см² на литр у 200 л');
  // цилиндр без выпуклости: S/V = 2/r + 2/L (в см⁻¹), ×1000 — на литр
  const c = M.geometry({ h: 42, bilge: 24, head: 24, stave: 2 }); // внутри L = 36, r = 10
  near(c.sv, (2 / 10 + 2 / 36) * 1000, 0.5, 'цилиндр');
  near(c.liters, Math.PI * 100 * 36 / 1000, 0.01, 'объём цилиндра');
  assert.equal(M.geometry({ h: 40, bilge: 20, head: 30, stave: 2 }), null, 'дно шире середины');
});

test('площадь дерева без размеров: форма как у 200 л, ×(200/V)^(1/3)', () => {
  for (const v of [5, 20, 50, 200]) near(M.contact(base({ volume: v })).factor, Math.cbrt(200 / v), 1e-9, `${v} л`);
  near(M.contact(base({ volume: 20 })).sv, 191, 1, '20 л');
});

test('площадь дерева по размерам: вытянутая бочка — больше дерева на литр, пузатая — меньше', () => {
  const by = dims => M.contact(base({ volume: 20, dims }));
  const m = by({ h: 42, bilge: 33, head: 27 });
  assert.equal(m.measured, true);
  near(m.liters, 20, 3, 'размеры примерно на 20 л');
  near(M.rate(base({ volume: 20, dims: { h: 42, bilge: 33, head: 27 } })) / M.rate(base({ volume: 20 })), m.factor / Math.cbrt(10), 1e-9, 'rate из площади');
  // толще клёпка — меньше объём внутри при тех же наружных размерах
  assert.ok(by({ h: 42, bilge: 33, head: 27, stave: 3 }).liters < by({ h: 42, bilge: 33, head: 27, stave: 1.5 }).liters);
  // неполные размеры — считается по объёму
  assert.equal(by({ h: 42, bilge: 33 }).measured, false);
  assert.equal(by({ h: 10, bilge: 5, head: 30 }).measured, false, 'негодные размеры');
});
