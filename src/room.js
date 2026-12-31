'use strict';
/*
 * Игровая комната: игроки, настройки, фазы партии, голосование, особые условия.
 * Сервер авторитарный: клиенты получают только то, что им положено видеть (см. view()).
 */
const crypto = require('crypto');
const Core = require('../public/js/pack-core.js');
const ActionRules = require('../public/js/action-rules.js');

const DEFAULT_SETTINGS = {
  packs: [],
  rounds: 5,            // сколько раундов раскрытия
  capacity: 0,          // мест в бункере; 0 — авто (половина игроков)
  revealsFirstRound: 2, // карт за ход в 1-м раунде (включая обязательные)
  revealsPerRound: 1,   // карт за ход в остальных раундах
  actionsPerPlayer: 2,  // особых условий на игрока
  turnTime: 0,          // секунд на ход (0 — без таймера)
  discussionTime: 0,    // секунд на обсуждение
  voteTime: 0,          // секунд на голосование
  revealOnExile: true,  // изгнанный раскрывает все карты
  tieBreak: 'random',   // повторная ничья: 'random' — жребий, 'none' — никто не изгнан
  voteMode: 'auto',     // план голосований: 'auto' | 'final' (только в последнем раунде) | 'custom'
  voteFrom: 2,          // auto: с какого раунда начинаются голосования
  votePlan: [],         // custom: изгнаний по раундам, [раунд 1, раунд 2, …]
  threats: 1,           // сколько угроз открыть в финале
  maxPlayers: 16
};
const NUM_LIMITS = {
  rounds: [1, 12], capacity: [0, 30], revealsFirstRound: [1, 5], revealsPerRound: [0, 5], actionsPerPlayer: [0, 4],
  voteFrom: [1, 12], turnTime: [0, 600], discussionTime: [0, 3600], voteTime: [0, 600], threats: [0, 3], maxPlayers: [2, 30]
};
const ACTION_PHASES = ['intro', 'reveal', 'discussion', 'voting', 'result'];

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };
const rand = (n) => (n <= 1 ? 0 : crypto.randomInt(n));
const expand = (t) => Core.expandTemplate(t || '', rand);
const uid = (prefix) => prefix + crypto.randomBytes(6).toString('hex');
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function clampInt(v, min, max, def) {
  let n = parseInt(v, 10);
  if (Number.isNaN(n)) n = def;
  return Math.min(max, Math.max(min, n));
}
function cleanText(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

class Deck {
  constructor(items) { this.items = items || []; this.pile = []; }
  draw() {
    if (!this.items.length) return null;
    if (!this.pile.length) this.pile = shuffle(this.items.slice());
    return this.pile.pop();
  }
}

class Room {
  constructor(code, { packStore, onChange } = {}) {
    this.code = code;
    this.packStore = packStore;
    this.onChange = onChange || (() => {});
    this.players = new Map();
    this.seats = [];
    this.hostId = null;
    this.settings = { ...DEFAULT_SETTINGS, packs: packStore ? packStore.defaultPackIds() : [] };
    this.customPacks = new Map();
    this.phase = 'lobby';
    this.g = null;
    this.chat = [];
    this.log = [];
    this.timer = null;
    this.deadline = 0;
    this.version = 0;
    this.lastActivity = Date.now();
  }

  // ================= игроки =================
  name(pid) { const p = this.players.get(pid); return p ? p.name : '???'; }
  uniqueName(base) {
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 2; ; i++) { const n = `${base.slice(0, 20)} ${i}`; if (!taken.has(n.toLowerCase())) return n; }
  }
  activeCount() { return [...this.players.values()].filter((p) => !p.spectator && !p.left).length; }

  addPlayer(rawName) {
    if (this.players.size >= 60) fail('Комната переполнена');
    const name = this.uniqueName(cleanText(rawName, 24) || 'Игрок');
    const p = { id: uid('p'), token: crypto.randomBytes(18).toString('hex'), name, connected: false, spectator: false, left: false, lastChat: 0, awaySince: 0 };
    if (this.phase !== 'lobby' || this.activeCount() >= this.settings.maxPlayers) p.spectator = true;
    this.players.set(p.id, p);
    this.seats.push(p.id);
    if (!this.hostId) this.hostId = p.id;
    this.addLog(`${p.name} входит в комнату${p.spectator ? ' как зритель' : ''}`);
    return p;
  }
  findByToken(token) {
    for (const p of this.players.values()) if (token && p.token === token) return p;
    return null;
  }
  setConnected(pid, on) {
    const p = this.players.get(pid);
    if (!p) return;
    p.connected = on;
    p.awaySince = on ? 0 : Date.now();
    if (on) p.left = false;
    this.lastActivity = Date.now();
  }
  removePlayer(pid) {
    this.players.delete(pid);
    this.seats = this.seats.filter((id) => id !== pid);
    if (this.hostId === pid) this.pickNewHost();
  }
  leave(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    this.addLog(`${p.name} покидает комнату`);
    const inGame = this.g && this.g.ps[pid];
    if (inGame) { p.left = true; p.connected = false; p.awaySince = Date.now(); if (this.hostId === pid) this.pickNewHost(); }
    else this.removePlayer(pid);
    this.changed();
  }
  pickNewHost() {
    const next = this.seats.map((id) => this.players.get(id)).find((p) => p && p.connected && !p.left && p.id !== this.hostId);
    if (next) { this.hostId = next.id; this.addLog(`Ведущий теперь — ${next.name}`); }
    else if (!this.players.has(this.hostId)) this.hostId = this.seats[0] || null;
  }
  // Вызывается сервером раз в несколько секунд.
  tick() {
    const host = this.players.get(this.hostId);
    if (host && !host.connected && host.awaySince && Date.now() - host.awaySince > 30000) {
      const before = this.hostId;
      this.pickNewHost();
      if (before !== this.hostId) this.changed();
    }
  }

  addChat(pid, text) {
    const p = this.players.get(pid);
    text = cleanText(text, 400);
    if (!text) return;
    const now = Date.now();
    if (now - p.lastChat < 400) fail('Не так быстро');
    p.lastChat = now;
    this.chat.push({ id: uid('m'), from: pid, name: p.name, text, ts: now });
    if (this.chat.length > 150) this.chat.splice(0, this.chat.length - 150);
  }
  addLog(text) {
    this.log.push({ ts: Date.now(), text });
    if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
  }
  changed() { this.version++; this.lastActivity = Date.now(); this.onChange(this); }

  // ================= паки и настройки =================
  getPack(id) {
    if (typeof id !== 'string') return null;
    if (id.startsWith('room:')) return this.customPacks.get(id) || null;
    return this.packStore ? this.packStore.get(id) : null;
  }
  availablePacks() {
    const list = this.packStore ? this.packStore.list() : [];
    for (const [id, pack] of this.customPacks) list.push(Core.summarize(pack, { id, room: true }));
    return list;
  }
  addRoomPack(raw) {
    if (this.phase !== 'lobby') fail('Паки можно менять только в лобби');
    const pack = Core.normalizePack(raw);
    const v = Core.validatePack(pack);
    if (v.errors.length) fail('Пак не прошёл проверку: ' + v.errors.slice(0, 3).join('; '));
    const id = 'room:' + pack.id;
    this.customPacks.set(id, pack);
    if (!this.settings.packs.includes(id)) this.settings.packs.push(id);
    this.addLog(`Загружен пак для этой комнаты: ${pack.name}`);
  }
  setSettings(s) {
    if (this.phase !== 'lobby') fail('Настройки меняются только в лобби');
    if (!s || typeof s !== 'object') return;
    for (const [k, [min, max]] of Object.entries(NUM_LIMITS)) if (s[k] !== undefined) this.settings[k] = clampInt(s[k], min, max, this.settings[k]);
    if (s.revealOnExile !== undefined) this.settings.revealOnExile = !!s.revealOnExile;
    if (s.tieBreak !== undefined) this.settings.tieBreak = s.tieBreak === 'none' ? 'none' : 'random';
    if (s.voteMode !== undefined) this.settings.voteMode = ['auto', 'final', 'custom'].includes(s.voteMode) ? s.voteMode : 'auto';
    if (Array.isArray(s.votePlan)) this.settings.votePlan = s.votePlan.slice(0, NUM_LIMITS.rounds[1]).map((v) => clampInt(v, 0, 30, 0));
    if (Array.isArray(s.packs)) this.settings.packs = [...new Set(s.packs)].filter((id) => this.getPack(id)).slice(0, 20);
  }

  // ================= ход игры =================
  aliveIds() { return this.g ? this.g.participants.filter((id) => this.g.ps[id].alive) : []; }
  catName(id) { const c = this.g && this.g.cats.find((x) => x.id === id); return c ? c.name : id; }

  setTimer(seconds, fn) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = 0;
    if (!seconds) return;
    this.deadline = Date.now() + seconds * 1000;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deadline = 0;
      try { fn(); } catch (e) { if (!(e instanceof GameError)) console.error(e); }
      this.changed();
    }, seconds * 1000);
  }
  dispose() { this.setTimer(0); }

  drawText(deck) {
    const c = deck.draw();
    return c ? { title: expand(c.title), text: expand(c.text) } : null;
  }
  makeCard(catId) {
    const src = this.g.decks[catId].draw();
    return { id: uid('c'), cat: catId, text: expand(src.text), detail: src.detail ? expand(src.detail) : '', revealed: false };
  }

  start() {
    if (this.phase !== 'lobby') fail('Игра уже идёт');
    const ids = this.seats.filter((id) => { const p = this.players.get(id); return p && !p.spectator && !p.left; });
    if (ids.length < 2) fail('Нужно минимум 2 игрока (лучше 6–16)');
    const packs = this.settings.packs.map((id) => this.getPack(id)).filter(Boolean);
    if (!packs.length) fail('Выберите хотя бы один пак');
    const merged = Core.mergePacks(packs);
    if (!merged.categories.length) fail('В выбранных паках нет характеристик');
    const s = this.settings;
    const capacity = s.capacity > 0 ? Math.min(s.capacity, ids.length - 1) : Math.floor(ids.length / 2);
    const g = this.g = {
      cats: merged.categories.map(({ id, name, icon, count, revealFirst }) => ({ id, name, icon, count, revealFirst })),
      decks: {},
      actionDeck: new Deck(merged.actions),
      catastropheDeck: new Deck(merged.catastrophes),
      bunkerDeck: new Deck(merged.bunker),
      participants: ids,
      ps: {},
      round: 0,
      rounds: s.rounds,
      capacity: Math.max(1, capacity),
      plan: [],
      done: {},
      turn: null,
      vote: null,
      result: null,
      pendingRevote: null,
      // Прогноз видит настоящую угрозу. До финала массив не выдаётся в общем состоянии.
      threats: shuffle(merged.threats.slice()).slice(0, s.threats).map(t => ({ title: expand(t.title), text: expand(t.text) })),
      catastrophe: null,
      bunker: []
    };
    for (const c of merged.categories) g.decks[c.id] = new Deck(c.cards);
    g.catastrophe = this.drawText(g.catastropheDeck) || { title: 'Неизвестная катастрофа', text: 'Мир за стенами бункера больше не пригоден для жизни.' };
    // карты бункера: по одной на раунд, без повторов
    g.bunker = shuffle(merged.bunker.slice()).slice(0, s.rounds).map((b) => ({ id: uid('b'), title: expand(b.title), text: expand(b.text), revealed: false }));
    for (const pid of ids) {
      const cards = [];
      for (const c of g.cats) for (let k = 0; k < c.count; k++) cards.push(this.makeCard(c.id));
      const actions = [];
      for (let k = 0; k < s.actionsPerPlayer && merged.actions.length; k++) {
        const a = g.actionDeck.draw();
        const card = { id: uid('a'), title: expand(a.title), text: expand(a.text), effect: { ...a.effect }, used: false };
        if (a.alternative) card.alternative = { text: expand(a.alternative.text), effect: { ...a.alternative.effect } };
        actions.push(card);
      }
      g.ps[pid] = { alive: true, cards, actions, exiledRound: 0, notes: [], demand: null };
    }
    g.plan = Core.planVotes(ids.length - g.capacity, s.rounds, s);
    this.chat.push({ id: uid('m'), system: true, text: '— Новая партия —', ts: Date.now() });
    this.log = [];
    this.addLog(`Игра началась: ${ids.length} игроков, мест в бункере — ${g.capacity}`);
    this.addLog(`Катастрофа: ${g.catastrophe.title}`);
    this.phase = 'intro';
  }

  // План изгнаний по раундам считает Core.planVotes (см. настройки voteMode/voteFrom/votePlan).
  votesLeftThisRound() {
    const g = this.g;
    if (!g) return 0;
    const excess = this.aliveIds().length - g.capacity;
    if (excess <= 0) return 0;
    if (g.round >= g.rounds) return excess;
    return Math.max(0, Math.min((g.plan[g.round] || 0) - (g.done[g.round] || 0), excess));
  }

  advance() {
    switch (this.phase) {
      case 'intro': return this.startRound(1);
      case 'reveal': return fail('Идёт раскрытие карт: дождитесь конца ходов или пропустите ход');
      case 'discussion': return this.votesLeftThisRound() > 0 ? this.startVote() : this.nextRoundOrFinish();
      case 'voting': return this.tally();
      case 'result': return this.afterResult();
      default: return fail('Сейчас нечего продолжать');
    }
  }

  startRound(r) {
    const g = this.g;
    g.round = r;
    g.result = null;
    const b = g.bunker.find((x) => !x.revealed);
    if (b) { b.revealed = true; this.addLog(`Открыта карта бункера: ${b.title}`); }
    const alive = this.aliveIds();
    const k = (r - 1) % alive.length;
    g.turn = { order: alive.slice(k).concat(alive.slice(0, k)), index: -1, revealed: 0, required: 0 };
    this.addLog(`— Раунд ${r} —`);
    this.phase = 'reveal';
    this.nextTurn();
  }
  currentTurnPid() {
    const t = this.g && this.g.turn;
    return this.phase === 'reveal' && t ? t.order[t.index] : null;
  }
  hiddenCards(pid) { return this.g.ps[pid].cards.filter((c) => !c.revealed); }
  mustRevealCats() { return this.g.round === 1 ? this.g.cats.filter((c) => c.revealFirst).map((c) => c.id) : []; }

  nextTurn() {
    const g = this.g, t = g.turn;
    t.index++;
    while (t.index < t.order.length && !g.ps[t.order[t.index]].alive) t.index++;
    if (t.index >= t.order.length) return this.startDiscussion();
    const pid = t.order[t.index];
    t.revealed = 0;
    const per = g.round === 1 ? this.settings.revealsFirstRound : this.settings.revealsPerRound;
    t.required = Math.min(per, this.hiddenCards(pid).length);
    this.setTimer(this.settings.turnTime, () => this.finishTurn(true));
  }

  reveal(pid, cardId) {
    if (this.phase !== 'reveal') fail('Сейчас нельзя раскрывать карты');
    if (this.currentTurnPid() !== pid) fail('Сейчас не ваш ход');
    const g = this.g, t = g.turn;
    if (t.revealed >= t.required) fail('В этом ходу карты уже раскрыты — завершите ход');
    const card = g.ps[pid].cards.find((c) => c.id === cardId);
    if (!card) fail('Карта не найдена');
    if (card.revealed) fail('Карта уже раскрыта');
    const must = this.mustRevealCats();
    if (must.length && !must.includes(card.cat)) {
      const pending = this.hiddenCards(pid).filter((c) => must.includes(c.cat)).length;
      if (pending >= t.required - t.revealed) fail('В первом раунде сначала раскройте: ' + must.map((id) => this.catName(id)).join(', '));
    }
    this.doReveal(pid, card, false);
    t.revealed++;
  }
  doReveal(pid, card, auto) {
    card.revealed = true;
    this.resolveDemand(pid);
    this.addLog(`${this.name(pid)} раскрывает «${this.catName(card.cat)}»: ${card.text}${auto ? ' (автоматически)' : ''}`);
  }
  autoReveal(pid) {
    const t = this.g.turn, must = this.mustRevealCats();
    while (t.revealed < t.required) {
      const hidden = this.hiddenCards(pid);
      if (!hidden.length) break;
      const forced = hidden.filter((c) => must.includes(c.cat));
      const card = forced.length ? forced[0] : hidden[rand(hidden.length)];
      this.doReveal(pid, card, true);
      t.revealed++;
    }
  }
  endTurn(pid) {
    if (this.phase !== 'reveal') fail('Сейчас не фаза раскрытия');
    if (this.currentTurnPid() !== pid) fail('Сейчас не ваш ход');
    const t = this.g.turn;
    if (t.revealed < t.required) fail(`Раскройте ещё карт: ${t.required - t.revealed}`);
    this.nextTurn();
  }
  // Ход завершается за игрока (таймер или ведущий): недостающие карты раскрываются случайно.
  finishTurn(byTimer) {
    if (this.phase !== 'reveal') fail('Сейчас не фаза раскрытия');
    const pid = this.currentTurnPid();
    this.autoReveal(pid);
    this.addLog(`Ход ${this.name(pid)} завершён ${byTimer ? 'по таймеру' : 'ведущим'}`);
    this.nextTurn();
  }

  startDiscussion() {
    this.g.turn = null;
    this.phase = 'discussion';
    const votes = this.votesLeftThisRound();
    this.addLog(votes > 0 ? `Обсуждение. Голосований в этом раунде: ${votes}` : 'Обсуждение. В этом раунде без голосования');
    this.setTimer(this.settings.discussionTime, () => (this.votesLeftThisRound() > 0 ? this.startVote() : this.nextRoundOrFinish()));
  }
  nextRoundOrFinish() {
    if (this.aliveIds().length <= this.g.capacity) return this.finish();
    return this.startRound(this.g.round + 1);
  }

  startVote(restrict) {
    const g = this.g;
    const alive = this.aliveIds();
    g.result = null;
    const muted = alive.filter(id => g.ps[id].demand);
    for (const id of muted) g.ps[id].demand = null;
    g.vote = {
      id: uid('v'), candidates: restrict ? restrict.filter((id) => g.ps[id].alive) : alive.slice(),
      votes: {}, revote: !!restrict, immune: [], double: [], muted, shield: [], open: false
    };
    this.phase = 'voting';
    if (muted.length) this.addLog('Пропускают голосование после ультиматума: ' + muted.map(id => this.name(id)).join(', '));
    if (!alive.some(id => this.canVote(id))) return this.tally();
    this.addLog(restrict ? `Повторное голосование: ${g.vote.candidates.map((id) => this.name(id)).join(', ')}` : 'Голосование началось');
    this.setTimer(this.settings.voteTime, () => this.tally());
  }
  canVote(pid) {
    const v = this.g.vote;
    return this.g.ps[pid].alive && !v.muted.includes(pid) && v.candidates.some((c) => c !== pid && !v.immune.includes(c));
  }
  castVote(pid, target) {
    if (this.phase !== 'voting') fail('Сейчас нет голосования');
    const g = this.g, v = g.vote;
    if (!g.ps[pid] || !g.ps[pid].alive) fail('Голосуют только игроки в бункере');
    if (v.muted.includes(pid)) fail('Вы пропускаете это голосование');
    if (target === pid) fail('Нельзя голосовать против себя');
    if (!v.candidates.includes(target)) fail('Этот игрок не участвует в голосовании');
    if (v.immune.includes(target)) fail('У этого игрока иммунитет');
    v.votes[pid] = target;
    if (this.aliveIds().every((id) => v.votes[id] || !this.canVote(id))) this.tally();
  }
  voteCounts() {
    const g = this.g, v = g.vote;
    const counts = new Map();
    for (const [voter, target] of Object.entries(v.votes)) {
      if (!g.ps[voter] || !g.ps[voter].alive) continue;
      if (v.immune.includes(target) || !v.candidates.includes(target)) continue;
      if (!counts.has(target)) counts.set(target, { id: target, votes: 0, voters: [] });
      const e = counts.get(target);
      e.votes += v.double.includes(voter) ? 2 : 1;
      e.voters.push(voter);
    }
    for (const id of v.shield) {
      const entry = counts.get(id);
      if (entry) { entry.votes--; entry.shielded = true; }
    }
    return [...counts.values()].sort((a, b) => b.votes - a.votes);
  }
  tally() {
    if (this.phase !== 'voting') fail('Сейчас нет голосования');
    const g = this.g, v = g.vote;
    const tally = this.voteCounts();
    const result = { tally, exiled: null, tie: null, note: '', round: g.round };
    const done = () => { g.done[g.round] = (g.done[g.round] || 0) + 1; };
    if (!tally.length || !tally[0].votes) { result.note = 'Голосов нет — никто не изгнан'; done(); }
    else {
      const top = tally.filter((e) => e.votes === tally[0].votes).map((e) => e.id);
      if (top.length === 1) { result.exiled = top[0]; done(); }
      else if (!v.revote) { result.tie = top; result.note = 'Ничья. После оправданий — повторное голосование между ними'; g.pendingRevote = top; }
      else if (this.settings.tieBreak === 'random') { result.exiled = top[rand(top.length)]; result.note = 'Снова ничья — изгнанный выбран жребием'; done(); }
      // в последнем раунде лишних нужно убрать обязательно, иначе ничьи будут повторяться бесконечно
      else if (g.round >= g.rounds) { result.exiled = top[rand(top.length)]; result.note = 'Снова ничья в последнем раунде — изгнанный выбран жребием'; done(); }
      else { result.note = 'Снова ничья — никто не изгнан'; done(); }
    }
    if (result.exiled) this.exile(result.exiled);
    else this.addLog(result.note);
    g.vote = null;
    g.result = result;
    this.phase = 'result';
    this.setTimer(0);
  }
  exile(pid) {
    const ps = this.g.ps[pid];
    ps.demand = null;
    ps.alive = false;
    ps.exiledRound = this.g.round;
    if (this.settings.revealOnExile) ps.cards.forEach((c) => { c.revealed = true; });
    this.addLog(`${this.name(pid)} изгоняется из бункера`);
  }
  afterResult() {
    const g = this.g;
    if (this.aliveIds().length <= g.capacity) return this.finish();
    if (g.pendingRevote) { const t = g.pendingRevote; g.pendingRevote = null; return this.startVote(t); }
    if (this.votesLeftThisRound() > 0) return this.startVote();
    return this.startRound(g.round + 1);
  }

  finish() {
    const g = this.g;
    this.setTimer(0);
    this.phase = 'final';
    g.turn = null; g.vote = null; g.pendingRevote = null;
    for (const ps of Object.values(g.ps)) ps.cards.forEach((c) => { c.revealed = true; });
    g.bunker.forEach((b) => { b.revealed = true; });
    for (const ps of Object.values(g.ps)) ps.demand = null;
    const alive = this.aliveIds().map((id) => this.name(id));
    this.addLog(`Игра окончена. В бункере: ${alive.join(', ') || 'никого'}`);
  }
  resetToLobby() {
    this.setTimer(0);
    for (const p of [...this.players.values()]) if (p.left) this.removePlayer(p.id);
    this.g = null;
    this.phase = 'lobby';
    this.addLog('Ведущий вернул всех в лобби');
  }

  // ================= особые условия =================
  // Побочные раскрытия не расходуют обычный ход, но нельзя требовать больше карт, чем осталось.
  syncReveals() {
    const pid = this.currentTurnPid();
    if (pid) {
      const t = this.g.turn;
      t.required = Math.min(t.required, t.revealed + this.hiddenCards(pid).length);
    }
    for (const id of this.aliveIds()) this.resolveDemand(id);
  }

  resolveDemand(pid) {
    const p = this.g.ps[pid], d = p.demand;
    if (d && p.cards.filter(c => c.cat === d.cat && c.revealed).length > d.openBefore) {
      p.demand = null;
      this.addLog(this.name(pid) + ' выполнил ультиматум и сохранил голос');
    }
  }

  // В старых паках у игрока может быть до пяти карт одной категории.
  // Без id сохраняем выбор первой карты. Устаревший id не заменяем другой картой.
  selectedCard(cards, cat, revealed, cardId) {
    const card = cards.find(c => c.cat === cat && (revealed === undefined || c.revealed === revealed) &&
      (cardId === undefined || c.id === cardId));
    if (!card) fail('Карта изменилась. Выберите её заново');
    return card;
  }

  answerDemand(pid, demandId, cardId) {
    const p = this.g && this.g.ps[pid];
    if (!p || !p.alive || !p.demand || p.demand.id !== demandId) fail('Этот ультиматум уже не действует');
    const card = this.selectedCard(p.cards, p.demand.cat, false, cardId);
    this.doReveal(pid, card, false);
    this.syncReveals();
  }

  nextBunkerCard() {
    const g = this.g;
    // Не заменяем комнату ею же. За два прохода посмотрим и остаток, и всю следующую стопку.
    for (let i = 0; i < g.bunkerDeck.items.length * 2; i++) {
      const c = this.drawText(g.bunkerDeck);
      if (!g.bunker.some(b => c.title === b.title && c.text === b.text)) return { ...c, id: uid('b'), revealed: true };
    }
    fail('Все карты бункера уже открыты');
  }

  swapCards(left, right, cat) {
    const x = this.g.ps[left].cards, y = this.g.ps[right].cards;
    const i = x.findIndex(c => c.cat === cat), j = y.findIndex(c => c.cat === cat);
    if (i < 0 || j < 0) fail('У одного из игроков нет такой карты');
    [x[i], y[j]] = [y[j], x[i]];
    x[i].revealed = y[j].revealed = true;
    return this.name(left) + ' и ' + this.name(right) + ' меняются картами «' + this.catName(cat) + '»: «' + x[i].text + '» ↔ «' + y[j].text + '»';
  }

  // Сервер повторно проверяет выбранные параметры по актуальному состоянию, а не по снимку открытой формы.
  playSpecial(pid, action, eff, cat, target, opts) {
    const g = this.g, me = g.ps[pid], v = g.vote;
    const plan = ActionRules.plan(this.view(pid), eff);
    if (plan.reason) fail(plan.reason);
    const option = plan.options.find(o => o.category === cat);
    if (!option) fail('Эта характеристика сейчас недоступна');
    if (target && !option.targets.includes(target)) fail('Выберите подходящего игрока');
    const second = opts.secondTarget;
    if (Core.EFFECTS[eff.type].pair && (target === second || !option.targets.includes(second))) {
      fail('Выберите двух разных игроков');
    }

    const other = g.ps[target], tn = target && this.name(target);
    const note = (to, text) => {
      const notes = g.ps[to].notes;
      notes.push({ round: g.round, title: action.title, text });
      if (notes.length > 60) notes.shift();
    };
    const describe = card => card.text + (card.detail ? ' — ' + card.detail : '');
    switch (eff.type) {
      case 'peek':
      case 'confide': {
        const send = eff.type === 'confide';
        const owner = send ? pid : target;
        const card = this.selectedCard(g.ps[owner].cards, cat, false, send ? opts.cardId : undefined);
        note(send ? target : pid, this.name(owner) + ' · ' + this.catName(cat) + ' — ' + describe(card));
        return send ? 'личное сообщение для ' + tn : 'тайная проверка игрока ' + tn;
      }
      case 'peek_action':
      case 'steal': {
        const hand = other.actions.filter(a => !a.used);
        const card = hand[rand(hand.length)];
        if (eff.type === 'peek_action') {
          note(pid, tn + ' · ' + card.title + ' — ' + card.text + (card.alternative ? ' / ' + card.alternative.text : ''));
          return 'подсмотрено действие игрока ' + tn;
        }
        other.actions.splice(other.actions.indexOf(card), 1);
        me.actions.push({ ...card, id: uid('a') });
        return 'забирает случайное действие у ' + tn;
      }
      case 'scout':
      case 'forecast': {
        const card = eff.type === 'scout' ? g.bunker.find(b => !b.revealed) : g.threats[0];
        note(pid, card.title + ' — ' + card.text);
        return 'получена личная подсказка';
      }
      case 'copy': {
        const source = this.selectedCard(other.cards, cat, true, opts.cardId);
        const replace = this.selectedCard(me.cards, cat, undefined, opts.replaceId);
        me.cards[me.cards.indexOf(replace)] = { ...source, id: uid('c') };
        return 'копирует у ' + tn + ' «' + this.catName(cat) + '»: ' + source.text;
      }
      case 'exchange': return this.swapCards(target, second, cat);
      case 'renovate': {
        const i = g.bunker.findIndex(b => b.revealed && b.id === opts.bunkerId);
        if (i < 0) fail('Выберите открытую карту бункера');
        const old = g.bunker[i];
        g.bunker[i] = this.nextBunkerCard();
        return 'перестройка: «' + old.title + '» → «' + g.bunker[i].title + '»';
      }
      case 'ultimatum':
        other.demand = { id: uid('d'), cat, by: pid, openBefore: other.cards.filter(c => c.cat === cat && c.revealed).length };
        return tn + ' открывает «' + this.catName(cat) + '» до ближайшего голосования или пропускает его';
      case 'silence':
        v.muted.push(target);
        delete v.votes[target];
        return tn + ' пропускает это голосование';
      case 'duel':
        v.duel = true;
        v.candidates = [target, second];
        for (const id of Object.keys(v.votes)) if (!v.candidates.includes(v.votes[id])) delete v.votes[id];
        return 'дуэль: ' + tn + ' и ' + this.name(second);
      case 'shield':
        v.shield.push(target);
        return 'на один голос меньше против ' + tn;
      case 'open_vote':
        v.open = true;
        return 'до подсчёта виден каждый голос';
      case 'survey':
        note(pid, 'На момент проверки: ' + this.voteCounts().map(e => this.name(e.id) + ' — ' + e.votes).join(', '));
        return 'тайно проверяет промежуточный счёт';
      case 'rescue':
        this.exile(pid);
        other.alive = true;
        other.exiledRound = 0;
        return 'уступает своё место игроку ' + tn;
      default: fail('Неизвестный эффект');
    }
  }

  useAction(pid, actionId, opts = {}) {
    if (!ACTION_PHASES.includes(this.phase)) fail('Сейчас нельзя использовать особые условия');
    const g = this.g, me = g.ps[pid];
    if (!me) fail('Вы не участвуете в этой партии');
    if (!me.alive) fail('Изгнанные игроки не используют особые условия');
    const a = me.actions.find((x) => x.id === actionId);
    if (!a) fail('Карта не найдена');
    if (a.used) fail('Эта карта уже использована');
    const modeIndex = opts.mode === undefined ? 0 : opts.mode;
    if (modeIndex !== 0 && (modeIndex !== 1 || !a.alternative)) fail('Такого варианта у карты нет');
    const play = modeIndex ? a.alternative : a;
    const eff = play.effect || { type: 'manual' };
    const def = Core.EFFECTS[eff.type];
    if (!def) fail('Неизвестный эффект');
    if (opts.voteId && opts.voteId !== g.vote?.id) fail('Это голосование уже завершено');
    if (def.phase && def.phase !== this.phase) {
      fail(def.phase === 'result' ? 'Дождитесь итога голосования' : 'Эту карту можно сыграть только во время голосования');
    }

    let cat = null;
    if (def.category) {
      cat = eff.category && eff.category !== '*' ? eff.category : opts.category;
      if (!g.cats.find((c) => c.id === cat)) fail(eff.category && eff.category !== '*' ? `В игре нет характеристики «${eff.category}» — карта не сработает` : 'Выберите характеристику');
    }
    const mode = eff.target || def.targets[0] || null;
    let target = null;
    if (mode === 'self') target = pid;
    if (mode === 'chosen') {
      target = opts.target;
      if (typeof target !== 'string' || !g.participants.includes(target) || !g.ps[target] || !g.ps[target].alive) fail('Выберите игрока в бункере');
      if (target === pid && ['swap', 'reveal'].includes(eff.type)) fail('Выберите другого игрока');
    }
    if (mode === 'exiled') {
      target = opts.target;
      if (typeof target !== 'string' || !g.participants.includes(target) || g.ps[target].alive) fail('Выберите изгнанного игрока');
    }
    const cn = cat ? `«${this.catName(cat)}»` : '';
    const tn = target ? this.name(target) : '';
    let desc = '';

    switch (eff.type) {
      case 'reroll': {
        const targets = mode === 'all' ? this.aliveIds() : [target];
        for (const t of targets) {
          const cards = g.ps[t].cards;
          const idxs = cards.map((c, i) => (c.cat === cat ? i : -1)).filter((i) => i >= 0);
          if (!idxs.length) continue;
          const i = idxs[rand(idxs.length)];
          const fresh = this.makeCard(cat);
          fresh.revealed = cards[i].revealed;
          cards[i] = fresh;
        }
        desc = mode === 'all' ? `у всех заменены карты ${cn}` : `заменена карта ${cn} у ${tn}`;
        break;
      }
      case 'swap':
        desc = this.swapCards(pid, target, cat);
        break;
      case 'reveal': {
        const targets = mode === 'all' ? this.aliveIds() : [target];
        const opened = [];
        for (const t of targets) {
          const c = g.ps[t].cards.find((k) => k.cat === cat && !k.revealed);
          if (c) { c.revealed = true; opened.push(`${this.name(t)} — ${c.text}`); }
        }
        if (!opened.length) fail('Нечего раскрывать: эти карты уже открыты');
        desc = `раскрыта карта ${cn}: ${opened.join('; ')}`;
        break;
      }
      case 'shuffle': {
        const slots = [];
        for (const t of this.aliveIds()) g.ps[t].cards.forEach((c, i) => { if (c.cat === cat && c.revealed) slots.push({ t, i }); });
        if (slots.length < 2) fail('Нужно хотя бы две раскрытые карты этой характеристики');
        const pool = shuffle(slots.map((s) => g.ps[s.t].cards[s.i]));
        slots.forEach((s, k) => { g.ps[s.t].cards[s.i] = pool[k]; });
        desc = `раскрытые карты ${cn} перемешаны между игроками`;
        break;
      }
      case 'immunity': {
        const v = g.vote;
        if (!v.immune.includes(target)) v.immune.push(target);
        for (const [voter, t] of Object.entries(v.votes)) if (t === target) delete v.votes[voter];
        desc = `иммунитет получает ${tn}`;
        break;
      }
      case 'double_vote': {
        if (!g.vote.double.includes(pid)) g.vote.double.push(pid);
        desc = 'голос считается дважды';
        break;
      }
      case 'capacity': {
        const d = parseInt(eff.value, 10) || 1;
        g.capacity = Math.max(1, Math.min(g.participants.length, g.capacity + d));
        desc = `мест в бункере теперь ${g.capacity}`;
        break;
      }
      case 'return_exiled': {
        g.ps[target].alive = true;
        g.ps[target].exiledRound = 0;
        desc = `${tn} возвращается в бункер`;
        break;
      }
      case 'reveal_bunker': {
        let b = g.bunker.find((x) => !x.revealed);
        if (!b) {
          b = this.nextBunkerCard();
          g.bunker.push(b);
        }
        b.revealed = true;
        desc = `открыта карта бункера «${b.title}»`;
        break;
      }
      case 'new_catastrophe': {
        let c = null;
        for (let i = 0; i < 20; i++) {
          const x = this.drawText(g.catastropheDeck);
          if (x && x.title !== g.catastrophe.title) { c = x; break; }
        }
        if (!c) fail('В паках нет другой катастрофы');
        g.catastrophe = c;
        desc = `новая катастрофа — «${c.title}»`;
        break;
      }
      case 'manual': desc = play.text; break;
      default: desc = this.playSpecial(pid, a, eff, cat, target, opts);
    }
    this.syncReveals();
    // В журнал и другим игрокам уходит только выбранный вариант.
    if (modeIndex === 1) { a.text = play.text; a.effect = eff; }
    delete a.alternative;
    a.used = true;
    a.usedRound = g.round;
    g.lastAction = { id: a.id, by: pid, title: a.title, round: g.round };
    this.addLog(`${this.name(pid)} играет особое условие «${a.title}»${desc ? ': ' + desc : ''}`);
    // если голосование уже фактически завершено (например, после иммунитета) — подводим итог
    if (this.phase === 'voting') {
      const v = g.vote;
      if (this.aliveIds().every((id) => v.votes[id] || !this.canVote(id))) this.tally();
    }
  }

  // ================= входящие команды =================
  handle(pid, msg) {
    const p = this.players.get(pid);
    if (!p) fail('Вы не в этой комнате');
    const isHost = pid === this.hostId;
    const host = () => { if (!isHost) fail('Это может сделать только ведущий'); };
    switch (msg.t) {
      case 'chat': this.addChat(pid, msg.text); break;
      case 'answerDemand': this.answerDemand(pid, msg.demandId, msg.cardId); break;
      case 'settings': host(); this.setSettings(msg.settings); break;
      case 'roomPack': host(); this.addRoomPack(msg.pack); break;
      case 'start': host(); this.start(); break;
      case 'advance': host(); this.advance(); break;
      case 'skipTurn': host(); this.finishTurn(false); break;
      case 'endGame': host(); if (!this.g || this.phase === 'final') fail('Игра не идёт'); this.finish(); break;
      case 'newGame': host(); if (this.phase === 'lobby') fail('Вы уже в лобби'); this.resetToLobby(); break;
      case 'reveal': this.reveal(pid, msg.cardId); break;
      case 'endTurn': this.endTurn(pid); break;
      case 'vote': this.castVote(pid, msg.target); break;
      case 'useAction': this.useAction(pid, msg.actionId, msg); break;
      case 'spectate': {
        if (this.phase !== 'lobby') fail('Менять роль можно только в лобби');
        const targetId = msg.playerId && msg.playerId !== pid ? (host(), msg.playerId) : pid;
        const t = this.players.get(targetId);
        if (!t) fail('Игрок не найден');
        const want = !!msg.value;
        if (!want && t.spectator && this.activeCount() >= this.settings.maxPlayers) fail('Мест для игроков больше нет');
        t.spectator = want;
        break;
      }
      case 'kick': {
        host();
        if (this.phase !== 'lobby') fail('Выгонять игроков можно только в лобби');
        if (msg.playerId === pid) fail('Нельзя выгнать себя');
        const t = this.players.get(msg.playerId);
        if (!t) fail('Игрок не найден');
        this.addLog(`${t.name} удалён из комнаты`);
        this.removePlayer(t.id);
        break;
      }
      case 'transferHost': {
        host();
        const t = this.players.get(msg.playerId);
        if (!t || t.left) fail('Игрок не найден');
        this.hostId = t.id;
        this.addLog(`Ведущий теперь — ${t.name}`);
        break;
      }
      default: fail('Неизвестная команда');
    }
    this.changed();
  }

  // ================= то, что видит конкретный игрок =================
  view(pid) {
    const g = this.g;
    const me = this.players.get(pid);
    const out = {
      code: this.code,
      phase: this.phase,
      version: this.version,
      hostId: this.hostId,
      me: me ? { id: me.id, name: me.name, spectator: me.spectator, isHost: pid === this.hostId } : null,
      settings: this.settings,
      players: this.seats.map((id) => { const p = this.players.get(id); return { id, name: p.name, connected: p.connected, spectator: p.spectator, left: p.left }; }),
      chat: this.chat.slice(-100),
      log: this.log.slice(-200),
      deadline: this.deadline,
      now: Date.now()
    };
    if (this.phase === 'lobby') out.packs = this.availablePacks();
    if (!g) return out;
    const v = g.vote;
    out.game = {
      round: g.round,
      rounds: g.rounds,
      capacity: g.capacity,
      alive: this.aliveIds().length,
      votesLeft: this.votesLeftThisRound(),
      plan: g.plan,
      cats: g.cats,
      catastrophe: g.catastrophe,
      bunker: g.bunker.filter((b) => b.revealed).map(({ id, title, text }) => ({ id, title, text })),
      threatCount: g.threats.length,
      notes: g.ps[pid] ? g.ps[pid].notes.slice() : [],
      lastAction: g.lastAction || null,
      bunkerHidden: g.bunker.filter((b) => !b.revealed).length,
      participants: g.participants.map((id) => {
        const ps = g.ps[id], own = id === pid;
        return {
          id,
          alive: ps.alive,
          exiledRound: ps.exiledRound,
          demand: ps.demand && { id: ps.demand.id, cat: ps.demand.cat, by: ps.demand.by },
          cards: ps.cards.map((c) => (c.revealed || own
            ? { id: c.id, cat: c.cat, text: c.text, detail: c.detail, revealed: c.revealed }
            : { id: c.id, cat: c.cat, revealed: false })),
          actions: ps.actions.map((a) => (a.used || own
            ? { id: a.id, title: a.title, text: a.text, effect: a.effect, used: a.used, ...(a.alternative ? { alternative: a.alternative } : {}) }
            : { id: a.id, used: false }))
        };
      }),
      turn: this.phase === 'reveal' && g.turn ? {
        pid: this.currentTurnPid(), revealed: g.turn.revealed, required: g.turn.required,
        index: g.turn.index, order: g.turn.order, mustCats: this.mustRevealCats()
      } : null,
      vote: this.phase === 'voting' && v ? {
        id: v.id, candidates: v.candidates, immune: v.immune, double: v.double, revote: v.revote,
        voted: Object.keys(v.votes), myVote: v.votes[pid] || null,
        muted: v.muted, shield: v.shield, duel: !!v.duel, ...(v.open ? { ballots: { ...v.votes } } : {}),
        voters: this.aliveIds().filter((id) => this.canVote(id))
      } : null,
      result: this.phase === 'result' || this.phase === 'final' ? g.result : null,
      threats: this.phase === 'final' ? g.threats : []
    };
    return out;
  }
}

module.exports = { Room, GameError, DEFAULT_SETTINGS };
