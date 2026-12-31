/*
 * pack-core.js — общий модуль формата паков (работает и в браузере, и в Node).
 * Нормализация, проверка, слияние паков, шаблоны карт, конвертация JSON <-> XML.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PackCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FORMAT = 'bunker-pack';
  var VERSION = 1;
  var LIMITS = { name: 80, catName: 40, text: 600, detail: 300, title: 120, icon: 8, description: 1500, cards: 2000, categories: 30, list: 1000 };
  var ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

  var TARGETS = {
    self: 'Сам игрок',
    chosen: 'Выбранный живой игрок',
    all: 'Все игроки в бункере',
    exiled: 'Выбранный изгнанный игрок'
  };

  // Эффекты особых условий, которые движок умеет исполнять автоматически.
  var EFFECTS = {
    manual: { label: 'Без автоэффекта', hint: 'Карта просто открывается всем, условие исполняют игроки и ведущий', category: false, targets: [] },
    reroll: { label: 'Заменить карту', hint: 'Карта характеристики заменяется случайной из колоды', category: true, targets: ['self', 'chosen', 'all'] },
    swap: { label: 'Обменяться картой', hint: 'Обмен картой характеристики с выбранным игроком (обе карты раскрываются)', category: true, targets: ['chosen'] },
    reveal: { label: 'Раскрыть карту', hint: 'Принудительно раскрыть скрытую карту характеристики', category: true, targets: ['chosen', 'all'] },
    shuffle: { label: 'Перемешать карты', hint: 'Раскрытые карты характеристики перемешиваются между игроками в бункере', category: true, targets: [] },
    immunity: { label: 'Иммунитет', hint: 'Против цели нельзя голосовать в текущем голосовании', category: false, targets: ['self', 'chosen'], phase: 'voting' },
    double_vote: { label: 'Двойной голос', hint: 'Голос игрока считается дважды в текущем голосовании', category: false, targets: [], phase: 'voting' },
    capacity: { label: 'Изменить вместимость', hint: 'Количество мест в бункере меняется на значение (+1, −1…)', category: false, targets: [], value: true },
    return_exiled: { label: 'Вернуть изгнанного', hint: 'Выбранный изгнанный игрок возвращается в игру', category: false, targets: ['exiled'] },
    reveal_bunker: { label: 'Открыть карту бункера', hint: 'Досрочно открывается следующая карта бункера', category: false, targets: [] },
    new_catastrophe: { label: 'Сменить катастрофу', hint: 'Катастрофа заменяется другой из колоды', category: false, targets: [] },
    peek: { label: 'Подсмотреть карту', hint: 'Только вы увидите скрытую карту другого игрока', category: true, targets: ['chosen'] },
    confide: { label: 'Доверить тайну', hint: 'Показать свою скрытую карту только одному игроку', category: true, targets: ['chosen'] },
    peek_action: { label: 'Проверить руку', hint: 'Втайне узнать одно случайное несыгранное действие другого игрока', targets: ['chosen'] },
    scout: { label: 'Разведать бункер', hint: 'Узнать следующую закрытую карту бункера, не открывая её для других', targets: [] },
    forecast: { label: 'Предвидеть угрозу', hint: 'Заранее узнать одну из реальных угроз финала', targets: [] },
    copy: { label: 'Скопировать карту', hint: 'Заменить свою карту открытой копией чужой. Оригинал останется у владельца', category: true, targets: ['chosen'] },
    exchange: { label: 'Обмен двух игроков', hint: 'Два других игрока обменяются картами в открытую', category: true, targets: ['chosen'], pair: true },
    steal: { label: 'Забрать действие', hint: 'Забрать в свою руку случайное несыгранное действие выбранного игрока', targets: ['chosen', 'exiled'] },
    renovate: { label: 'Перестроить бункер', hint: 'Заменить одну открытую карту бункера на новую из колоды', targets: [] },
    silence: { label: 'Отобрать голос', hint: 'Лишить другого игрока права голоса до подсчёта. Его голос будет удалён', targets: ['chosen'], phase: 'voting' },
    duel: { label: 'Дуэль', hint: 'Оставить двух кандидатов из трёх или более. Голоса за остальных сбросятся', targets: ['chosen'], pair: true, phase: 'voting' },
    shield: { label: 'Снять один голос', hint: 'Вычесть один голос против выбранного кандидата при этом подсчёте', targets: ['chosen'], phase: 'voting' },
    open_vote: { label: 'Открытое голосование', hint: 'До подсчёта все видят текущий выбор каждого проголосовавшего', targets: [], phase: 'voting' },
    survey: { label: 'Тайный подсчёт', hint: 'Только вы увидите текущие итоги без имён голосующих', targets: [], phase: 'voting' },
    rescue: { label: 'Уступить место', hint: 'На итогах голосования вернуть изгнанного вместо себя', targets: ['exiled'], phase: 'result' },
    ultimatum: { label: 'Ультиматум', hint: 'Соперник должен открыть карту до ближайшего голосования или пропустить его', category: true, targets: ['chosen'] }
  };

  // ---------- утилиты ----------
  function str(v, max) {
    if (v === null || v === undefined) return '';
    v = String(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
    return max && v.length > max ? v.slice(0, max) : v;
  }
  function bool(v) { return v === true || v === 1 || v === 'true' || v === '1' || v === 'yes'; }
  function int(v, def, min, max) {
    var n = parseInt(v, 10);
    if (isNaN(n)) n = def;
    if (min !== undefined && n < min) n = min;
    if (max !== undefined && n > max) n = max;
    return n;
  }
  var TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'e', ґ: 'g', ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h' };
  function slug(s) {
    s = String(s || '').toLowerCase();
    var out = '';
    for (var i = 0; i < s.length; i++) { var ch = s[i]; out += TR.hasOwnProperty(ch) ? TR[ch] : ch; }
    out = out.replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
    return out.slice(0, 40).replace(/[-_]+$/, '');
  }

  // ---------- шаблоны карт ----------
  // {18-80} — случайное число в диапазоне,
  // {18-80:год,года,лет} — число со склонением (1 год, 2 года, 5 лет),
  // {вариант1|вариант2} — случайный вариант.
  var TPL_RE = /\{([^{}\n]+)\}/g;
  function defaultRand(n) { return Math.floor(Math.random() * n); }
  function plural(n, forms) {
    var a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return forms[2];
    if (b === 1) return forms[0];
    if (b >= 2 && b <= 4) return forms[1];
    return forms[2];
  }
  function expandTemplate(text, rand) {
    rand = rand || defaultRand;
    return String(text === undefined || text === null ? '' : text).replace(TPL_RE, function (m, body) {
      var r = /^\s*(-?\d{1,9})\s*-\s*(-?\d{1,9})\s*(?::\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*)?$/.exec(body);
      if (r) {
        var a = parseInt(r[1], 10), b = parseInt(r[2], 10);
        if (a > b) { var t = a; a = b; b = t; }
        var n = a + rand(b - a + 1);
        return r[3] ? n + ' ' + plural(n, [r[3], r[4], r[5]]) : String(n);
      }
      if (body.indexOf('|') >= 0) {
        var opts = body.split('|');
        return opts[rand(opts.length)].trim();
      }
      return m;
    });
  }

  // ---------- нормализация ----------
  function normCard(c) {
    if (typeof c === 'string') c = { text: c };
    if (!c || typeof c !== 'object') return null;
    var card = { text: str(c.text, LIMITS.text) };
    var d = str(c.detail, LIMITS.detail);
    if (d) card.detail = d;
    return card.text ? card : null;
  }
  function normTextCard(c) {
    if (typeof c === 'string') c = { text: c };
    if (!c || typeof c !== 'object') return null;
    var card = { title: str(c.title, LIMITS.title), text: str(c.text, LIMITS.text) };
    return card.title || card.text ? card : null;
  }
  function normEffect(e) {
    if (typeof e === 'string') e = { type: e };
    e = e && typeof e === 'object' ? e : {};
    var type = str(e.type, 30) || 'manual';
    var out = { type: type };
    var def = Object.prototype.hasOwnProperty.call(EFFECTS, type) && EFFECTS[type];
    if (!def) return out; // неизвестный тип — validatePack сообщит
    if (def.category) out.category = str(e.category, 40) || '*';
    if (def.targets.length) {
      var t = str(e.target, 20);
      out.target = def.targets.indexOf(t) >= 0 ? t : def.targets[0];
    }
    if (def.value) out.value = int(e.value, 1, -10, 10) || 1;
    return out;
  }
  function normAction(a) {
    if (!a || typeof a !== 'object') return null;
    var act = { title: str(a.title, LIMITS.title), text: str(a.text, LIMITS.text), effect: normEffect(a.effect) };
    // Основной ход остаётся картой v1. Второй ход необязателен и не вкладывается рекурсивно.
    var alt = a.alternative;
    if (alt && typeof alt === 'object' && alt.effect) {
      act.alternative = { text: str(alt.text, LIMITS.text), effect: normEffect(alt.effect) };
    }
    return act.title || act.text ? act : null;
  }
  function list(arr, fn) {
    var out = [];
    (Array.isArray(arr) ? arr : []).forEach(function (x) { var v = fn(x); if (v && out.length < LIMITS.list) out.push(v); });
    return out;
  }

  function normalizePack(raw) {
    var p = raw && typeof raw === 'object' ? raw : {};
    var pack = {
      format: FORMAT,
      version: VERSION,
      id: slug(p.id) || slug(p.name) || 'pack',
      name: str(p.name, LIMITS.name) || 'Без названия',
      author: str(p.author, LIMITS.name),
      description: str(p.description, LIMITS.description),
      categories: [],
      catastrophes: list(p.catastrophes, normTextCard),
      bunker: list(p.bunker, normTextCard),
      actions: list(p.actions, normAction),
      threats: list(p.threats, normTextCard)
    };
    (Array.isArray(p.categories) ? p.categories : []).forEach(function (c) {
      if (!c || typeof c !== 'object' || pack.categories.length >= LIMITS.categories) return;
      var cat = {
        id: slug(c.id) || slug(c.name),
        name: str(c.name, LIMITS.catName),
        icon: str(c.icon, LIMITS.icon),
        count: int(c.count, 1, 1, 5),
        revealFirst: bool(c.revealFirst),
        cards: []
      };
      (Array.isArray(c.cards) ? c.cards : []).forEach(function (k) {
        var card = normCard(k);
        if (card && cat.cards.length < LIMITS.cards) cat.cards.push(card);
      });
      if (!cat.id && !cat.name && !cat.cards.length) return;
      pack.categories.push(cat);
    });
    return pack;
  }

  function validatePack(pack) {
    var errors = [], warnings = [];
    if (!ID_RE.test(pack.id)) errors.push('Некорректный id пака: латиница, цифры, «-» и «_», до 40 символов');
    var seen = {};
    pack.categories.forEach(function (c, i) {
      var label = '«' + (c.name || c.id || ('#' + (i + 1))) + '»';
      if (!c.id || !ID_RE.test(c.id)) errors.push('Характеристика ' + label + ': некорректный id');
      else if (seen[c.id]) errors.push('Повторяется id характеристики «' + c.id + '»');
      seen[c.id] = true;
      if (!c.name) warnings.push('Характеристика ' + label + ' без названия — название возьмётся из другого пака или будет равно id');
      if (!c.cards.length) warnings.push('Характеристика ' + label + ' пустая — в игре будет пропущена, если её не дополнит другой пак');
    });
    pack.actions.forEach(function (a, i) {
      var label = '«' + (a.title || ('#' + (i + 1))) + '»';
      [a, a.alternative].forEach(function (mode, index) {
        if (!mode) return;
        var e = mode.effect, prefix = 'Особое условие ' + label + (index ? ' (второй ход)' : '');
        if (!Object.prototype.hasOwnProperty.call(EFFECTS, e.type)) {
          errors.push(prefix + ': неизвестный эффект «' + e.type + '»'); return;
        }
        if (index && e.type === 'manual' && !mode.text) errors.push(prefix + ': опишите действие');
        if (EFFECTS[e.type].category && e.category !== '*' && !seen[e.category])
          warnings.push(prefix + ': характеристики «' + e.category + '» нет в этом паке (сработает, только если она есть в другом выбранном паке)');
      });
    });
    var total = pack.categories.reduce(function (s, c) { return s + c.cards.length; }, 0) +
      pack.catastrophes.length + pack.bunker.length + pack.actions.length + pack.threats.length;
    if (!total) errors.push('Пак пустой: добавьте карты');
    return { errors: errors, warnings: warnings };
  }

  // Слияние нескольких паков в одну колоду. Характеристики с одинаковым id объединяются.
  function mergePacks(packs) {
    var cats = [], byId = {};
    var out = { categories: cats, catastrophes: [], bunker: [], actions: [], threats: [] };
    packs.forEach(function (p) {
      p.categories.forEach(function (c) {
        var m = byId[c.id];
        if (!m) {
          m = byId[c.id] = { id: c.id, name: c.name, icon: c.icon, count: c.count, revealFirst: c.revealFirst, cards: [] };
          cats.push(m);
        } else {
          if (!m.name && c.name) m.name = c.name;
          if (!m.icon && c.icon) m.icon = c.icon;
          if (c.revealFirst) m.revealFirst = true;
        }
        Array.prototype.push.apply(m.cards, c.cards);
      });
      ['catastrophes', 'bunker', 'actions', 'threats'].forEach(function (k) { Array.prototype.push.apply(out[k], p[k]); });
    });
    out.categories = cats.filter(function (c) { if (!c.name) c.name = c.id; return c.cards.length > 0; });
    return out;
  }

  function summarize(pack, extra) {
    var s = {
      id: pack.id, name: pack.name, author: pack.author, description: pack.description,
      counts: {
        categories: pack.categories.length,
        cards: pack.categories.reduce(function (n, c) { return n + c.cards.length; }, 0),
        catastrophes: pack.catastrophes.length,
        bunker: pack.bunker.length,
        actions: pack.actions.length,
        threats: pack.threats.length
      }
    };
    for (var k in extra || {}) s[k] = extra[k];
    return s;
  }

  function describeEffect(effect, catName) {
    var def = EFFECTS[effect && effect.type];
    if (!def || effect.type === 'manual') return '';
    var parts = [def.label];
    if (def.category) parts.push(effect.category === '*' ? 'характеристика на выбор' : (catName ? catName(effect.category) : effect.category));
    if (def.pair) parts.push('два игрока');
    else if (effect.target && def.targets.length > 1 || effect.target === 'chosen' || effect.target === 'exiled') parts.push(TARGETS[effect.target].toLowerCase());
    if (def.value) parts.push((effect.value > 0 ? '+' : '') + effect.value);
    return parts.join(' · ');
  }

  // ---------- XML ----------
  function escXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function attrs(o) {
    var out = '';
    for (var k in o) {
      var v = o[k];
      if (v === undefined || v === null || v === '' || v === false) continue;
      out += ' ' + k + '="' + escXml(v) + '"';
    }
    return out;
  }
  function toXML(pack) {
    var L = ['<?xml version="1.0" encoding="UTF-8"?>'];
    L.push('<pack' + attrs({ format: FORMAT, version: VERSION, id: pack.id }) + '>');
    L.push('  <name>' + escXml(pack.name) + '</name>');
    if (pack.author) L.push('  <author>' + escXml(pack.author) + '</author>');
    if (pack.description) L.push('  <description>' + escXml(pack.description) + '</description>');
    L.push('  <categories>');
    pack.categories.forEach(function (c) {
      L.push('    <category' + attrs({ id: c.id, name: c.name, icon: c.icon, count: c.count > 1 ? c.count : '', revealFirst: c.revealFirst ? 'true' : '' }) + '>');
      c.cards.forEach(function (k) { L.push('      <card' + attrs({ detail: k.detail }) + '>' + escXml(k.text) + '</card>'); });
      L.push('    </category>');
    });
    L.push('  </categories>');
    function section(tag, item, arr) {
      L.push('  <' + tag + '>');
      arr.forEach(function (x) { L.push('    <' + item + attrs({ title: x.title }) + '>' + escXml(x.text) + '</' + item + '>'); });
      L.push('  </' + tag + '>');
    }
    section('catastrophes', 'catastrophe', pack.catastrophes);
    section('bunker', 'card', pack.bunker);
    L.push('  <actions>');
    function effectAttrs(e, title) {
      return attrs({ title: title, effect: e.type, category: e.category, target: e.target, value: e.value });
    }
    pack.actions.forEach(function (a) {
      var alt = a.alternative;
      var second = alt ? '<alternative' + effectAttrs(alt.effect) + '>' + escXml(alt.text) + '</alternative>' : '';
      L.push('    <action' + effectAttrs(a.effect || {}, a.title) + '>' + escXml(a.text) + second + '</action>');
    });
    L.push('  </actions>');
    section('threats', 'threat', pack.threats);
    L.push('</pack>');
    return L.join('\n') + '\n';
  }

  var ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  function decodeEnt(s) {
    return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (m, e) {
      if (e[0] === '#') {
        var code = (e[1] === 'x' || e[1] === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(code); } catch (x) { return m; }
      }
      return ENT.hasOwnProperty(e) ? ENT[e] : m;
    });
  }
  // Небольшой XML-парсер без зависимостей: элементы, атрибуты, текст, CDATA, комментарии, сущности.
  function parseXML(src) {
    src = String(src).replace(/^﻿/, '');
    var doc = { name: '#document', attrs: {}, children: [], text: '' };
    var stack = [doc], i = 0, n = src.length, e, m, top;
    var tagRe = /<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
    var attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    function fail(msg, pos) { throw new Error('XML: ' + msg + ' (строка ' + src.slice(0, pos).split('\n').length + ')'); }
    while (i < n) {
      var lt = src.indexOf('<', i);
      top = stack[stack.length - 1];
      if (lt < 0) { top.text += decodeEnt(src.slice(i)); break; }
      if (lt > i) top.text += decodeEnt(src.slice(i, lt));
      if (src.startsWith('<!--', lt)) { e = src.indexOf('-->', lt + 4); if (e < 0) fail('незакрытый комментарий', lt); i = e + 3; continue; }
      if (src.startsWith('<![CDATA[', lt)) { e = src.indexOf(']]>', lt + 9); if (e < 0) fail('незакрытый CDATA', lt); top.text += src.slice(lt + 9, e); i = e + 3; continue; }
      if (src.startsWith('<?', lt)) { e = src.indexOf('?>', lt + 2); if (e < 0) fail('незакрытая инструкция <?', lt); i = e + 2; continue; }
      if (src.startsWith('<!', lt)) { e = src.indexOf('>', lt + 2); if (e < 0) fail('незакрытый <!', lt); i = e + 1; continue; }
      if (src[lt + 1] === '/') {
        e = src.indexOf('>', lt);
        if (e < 0) fail('незакрытый тег', lt);
        var name = src.slice(lt + 2, e).trim();
        if (stack.length < 2 || top.name !== name) fail('неожиданный закрывающий тег </' + name + '>', lt);
        stack.pop(); i = e + 1; continue;
      }
      tagRe.lastIndex = lt;
      m = tagRe.exec(src);
      if (!m) fail('некорректный тег', lt);
      var el = { name: m[1], attrs: {}, children: [], text: '' };
      var am; attrRe.lastIndex = 0;
      while ((am = attrRe.exec(m[2]))) el.attrs[am[1]] = decodeEnt(am[2] !== undefined ? am[2] : am[3]);
      top.children.push(el);
      if (!m[3]) stack.push(el);
      i = tagRe.lastIndex;
    }
    if (stack.length > 1) fail('не закрыт тег <' + stack[stack.length - 1].name + '>', n);
    if (doc.children.length !== 1) fail('должен быть ровно один корневой элемент', 0);
    return doc.children[0];
  }
  function child(el, name) {
    if (!el) return null;
    for (var i = 0; i < el.children.length; i++) if (el.children[i].name === name) return el.children[i];
    return null;
  }
  function kids(el, name) { return el ? el.children.filter(function (c) { return c.name === name; }) : []; }

  function fromXML(src) {
    var r = parseXML(src);
    if (r.name !== 'pack') throw new Error('XML: корневой элемент должен быть <pack>');
    function t(name) { var c = child(r, name); return c ? c.text : (r.attrs[name] || ''); }
    function actionMode(a) {
      return { text: a.text, effect: { type: a.attrs.effect, category: a.attrs.category, target: a.attrs.target, value: a.attrs.value } };
    }
    function textCards(sectionName, itemName) {
      return kids(child(r, sectionName), itemName).map(function (k) { return { title: k.attrs.title, text: k.text }; });
    }
    return {
      format: r.attrs.format, version: r.attrs.version, id: r.attrs.id,
      name: t('name'), author: t('author'), description: t('description'),
      categories: kids(child(r, 'categories'), 'category').map(function (c) {
        return {
          id: c.attrs.id, name: c.attrs.name, icon: c.attrs.icon, count: c.attrs.count, revealFirst: c.attrs.revealFirst,
          cards: kids(c, 'card').map(function (k) { return { text: k.text, detail: k.attrs.detail }; })
        };
      }),
      catastrophes: textCards('catastrophes', 'catastrophe'),
      bunker: textCards('bunker', 'card'),
      actions: kids(child(r, 'actions'), 'action').map(function (a) {
        var card = actionMode(a), alt = child(a, 'alternative');
        card.title = a.attrs.title;
        if (alt) card.alternative = actionMode(alt);
        return card;
      }),
      threats: textCards('threats', 'threat')
    };
  }

  // Принимает текст файла (JSON или XML) и возвращает нормализованный пак.
  function parsePackText(text) {
    var s = String(text || '').replace(/^﻿/, '').trim();
    if (!s) throw new Error('Файл пустой');
    var raw;
    if (s[0] === '<') raw = fromXML(s);
    else {
      try { raw = JSON.parse(s); } catch (e) { throw new Error('JSON: ' + e.message); }
    }
    return normalizePack(raw);
  }

  function toJSON(pack) { return JSON.stringify(pack, null, 2) + '\n'; }

  // ---------- набор паков (выгрузка/восстановление одним файлом) ----------
  var BUNDLE_FORMAT = 'bunker-pack-bundle';
  function toBundle(packs) {
    return JSON.stringify({ format: BUNDLE_FORMAT, version: 1, exported: new Date().toISOString(), packs: packs }, null, 2) + '\n';
  }
  // Принимает файл набора, одиночный пак (JSON или XML) или массив паков; возвращает массив нормализованных паков.
  function parsePackFile(text) {
    var s = String(text || '').replace(/^﻿/, '').trim();
    if (s.charAt(0) === '<') return [parsePackText(s)];
    var raw;
    try { raw = JSON.parse(s); } catch (e) { throw new Error('JSON: ' + e.message); }
    var list = Array.isArray(raw) ? raw : raw && raw.format === BUNDLE_FORMAT ? raw.packs : null;
    if (!list) return [normalizePack(raw)];
    if (!Array.isArray(list)) throw new Error('В наборе нет списка паков');
    return list.map(function (p) { return normalizePack(p); });
  }

  // ---------- план голосований (общий для сервера и лобби) ----------
  // Возвращает массив длиной rounds + 1: plan[r] — сколько изгнаний в раунде r.
  // Режимы (settings.voteMode):
  //   auto   — поровну по раундам, начиная с voteFrom; лишние — в последние раунды
  //   final  — без промежуточных голосований: все изгнания в последнем раунде
  //   custom — вручную: settings.votePlan[r - 1]; остаток добирается в последнем раунде
  // Итог всегда «подогнан» под total: в последнем раунде изгоняются все лишние,
  // а если ручной план изгоняет больше, игра просто закончится раньше.
  function planVotes(total, rounds, settings) {
    var s = settings || {};
    var plan = [], r;
    for (r = 0; r <= rounds; r++) plan.push(0);
    total = Math.max(0, total | 0);
    if (!total || rounds < 1) return plan;
    var mode = s.voteMode || 'auto';
    if (mode === 'custom') {
      var src = Array.isArray(s.votePlan) ? s.votePlan : [];
      for (r = 1; r <= rounds; r++) plan[r] = Math.max(0, (src[r - 1] | 0));
    } else if (mode === 'final') {
      plan[rounds] = total;
    } else {
      var from = Math.min(rounds, Math.max(1, (s.voteFrom | 0) || 2));
      if (rounds === 1) from = 1;
      var el = [];
      for (r = rounds; r >= from; r--) el.push(r);
      for (var i = 0; i < total; i++) plan[el[i % el.length]]++;
    }
    // подгоняем под реальное число изгнаний
    var left = total;
    for (r = 1; r <= rounds; r++) {
      var k = r === rounds ? left : Math.min(plan[r], left);
      plan[r] = k; left -= k;
    }
    return plan;
  }

  return {
    planVotes: planVotes, BUNDLE_FORMAT: BUNDLE_FORMAT, toBundle: toBundle, parsePackFile: parsePackFile,
    FORMAT: FORMAT, VERSION: VERSION, LIMITS: LIMITS, ID_RE: ID_RE, EFFECTS: EFFECTS, TARGETS: TARGETS,
    slug: slug, expandTemplate: expandTemplate, normalizePack: normalizePack, validatePack: validatePack,
    mergePacks: mergePacks, summarize: summarize, describeEffect: describeEffect,
    toXML: toXML, fromXML: fromXML, parseXML: parseXML, parsePackText: parsePackText, toJSON: toJSON
  };
});
