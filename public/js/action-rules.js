/* Доступные цели и варианты для клиента и сервера. Работаем только с тем, что видит игрок. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pack-core'));
  else root.ActionRules = factory(root.PackCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  function plan(st, effect) {
    const g = st.game;
    const me = g && g.participants.find(p => p.id === st.me.id);
    const blocked = reason => ({ reason, options: [] });
    if (!me || !me.alive) return blocked('Только для оставшихся игроков');
    if (!g || st.phase === 'final') return blocked('Партия завершена');
    const { type, target } = effect;
    const def = Core.EFFECTS[type];
    if (!def) return blocked('Неизвестный эффект');
    const v = g.vote;
    if (def.phase === 'voting' && !v) return blocked('Во время голосования');
    if (def.phase === 'result' && st.phase !== 'result') return blocked('После подсчёта голосов');
    if (type === 'ultimatum' && v) return blocked('Между голосованиями');
    if (type === 'rescue' && g.result && g.result.tie) return blocked('Сначала разрешите ничью');
    if (type === 'forecast' && !g.threatCount) return blocked('В финале нет угроз');
    if (type === 'scout' && !g.bunkerHidden) return blocked('Закрытых карт бункера нет');
    if (type === 'renovate' && !g.bunker.length) return blocked('Нужна открытая карта бункера');
    if (type === 'open_vote' && v.ballots) return blocked('Голоса уже видны');
    if (type === 'survey' && !v.voted.length) return blocked('Пока никто не голосовал');
    if (type === 'capacity' && effect.value < 0 && g.capacity === 1) return blocked('Осталось одно место');
    if (type === 'capacity' && effect.value > 0 && g.capacity === g.participants.length) return blocked('Все места уже доступны');
    if (type === 'immunity' && target === 'self' && (v.immune.includes(me.id) || !v.candidates.includes(me.id))) {
      return blocked('Сейчас за вас и так нельзя голосовать');
    }
    if (type === 'double_vote' && !v.voters.includes(me.id)) return blocked('Сейчас у вас нет голоса');
    if (type === 'double_vote' && v.double.includes(me.id)) return blocked('Ваш голос уже удвоен');
    if (type === 'duel' && v.candidates.filter(id => !v.immune.includes(id)).length < 3) {
      return blocked('Нужно три кандидата без иммунитета');
    }
    const living = g.participants.filter(p => p.alive);
    const pool = target === 'exiled' ? g.participants.filter(p => !p.alive) : living;
    if (!pool.length) return blocked('Изгнанных пока нет');
    const cats = def.category ? g.cats.filter(c => effect.category === '*' || c.id === effect.category).map(c => c.id) : [null];
    if (!cats.length) return blocked('Нет такой характеристики');
    const needsTarget = target === 'chosen' || target === 'exiled';
    const options = [];
    for (const category of cats) {
      const has = (p, revealed) => p.cards.some(c => c.cat === category && c.revealed === revealed);
      if (type === 'shuffle' && living.reduce((n,p) => n + p.cards.filter(c => c.cat === category && c.revealed).length, 0) < 2) continue;
      if (type === 'reveal' && target === 'all' && !living.some(p => has(p, false))) continue;
      if (type === 'confide' && !has(me, false)) continue;
      const targets = needsTarget ? pool.filter(p => {
        if (p.id === me.id && !['immunity', 'reroll', 'shield', 'duel'].includes(type)) return false;
        switch (type) {
          case 'peek': case 'reveal': return has(p, false);
          case 'ultimatum': return !p.demand && has(p, false);
          case 'copy': return has(p, true);
          case 'steal': case 'peek_action': return p.actions.some(a => !a.used);
          case 'silence': return v.voters.includes(p.id);
          case 'immunity': return v.candidates.includes(p.id) && !v.immune.includes(p.id);
          case 'shield': return v.candidates.includes(p.id) && !v.immune.includes(p.id) && !v.shield.includes(p.id);
          case 'duel': return v.candidates.includes(p.id) && !v.immune.includes(p.id);
          default: return true;
        }
      }).map(p => p.id) : [];
      if (needsTarget && targets.length < (def.pair ? 2 : 1)) continue;
      options.push({ category, targets });
    }
    if (!options.length) {
      const reasons = {
        copy: 'Нужна чужая открытая карта', confide: 'Нет своей скрытой карты',
        peek: 'Нет подходящей скрытой карты', reveal: 'Нечего раскрывать',
        exchange: 'Нужны два других игрока', shuffle: 'Нужно хотя бы две раскрытые карты',
        steal: 'Нечего забирать', peek_action: 'Нет чужих несыгранных действий',
        ultimatum: 'Нет свободной цели со скрытой картой'
      };
      return blocked(reasons[type] || 'Нет подходящих целей');
    }
    return { reason: '', options };
  }

  return { plan };
});
