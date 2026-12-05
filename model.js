// Бочка — модель выдержки дистиллята в дубовой бочке. Без интерфейса: работает и в браузере
// (window.Model), и в Node (require), поэтому расчёты проверяются быстрыми тестами без браузера.
//
// Идея: всё сводится к «эквивалентной выдержке» — сколько месяцев понадобилось бы для того же результата
// в эталонной бочке: 200 л, новая (первая заливка), средний обжиг, 20 °C, крепость заливки 62 %.
// Каждый день в реальной бочке даёт rate эталонных дней (поправки на объём, температуру, крепость,
// номер заливки и обжиг). Готовность = набранная эквивалентная выдержка / цель.
// Цвет на глаз уточняет скорость конкретной бочки (модель Пелега), вкус — решает окончательно.
// Все коэффициенты приблизительные (источники в README), это прогноз, а не измерение.
(function (root) {
  'use strict';
  const DAY = 86400000;
  const MONTH = 30.44;                 // дней в среднем месяце
  const REF = { volume: 200, temp: 20, abv: 62 };
  const EA = 30000;                    // энергия активации экстракции, Дж/моль (по данным 13–42 кДж/моль)
  const R = 8.314;
  const SWINGS = 1.15;                 // сильные перепады температуры «прокачивают» спирт через древесину
  // Цвет на глаз: шкала 0–6. Прогноз цвета — модель Пелега c(t) = CMAX·t / (K1 + t), t — эквивалентные месяцы.
  const CMAX = 7.5, K1 = 18;
  const COLORS = [
    { name: 'Бесцветный', hex: '#f4f1e4' },
    { name: 'Соломенный', hex: '#efe1a0' },
    { name: 'Светло-золотой', hex: '#e6c461' },
    { name: 'Золотой', hex: '#d69f36' },
    { name: 'Янтарный', hex: '#bb7522' },
    { name: 'Медный', hex: '#954f19' },
    { name: 'Тёмно-коричневый', hex: '#62300f' },
  ];
  // Доли цели: start — начинать пробовать, ready — окно готовности, over — дальше риск переэкстракта
  const SPIRITS = {
    samogon: { name: 'Самогон', hint: 'Сахарный, фруктовый, ягодный: лёгкое тело, «дерево» перебивает его быстрее',
      target: 12, start: 0.5, ready: [0.8, 1.15], over: 1.35 },
    whisky: { name: 'Виски', hint: 'Зерновой дистиллят: плотнее, выдержку держит дольше',
      target: 36, start: 0.5, ready: [0.8, 1.25], over: 1.6 },
  };
  // Которая по счёту заливка в эту бочку: каждая следующая отдаёт меньше
  const FILLS = [1, 0.6, 0.45, 0.35, 0.25];
  const CHARS = {
    light: { name: 'Слабый', f: 0.8 },
    medium: { name: 'Средний', f: 1 },
    strong: { name: 'Сильный', f: 1.2 },
  };
  const LOSS = 0.03;                   // испарение в эталонной бочке, доля в год
  const RECENT_TASTE_DAYS = 30;        // дегустация «свежая» — её вывод важнее прогноза

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const num = (x, d) => (Number.isFinite(Number(x)) && x !== '' && x != null ? Number(x) : d);

  // ---------- Даты (строки ГГГГ-ММ-ДД, считаются в UTC, чтобы не мешали часовые пояса) ----------
  const isoOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const fromUTC = t => new Date(t).toISOString().slice(0, 10);
  const days = (a, b) => Math.round((toUTC(b) - toUTC(a)) / DAY);
  const addDays = (s, n) => fromUTC(toUTC(s) + Math.round(n) * DAY);

  // ---------- Поправки ----------
  const fVolume = v => Math.cbrt(REF.volume / clamp(num(v, 20), 0.5, 1000)); // площадь дерева на литр ∝ V^(-1/3)
  const fTemp = t => Math.exp(EA / R * (1 / (REF.temp + 273.15) - 1 / (clamp(num(t, 20), -10, 45) + 273.15)));
  const fAbv = a => clamp(1 + 0.02 * (num(a, REF.abv) - REF.abv), 0.6, 1.2);
  const fFill = n => FILLS[clamp(Math.round(num(n, 1)), 1, FILLS.length) - 1];
  const fChar = c => (CHARS[c] || CHARS.medium).f;
  function factors(b) {
    return { volume: fVolume(b.volume), temp: fTemp(b.temp), abv: fAbv(b.abv), fill: fFill(b.fill),
      char: fChar(b.char), swings: b.swings ? SWINGS : 1 };
  }
  /** Сколько эталонных дней даёт один реальный день (без уточнения по цвету) */
  const rate = b => Object.values(factors(b)).reduce((a, x) => a * x, 1);

  // ---------- Цвет ----------
  const colorAt = te => CMAX * Math.max(0, te) / (K1 + Math.max(0, te));
  const teForColor = c => K1 * c / (CMAX - c);
  /** Уточнение скорости по цвету на глаз: множитель к rate (1 — без поправки) */
  function calibration(b) {
    const r = rate(b);
    const obs = (b.tastings || [])
      .filter(t => t && isoOk(t.date) && Number.isFinite(t.color) && t.color > 0 && t.color < COLORS.length && days(b.start, t.date) >= 3)
      .sort((x, y) => toUTC(x.date) - toUTC(y.date))
      .slice(-3);
    if (!obs.length) return { k: 1, n: 0 };
    const logs = obs.map(t => Math.log(teForColor(t.color) / (days(b.start, t.date) / MONTH * r)));
    const raw = logs.reduce((a, x) => a + x, 0) / logs.length;
    const w = obs.length / (obs.length + 1); // шкала на глаз грубая: одно наблюдение — поправка вполовину
    return { k: clamp(Math.exp(w * raw), 1 / 3, 3), n: obs.length };
  }

  // ---------- Прогноз ----------
  const spirit = b => SPIRITS[b.spirit] || SPIRITS.samogon;
  const target = b => clamp(num(b.target, spirit(b).target), 1, 240);
  function phaseOf(p, sp) {
    return p < sp.start ? 'early' : p < sp.ready[0] ? 'soon' : p <= sp.ready[1] ? 'ready' : p <= sp.over ? 'late' : 'over';
  }
  /** Прогноз на дату today (по умолчанию — на дату разлива, если бочка снята) */
  function forecast(b, today) {
    const end = b.done && isoOk(b.done) ? b.done : today;
    const sp = spirit(b), cal = calibration(b), r = rate(b) * cal.k, T = target(b);
    const age = Math.max(0, days(b.start, end));
    const te = age / MONTH * r;
    const p = te / T;
    const dateAt = frac => addDays(b.start, frac * T * MONTH / r);
    const years = age / 365;
    const lossYear = clamp(LOSS * fVolume(b.volume) * fTemp(b.temp), 0, 0.5);
    return {
      age, rate: r, k: cal.k, calibrated: cal.n, te, target: T, p, phase: phaseOf(p, sp),
      color: colorAt(te),
      dates: { start: dateAt(sp.start), ready: dateAt(sp.ready[0]), best: dateAt(1), readyEnd: dateAt(sp.ready[1]), over: dateAt(sp.over) },
      lossYear, liters: num(b.volume, 20) * Math.pow(1 - lossYear, years),
    };
  }

  // ---------- Вкус ----------
  const lastTastings = b => (b.tastings || []).filter(t => t && isoOk(t.date)).sort((x, y) => toUTC(x.date) - toUTC(y.date));
  /** Вывод по дегустациям: null — вкус ничего определённого не говорит */
  function tasteVerdict(b) {
    const ts = lastTastings(b), t = ts[ts.length - 1];
    if (!t) return null;
    const v = k => (Number.isFinite(t[k]) ? t[k] : null);
    const prev = [...ts].reverse().slice(1).find(x => Number.isFinite(x.like));
    if (v('bitter') >= 4) return 'over';
    if (prev && v('like') != null && v('like') < prev.like && (v('bitter') ?? 0) >= (prev.bitter ?? 0) && (v('wood') ?? 0) >= (prev.wood ?? 0)) return 'peak';
    if (v('like') >= 4 && (v('harsh') ?? 0) <= 2 && (v('bitter') ?? 0) <= 2) return 'ready';
    if (v('harsh') >= 4 || (v('wood') != null && v('wood') <= 1)) return 'early';
    return null;
  }

  const VERDICTS = {
    early: { tone: 'wait', title: 'Рано', model: 'По расчёту дистиллят ещё молодой. Пробовать пока рано.',
      taste: 'По вкусу ещё рано: спирт резкий, дерева мало. Оставьте выдерживаться.' },
    soon: { tone: 'soon', title: 'Скоро', model: 'Подходит к окну готовности. Начинайте пробовать.',
      taste: '' },
    ready: { tone: 'ready', title: 'Готово', model: 'По расчёту — окно готовности. Попробуйте: если нравится — снимайте.',
      taste: 'По вкусу готово: мягко, дерево на месте, горечи нет. Можно снимать.' },
    late: { tone: 'late', title: 'Пора снимать', model: 'По расчёту окно готовности позади. Пробуйте чаще и снимайте, пока нет горечи.',
      taste: '' },
    over: { tone: 'over', title: 'Риск переэкстракта', model: 'По расчёту дерево уже может перебивать. Срочно попробуйте.',
      taste: 'Горечь и вяжущие танины — переэкстракт. Снимайте; можно смягчить купажом с молодым дистиллятом.' },
    peak: { tone: 'late', title: 'Пик пройден', model: '',
      taste: 'Вкус стал хуже прошлой пробы, а дерева и горечи больше. Снимайте сейчас.' },
    done: { tone: 'done', title: 'Разлито', model: 'Дистиллят снят с бочки.', taste: '' },
  };
  /** Итоговый вывод: свежая дегустация важнее прогноза */
  function verdict(b, today) {
    if (b.done) return { key: 'done', source: 'done', ...VERDICTS.done, text: VERDICTS.done.model };
    const f = forecast(b, today);
    const ts = lastTastings(b), last = ts[ts.length - 1];
    const fresh = last && days(last.date, today) <= RECENT_TASTE_DAYS && days(last.date, today) >= 0;
    const tv = fresh ? tasteVerdict(b) : null;
    if (tv) return { key: tv, source: 'taste', ...VERDICTS[tv], text: VERDICTS[tv].taste };
    const k = f.phase;
    let text = VERDICTS[k].model;
    if (k !== 'early' && !fresh) text += ' Последней дегустации нет или она старше месяца.';
    return { key: k, source: 'model', ...VERDICTS[k], text };
  }
  /** Когда снять следующую пробу */
  function nextTaste(b, today) {
    if (b.done) return null;
    const f = forecast(b, today), sp = spirit(b);
    if (f.p < sp.start) return f.dates.start;
    const ts = lastTastings(b), last = ts[ts.length - 1];
    let step = clamp(Math.round(0.1 * f.target * MONTH / f.rate), 7, 30);
    if (f.phase === 'late' || f.phase === 'over' || tasteVerdict(b) === 'over' || tasteVerdict(b) === 'peak') step = 7;
    const from = last && toUTC(last.date) >= toUTC(f.dates.start) ? last.date : today;
    const d = addDays(from, step);
    return toUTC(d) < toUTC(today) ? today : d;
  }

  const api = { REF, MONTH, SPIRITS, FILLS, CHARS, COLORS, CMAX, K1, RECENT_TASTE_DAYS,
    isoOk, days, addDays, factors, rate, colorAt, teForColor, calibration, target, phaseOf,
    forecast, tasteVerdict, verdict, nextTaste, VERDICTS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Model = api;
})(this);
