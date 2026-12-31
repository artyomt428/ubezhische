'use strict';
const assert = require('node:assert/strict');
const Core = require('../public/js/pack-core');
const Rules = require('../public/js/action-rules');
const { Room, GameError } = require('../src/room');

const legacy = {
  format: 'bunker-pack', version: 1, id: 'test', name: 'Тест', author: '', description: '',
  categories: [{ id: 'fact', name: 'Факт', icon: '', count: 1, revealFirst: false,
    cards: Array.from({ length: 8 }, (_, i) => ({ text: 'Секрет №' + i })) }],
  catastrophes: [{ title: 'Зима', text: 'Снег' }],
  bunker: ['Склад', 'Библиотека', 'Гараж'].map(title => ({ title, text: 'Внутри' })),
  threats: [{ title: 'Финал', text: 'Тайная угроза' }],
  actions: [{ title: 'Выбор', text: 'Открыть всем', effect: { type: 'reveal', target: 'chosen', category: '*' } }]
};
const dual = { ...legacy, actions: [{ ...legacy.actions[0], alternative: {
  text: 'Только <мне> & никому ещё', effect: { type: 'peek', category: '*', target: 'chosen' }
} }] };

// У старой карты не появляется второй ход, в том числе при объединении паков.
for (const pack of [legacy, dual]) {
  assert.deepEqual(Core.normalizePack(pack), pack);
  assert.deepEqual(Core.parsePackText(Core.toJSON(pack)), pack);
  assert.deepEqual(Core.parsePackText(Core.toXML(pack)), pack);
  assert.deepEqual(Core.validatePack(pack), { errors: [], warnings: [] });
}
assert(!Core.toXML(legacy).includes('alternative'));
const bundle = Core.parsePackFile(Core.toBundle([legacy, dual]));
assert.deepEqual(bundle, [legacy, dual]);
assert.deepEqual(Core.mergePacks(bundle).actions, [legacy.actions[0], dual.actions[0]]);
const invalid = Core.normalizePack(dual);
invalid.actions[0].alternative.effect.type = 'missing';
assert.equal(Core.validatePack(invalid).errors.length, 1);

function fixture(pack = dual) {
  const room = new Room('TEST');
  const [a, b, c, d, viewer] = ['А', 'Б', 'В', 'Г', 'Зритель'].map(n => room.addPlayer(n).id);
  room.players.get(viewer).spectator = true;
  room.setSettings({ rounds: 2, actionsPerPlayer: 1 });
  room.addRoomPack(pack);
  room.start();
  const g = room.g;
  const view = id => room.view(id).game;
  const card = id => g.ps[id].cards[0];
  const hand = id => g.ps[id].actions;
  const play = (id, effect, opts = {}) => {
    const actionId = 'test-' + hand(id).length;
    hand(id).push({ id: actionId, title: 'Тест', text: 'Условие', effect, used: false });
    room.handle(id, { t: 'useAction', actionId, ...opts });
  };
  return { room, a, b, c, d, viewer, g, view, card, hand, play };
}

{
  const { room, a, b, hand, card } = fixture(legacy);
  const msg = { t: 'useAction', actionId: hand(a)[0].id, category: 'fact', target: b };
  assert.throws(() => room.handle(a, { ...msg, mode: 1 }), GameError);
  room.handle(a, msg);
  assert(card(b).revealed);
}

{
  const { room, a, b, viewer, hand, card, view } = fixture();
  const action = hand(a)[0];
  assert(!view(viewer).participants[0].actions[0].alternative);
  const msg = { t: 'useAction', mode: 1, actionId: action.id, category: 'fact', target: b };
  assert.throws(() => room.handle(a, { ...msg, mode: 2 }), GameError);
  assert.throws(() => room.handle(a, { ...msg, target: a }), GameError);
  assert(!action.used);
  room.handle(a, msg);
  assert.throws(() => room.handle(a, { ...msg, mode: 0 }), GameError);
  assert(!card(b).revealed);
  assert(view(a).notes[0].text.includes(card(b).text));
  assert(!JSON.stringify(room.view(viewer)).includes(card(b).text));
  assert(!JSON.stringify(room.view(b).log).includes(card(b).text));
  assert.equal(view(viewer).participants[0].actions[0].effect.type, 'peek');
  assert(!view(viewer).participants[0].actions[0].alternative);
  room.setConnected(a, false);
  room.setConnected(a, true);
  assert.equal(view(a).notes.length, 1);
  room.finish(); room.resetToLobby(); room.start();
  assert.deepEqual(view(a).notes, []);
}

{
  const { room, g, a, b, c, viewer, view, play, card, hand } = fixture();
  play(a, { type: 'confide', target: 'chosen', category: 'fact' }, { target: b });
  assert(view(b).notes[0].text.includes(card(a).text));
  for (const id of [c, viewer]) assert(!JSON.stringify(room.view(id)).includes(card(a).text));
  play(a, { type: 'scout' });
  play(a, { type: 'forecast' });
  assert(view(a).notes[0].text.includes(g.bunker[0].title));
  assert(view(a).notes[1].text.includes(g.threats[0].title));
  assert(!JSON.stringify(room.view(c)).includes(g.threats[0].text));
  play(a, { type: 'peek_action', target: 'chosen' }, { target: b });
  assert(view(a).notes[2].text.includes(hand(b)[0].alternative.text));
  const old = hand(b)[0].id;
  play(a, { type: 'steal', target: 'chosen' }, { target: b });
  assert.equal(hand(b).length, 0);
  assert.notEqual(hand(a).at(-1).id, old);
  assert(hand(a).at(-1).alternative);
  assert(!view(c).participants[0].actions.at(-1).title);
  room.advance();
  const previous = view(a).bunker[0];
  play(b, { type: 'renovate' }, { bunkerId: previous.id });
  assert.notEqual(view(a).bunker[0].title, previous.title);
  assert.throws(() => play(c, { type: 'renovate' }, { bunkerId: previous.id }), GameError);
  assert(!hand(c).at(-1).used);
  room.finish();
  assert(view(a).notes[1].text.includes(view(viewer).threats[0].text));
}

{
  const { room, a, b, c, play, card, hand } = fixture();
  const exchange = { type: 'exchange', target: 'chosen', category: 'fact' };
  const original = card(a).id;
  room.advance();
  assert.throws(() => play(c, exchange, { target: a, secondTarget: a }), GameError);
  assert(!hand(c).at(-1).used);
  play(c, exchange, { target: a, secondTarget: b });
  assert.equal(card(b).id, original);
  assert(card(a).revealed && card(b).revealed);
  room.endTurn(a); // Последнюю скрытую карту уже раскрыл другой игрок.
  play(c, { type: 'copy', target: 'chosen', category: 'fact' }, { target: b });
  assert.equal(card(b).text, card(c).text);
  assert.notEqual(card(b).id, card(c).id);
}

{
  const { room, g, a, b, c, play, card, view } = fixture();
  const eff = { type: 'ultimatum', category: 'fact', target: 'chosen' };
  play(a, eff, { target: b });
  play(c, eff, { target: a });
  const answer = { t: 'answerDemand', demandId: view(b).participants[1].demand.id };
  assert.throws(() => room.handle(c, answer), GameError);
  room.handle(b, answer);
  assert(card(b).revealed && !g.ps[b].demand);
  assert.throws(() => room.handle(b, answer), GameError);
  room.startVote();
  assert(!room.canVote(a) && room.canVote(b));
  assert.throws(() => room.castVote(a, b), GameError);
  room.castVote(c, a); room.tally();
  play(c, { type: 'rescue', target: 'exiled' }, { target: a });
  assert(g.ps[a].alive && !g.ps[c].alive);
  room.startVote();
  assert(room.canVote(a));
}

{
  const pack = { ...legacy, categories: [{ ...legacy.categories[0], count: 2 }] };
  const { room, g, a, b, c, play, view, hand } = fixture(pack);
  const [x, y] = g.ps[a].cards, [first, second] = g.ps[b].cards;
  const share = { type: 'confide', target: 'chosen', category: 'fact' };
  assert.throws(() => play(a, share, { target: c, cardId: second.id }), GameError);
  assert(!hand(a).at(-1).used && !view(c).notes.length);
  play(a, share, { target: c, cardId: y.id });
  assert(view(c).notes[0].text.includes(y.text));
  play(c, { type: 'ultimatum', category: 'fact', target: 'chosen' }, { target: b });
  const reply = { t: 'answerDemand', demandId: g.ps[b].demand.id };
  assert.throws(() => room.handle(b, { ...reply, cardId: 'stale' }), GameError);
  assert(!first.revealed && !second.revealed && g.ps[b].demand);
  room.handle(b, { ...reply, cardId: second.id });
  assert(!first.revealed && second.revealed && !g.ps[b].demand);
  first.revealed = true;
  const copy = { type: 'copy', category: 'fact', target: 'chosen' };
  assert.throws(() => play(a, copy, { target: b, cardId: second.id, replaceId: 'stale' }), GameError);
  assert(!hand(a).at(-1).used);
  play(a, copy, { target: b, cardId: second.id, replaceId: y.id });
  assert.equal(g.ps[a].cards[0], x);
  assert.equal(g.ps[a].cards[1].text, second.text);
  assert(g.ps[a].cards[1].revealed);
}

{
  const { room, g, a, b, c, d, viewer, play, view } = fixture();
  const duel = { type: 'duel', target: 'chosen' };
  assert(Rules.plan(room.view(a), duel).reason);
  room.startVote();
  room.castVote(a, c); room.castVote(b, a);
  play(d, duel, { target: a, secondTarget: b });
  assert.deepEqual(g.vote.candidates, [a, b]);
  assert(!g.vote.votes[a]);
  assert.equal(g.vote.votes[b], a);
  assert.throws(() => room.castVote(d, c), GameError);
  play(d, { type: 'survey' });
  assert(view(d).notes[0].text.includes('А — 1'));
  assert(!view(viewer).vote.ballots);
  play(d, { type: 'open_vote' });
  assert.equal(view(viewer).vote.ballots[b], a);
  play(c, { type: 'silence', target: 'chosen' }, { target: b });
  assert(!room.canVote(b) && !view(viewer).vote.ballots[b]);
  play(c, { type: 'shield', target: 'chosen' }, { target: a });
  room.castVote(d, a);
  room.tally();
  assert.equal(g.result.tally[0].votes, 0);
  assert.equal(g.result.exiled, null);
  room.startVote();
  assert(room.canVote(b) && !view(a).vote.ballots);
  assert.deepEqual(view(a).vote.shield, []);
}
console.log('✓ Старые паки, выбор действия, цели, тайны, ультиматумы и голосование');
