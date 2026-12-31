'use strict';
/*
 * Проверка движка: формат паков, REST API и полные партии ботов по WebSocket.
 *   npm test
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const Core = require('../public/js/pack-core.js');
const { createServer } = require('../server.js');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// ---------------- формат паков ----------------
function testFormat() {
  // план голосований
  const pv = (total, rounds, s) => Core.planVotes(total, rounds, s).slice(1).join(',');
  assert.strictEqual(pv(4, 5, {}), '0,1,1,1,1'); checks++;
  assert.strictEqual(pv(4, 5, { voteFrom: 4 }), '0,0,0,2,2'); checks++;
  assert.strictEqual(pv(4, 5, { voteMode: 'final' }), '0,0,0,0,4'); checks++;
  assert.strictEqual(pv(4, 5, { voteMode: 'custom', votePlan: [0, 1, 0, 1, 0] }), '0,1,0,1,2', 'остаток добирается в последнем раунде'); checks++;
  assert.strictEqual(pv(4, 5, { voteMode: 'custom', votePlan: [3, 3, 3] }), '3,1,0,0,0', 'лишнее по плану обрезается'); checks++;
  assert.strictEqual(pv(3, 1, { voteFrom: 5 }), '3'); checks++;
  assert.strictEqual(pv(0, 5, { voteMode: 'final' }), '0,0,0,0,0'); checks++;
  for (const f of fs.readdirSync(path.join(ROOT, 'packs/builtin'))) {
    const pack = Core.parsePackText(fs.readFileSync(path.join(ROOT, 'packs/builtin', f), 'utf8'));
    ok(!Core.validatePack(pack).errors.length, `пак ${f} валиден`);
    const back = Core.normalizePack(Core.fromXML(Core.toXML(pack)));
    assert.deepStrictEqual(back, pack, `XML туда-обратно: ${f}`); checks++;
    const back2 = Core.parsePackText(Core.toJSON(pack));
    assert.deepStrictEqual(back2, pack, `JSON туда-обратно: ${f}`); checks++;
  }
  const tricky = Core.parsePackText(`<?xml version="1.0"?>
    <!-- комментарий -->
    <pack id="t">
      <name>Тест &amp; &lt;проверка&gt; &#x1F600;</name>
      <categories><category id="a" name='Кат "А"'><card detail="d &quot;q&quot;"><![CDATA[<b>сырой</b> текст]]></card><card/></category></categories>
      <actions><action title="X" effect="swap" category="a" target="nonsense">t</action></actions>
    </pack>`);
  ok(tricky.name === 'Тест & <проверка> 😀', 'сущности XML');
  ok(tricky.categories[0].name === 'Кат "А"', 'атрибуты в одинарных кавычках');
  ok(tricky.categories[0].cards.length === 1 && tricky.categories[0].cards[0].text === '<b>сырой</b> текст', 'CDATA и пустые карты');
  ok(tricky.categories[0].cards[0].detail === 'd "q"', 'сущности в атрибутах');
  ok(tricky.actions[0].effect.target === 'chosen', 'недопустимая цель эффекта заменяется допустимой');
  assert.throws(() => Core.parsePackText('<pack><name>x</pack>'), /XML/); checks++;
  assert.throws(() => Core.parsePackText('{bad json'), /JSON/); checks++;
  const r = () => 0;
  ok(Core.expandTemplate('{1-1:год,года,лет}/{22-22:год,года,лет}/{11-11:год,года,лет}/{a|b}/{5-9}', r) === '1 год/22 года/11 лет/a/5', 'шаблоны');
  ok(Core.expandTemplate('{без шаблона}') === '{без шаблона}', 'не-шаблон в скобках не трогается');
}

// ---------------- REST ----------------
async function testRest(base) {
  const list = await (await fetch(base + '/api/packs')).json();
  ok(list.some((p) => p.id === 'base-ru' && p.builtin), 'список паков');
  const xml = await (await fetch(base + '/api/packs/base-ru?format=xml')).text();
  ok(xml.startsWith('<?xml') && xml.includes('<pack'), 'выгрузка XML');
  const pack = { id: 'test-pack', name: 'Тестовый', categories: [{ id: 'profession', name: 'Профессия', cards: ['Пилот', 'Повар'] }] };
  let res = await fetch(base + '/api/packs', { method: 'POST', body: JSON.stringify({ pack }) });
  const saved = await res.json();
  ok(res.ok && saved.key, 'публикация пака');
  res = await fetch(base + '/api/packs', { method: 'POST', body: JSON.stringify({ pack }) });
  ok(res.status === 400, 'чужой ключ не перезаписывает пак');
  res = await fetch(base + '/api/packs', { method: 'POST', body: JSON.stringify({ xml: Core.toXML(Core.normalizePack({ ...pack, name: 'Тестовый 2' })), key: saved.key }) });
  ok(res.ok, 'обновление пака автором (через XML)');
  // выгрузка одним файлом и восстановление
  res = await fetch(base + '/api/export');
  ok(/attachment; filename="ubezhische-packs-/.test(res.headers.get('content-disposition') || ''), 'выгрузка отдаётся файлом');
  const bundleText = await res.text();
  const bundled = Core.parsePackFile(bundleText);
  ok(bundled.length === 1 && bundled[0].id === 'test-pack' && bundled[0].name === 'Тестовый 2', 'в выгрузке только опубликованные паки');
  const allPacks = Core.parsePackFile(await (await fetch(base + '/api/export?all=1')).text());
  ok(allPacks.some((p) => p.id === 'base-ru') && allPacks.some((p) => p.id === 'test-pack'), 'выгрузка ?all=1 со встроенными');
  ok(Core.parsePackFile(Core.toXML(bundled[0]))[0].id === 'test-pack', 'parsePackFile читает одиночный XML');
  ok(Core.parsePackFile(JSON.stringify(bundled[0]))[0].id === 'test-pack', 'parsePackFile читает одиночный JSON');
  // «деплой»: сервер с пустой папкой пользовательских паков, восстанавливаем из выгрузки
  {
    const fresh = createServer({ userPacksDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ubezh-restore-')) });
    await new Promise((r) => fresh.server.listen(0, '127.0.0.1', r));
    const b2 = `http://127.0.0.1:${fresh.server.address().port}`;
    ok(!(await (await fetch(b2 + '/api/packs')).json()).some((p) => p.id === 'test-pack'), 'после «деплоя» пака нет');
    for (const p of bundled) {
      const r2 = await fetch(b2 + '/api/packs', { method: 'POST', body: JSON.stringify({ pack: p, key: saved.key }) });
      ok(r2.ok, 'пак из выгрузки публикуется заново');
    }
    ok((await (await fetch(b2 + '/api/packs')).json()).some((p) => p.id === 'test-pack' && p.name === 'Тестовый 2'), 'пак восстановлен');
    fresh.server.close();
  }
  res = await fetch(base + '/api/packs', { method: 'POST', body: JSON.stringify({ pack: { ...pack, id: 'base-ru' } }) });
  ok(res.status === 400, 'нельзя занять id встроенного пака');
  res = await fetch(base + '/api/packs/test-pack', { method: 'DELETE', headers: { 'x-pack-key': 'wrong' } });
  ok(res.status === 400, 'удаление без ключа запрещено');
  res = await fetch(base + '/api/packs/test-pack', { method: 'DELETE', headers: { 'x-pack-key': saved.key } });
  ok(res.ok, 'удаление автором');
  res = await fetch(base + '/../server.js');
  ok(res.status !== 200 || !(await res.text()).includes('createServer'), 'нет выхода за пределы public');
}

// ---------------- боты ----------------
class Bot {
  constructor(url, name, opts = {}) {
    this.url = url; this.name = name; this.opts = opts;
    this.state = null; this.token = null; this.code = null; this.errors = [];
    this.waiters = [];
    this.voteRounds = new Set(); // в каких раундах было голосование
  }
  connect() {
    return new Promise((resolve) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('open', resolve);
      this.ws.on('message', (d) => this.onMsg(JSON.parse(d.toString())));
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  onMsg(m) {
    if (m.t === 'joined') { this.token = m.token; this.code = m.code; this.id = m.playerId; }
    if (m.t === 'error') { this.errors.push(m.message); setTimeout(() => this.state && this.act(), 5); }
    if (m.t === 'state') {
      this.state = m.state;
      if (m.state.phase === 'voting' && m.state.game) this.voteRounds.add(m.state.game.round);
      this.check(); this.act();
    }
    for (const w of this.waiters.splice(0)) w(m);
  }
  next(pred) { return new Promise((res) => { const f = (m) => (pred(m) ? res(m) : this.waiters.push(f)); this.waiters.push(f); }); }

  // приватность: чужие скрытые карты и несыгранные условия не должны приходить
  check() {
    const g = this.state.game;
    if (!g) return;
    for (const p of g.participants) {
      if (p.id === this.id) continue;
      for (const c of p.cards) if (!c.revealed) ok(c.text === undefined, 'утечка скрытой карты');
      for (const a of p.actions) if (!a.used) ok(a.title === undefined && a.effect === undefined && a.text === undefined && a.alternative === undefined, 'утечка особого условия');
    }
    if (g.vote) ok(!('votes' in g.vote), 'утечка голосов');
  }

  act() {
    const st = this.state, g = st.game;
    if (!g || this.opts.passive) return;
    const me = g.participants.find((p) => p.id === this.id);
    const host = st.me.isHost;
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    // иногда играем особое условие
    if (me && me.alive && Math.random() < 0.08) {
      const a = me.actions.find((x) => !x.used);
      if (a) {
        const def = Core.EFFECTS[a.effect.type];
        if (!def.phase || def.phase === st.phase) {
          const msg = { t: 'useAction', actionId: a.id, category: pick(g.cats).id };
          if (a.effect.target === 'chosen') { const others = g.participants.filter((p) => p.alive && p.id !== this.id); msg.target = (others.length ? pick(others) : me).id; }
          const ex = g.participants.filter((p) => !p.alive);
          if (a.effect.target === 'exiled' && ex.length) msg.target = pick(ex).id;
          if (a.effect.target !== 'exiled' || ex.length) { this.send(msg); return; }
        }
      }
    }
    if (st.phase === 'reveal' && g.turn.pid === this.id) {
      const t = g.turn;
      if (t.revealed < t.required) {
        const hidden = me.cards.filter((c) => !c.revealed);
        const must = hidden.filter((c) => t.mustCats.includes(c.cat));
        this.send({ t: 'reveal', cardId: (must[0] || pick(hidden)).id });
      } else this.send({ t: 'endTurn' });
      return;
    }
    if (st.phase === 'voting' && me && me.alive && g.vote.voters.includes(this.id) && !g.vote.myVote) {
      const c = g.vote.candidates.filter((id) => id !== this.id && !g.vote.immune.includes(id));
      if (c.length) this.send({ t: 'vote', target: pick(c) });
      return;
    }
    if (host && ['intro', 'discussion', 'result'].includes(st.phase)) {
      clearTimeout(this.adv);
      this.adv = setTimeout(() => { if (this.state.phase === st.phase && this.state.version === st.version) this.send({ t: 'advance' }); }, 5);
    }
    if (host && st.phase === 'voting' && g.vote.voters.length === 0) this.send({ t: 'advance' });
  }
}

async function playGame(base, n, settings) {
  const wsUrl = base.replace('http', 'ws') + '/ws';
  const bots = [];
  for (let i = 0; i < n; i++) { const b = new Bot(wsUrl, 'Бот ' + (i + 1), { passive: true }); await b.connect(); bots.push(b); }
  const [host, ...rest] = bots;
  host.send({ t: 'create', name: host.name });
  await host.next((m) => m.t === 'joined');
  for (const b of rest) { b.send({ t: 'join', code: host.code, name: b.name }); await b.next((m) => m.t === 'joined'); }
  host.send({ t: 'settings', settings });
  await host.next((m) => m.t === 'state' && m.state.settings.rounds === settings.rounds);
  bots.forEach((b) => { b.opts.passive = false; });
  host.send({ t: 'start' });
  const watchdog = setTimeout(() => {
    console.error(`ЗАВИСАНИЕ n=${n}`, JSON.stringify(settings));
    for (const b of bots) {
      const st = b.state, g = st && st.game;
      console.error(b.name, b.id, 'ws', b.ws.readyState, 'phase', st && st.phase, 'v', st && st.version, 'turn', g && g.turn && JSON.stringify({ pid: g.turn.pid, r: g.turn.revealed, q: g.turn.required }), 'vote', g && g.vote && JSON.stringify(g.vote), 'err', b.errors.slice(-3).join(' | '));
    }
    console.error(host.state.log.slice(-12).map((l) => l.text).join('\n'));
    process.exit(2);
  }, 15000);

  // посреди игры один бот переподключается
  if (n > 3) {
    await rest[1].next((m) => m.t === 'state' && m.state.game && m.state.game.round >= 2);
    const b = rest[1];
    b.ws.close();
    await new Promise((r) => setTimeout(r, 20));
    await b.connect();
    b.send({ t: 'resume', code: b.code, token: b.token });
    await b.next((m) => m.t === 'state');
  }

  const fin = await Promise.race([
    host.next((m) => m.t === 'state' && m.state.phase === 'final'),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`партия на ${n} игроков зависла, фаза: ${host.state && host.state.phase}`)), 20000))
  ]);
  clearTimeout(watchdog);
  const g = fin.state.game;
  const alive = g.participants.filter((p) => p.alive).length;
  ok(alive <= g.capacity && alive >= 1, `в бункере ${alive} при ${g.capacity} местах`);
  ok(g.participants.every((p) => p.cards.every((c) => c.revealed && c.text)), 'в финале всё раскрыто');
  const unexpected = bots.flatMap((b) => b.errors).filter((e) => !/Нечего раскрывать|нет характеристики|Нужно хотя бы две|Все карты бункера|нет другой катастрофы|Сейчас не|только во время|Голосуют только|Изгнанные|Выберите|изгнанн|У одного из игроков|иммунитет|Сейчас нет голосования|уже использована|уже раскрыт|Карта не найдена|не ваш ход|Идёт раскрытие|нечего продолжать/.test(e));
  ok(!unexpected.length, 'неожиданные ошибки: ' + unexpected.join(' | '));
  // план голосований соблюдается: в раундах с нулём по плану голосования не было
  const vr = [...host.voteRounds];
  if (settings.voteMode === 'final') ok(vr.every((r) => r === settings.rounds), `final: голосования в раундах ${vr}`);
  if (settings.voteMode === 'custom') {
    for (const r of vr) ok(r === settings.rounds || (settings.votePlan[r - 1] | 0) > 0, `custom: лишнее голосование в раунде ${r} (${vr})`);
  }
  if (!settings.voteMode || settings.voteMode === 'auto') ok(vr.every((r) => r >= Math.min(settings.voteFrom || 2, settings.rounds)), `auto: голосование раньше раунда ${settings.voteFrom || 2} (${vr})`);
  // возврат в лобби и вторая партия возможны
  host.send({ t: 'newGame' });
  await host.next((m) => m.t === 'state' && m.state.phase === 'lobby');
  bots.forEach((b) => b.ws.close());
  return { rounds: g.round, alive, capacity: g.capacity };
}

(async () => {
  testFormat();
  console.log('✓ формат паков');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ubezh-'));
  fs.mkdirSync(path.join(tmp, 'builtin'));
  for (const f of fs.readdirSync(path.join(ROOT, 'packs/builtin'))) fs.copyFileSync(path.join(ROOT, 'packs/builtin', f), path.join(tmp, 'builtin', f));
  const { server } = createServer({ packsDir: tmp });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  await testRest(base);
  console.log('✓ REST API паков');

  const settings = { rounds: 5, actionsPerPlayer: 2, packs: ['base-ru', 'space-expansion'] };
  for (const n of [2, 3, 4, 6, 8, 12, 16]) {
    for (let k = 0; k < 6; k++) {
      const vote = [{}, {}, {}, { voteMode: 'final' }, { voteMode: 'custom', votePlan: [1, 0, 2, 0, 0] }, { voteMode: 'auto', voteFrom: 4 }][k];
      const r = await playGame(base, n, { ...settings, tieBreak: k === 2 ? 'none' : 'random', rounds: k === 1 ? 3 : 5, ...vote });
      if (k === 0) console.log(`✓ партия на ${n}: раундов ${r.rounds}, в бункере ${r.alive}/${r.capacity}`);
    }
  }
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nВсе проверки пройдены (${checks}).`);
  process.exit(0);
})().catch((e) => { console.error('✗', e.message); process.exit(1); });
