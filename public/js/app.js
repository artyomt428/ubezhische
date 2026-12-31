/* Клиент игры «Убежище» */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const Core = window.PackCore;

  // ---------- хранение сессии ----------
  const SKEY = 'ubezh.session', LKEY = 'ubezh.last', NKEY = 'ubezh.name';
  const box = (s) => (s ? sessionStorage : localStorage);
  const kv = {
    get(k, s) { try { return JSON.parse(box(s).getItem(k)); } catch (e) { return null; } },
    set(k, v, s) { try { box(s).setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
    del(k, s) { try { box(s).removeItem(k); } catch (e) { /* ignore */ } }
  };

  const S = {
    ws: null, open: false, state: null, session: kv.get(SKEY, true), queue: [], mode: null, replaced: false,
    sideTab: 'chat', feedKey: '', clockOffset: 0, expandedPlayers: new Set(), actx: null
  };

  // ---------- соединение ----------
  function connect() {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    S.ws = ws;
    ws.onopen = () => {
      S.open = true; updateConn();
      if (S.session) raw({ t: 'resume', code: S.session.code, token: S.session.token });
      while (S.queue.length) raw(S.queue.shift());
    };
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } onServer(m); };
    ws.onclose = () => {
      S.open = false; updateConn();
      if (S.ws === ws && !S.replaced) setTimeout(connect, 1500);
    };
  }
  function raw(m) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(m)); }
  function send(m) { if (S.open) raw(m); else S.queue.push(m); }
  // пока игрок в комнате, раз в 4 минуты шлём пинг: бесплатный хостинг (Render и т. п.)
  // усыпляет сервер без входящих сообщений, а обсуждение голосом может идти долго
  setInterval(() => { if (S.open && S.session) raw({ t: 'ping' }); }, 4 * 60 * 1000);

  function updateConn() {
    $('#conn').classList.toggle('on', S.open);
    $('#conn-text').textContent = S.open ? 'Онлайн' : 'Нет связи';
  }

  function onServer(m) {
    switch (m.t) {
      case 'joined':
        S.session = { code: m.code, token: m.token };
        kv.set(SKEY, S.session, true);
        kv.set(LKEY, { code: m.code, token: m.token, ts: Date.now() });
        history.replaceState(null, '', '?room=' + m.code);
        break;
      case 'state':
        S.clockOffset = m.state.now - Date.now();
        applyState(m.state);
        break;
      case 'error':
        if (m.req === 'resume') { clearSession(); goHome(); }
        toast(m.message, 'err');
        break;
      case 'kicked':
        clearSession(); goHome(); toast('Ведущий удалил вас из комнаты', 'err');
        break;
      case 'left':
        clearSession(); goHome();
        break;
      case 'replaced':
        S.replaced = true;
        banner('Эта комната открыта в другой вкладке или на другом устройстве. <a href="#" data-act="reclaim">Играть здесь</a>');
        break;
      default: break;
    }
  }
  function clearSession() {
    S.session = null; S.state = null;
    kv.del(SKEY, true); kv.del(LKEY);
    history.replaceState(null, '', location.pathname);
  }

  // ---------- общие элементы ----------
  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = text;
    $('#toast').appendChild(el);
    setTimeout(() => el.remove(), kind === 'err' ? 4500 : 3000);
  }
  function banner(html) { const b = $('#banner'); b.innerHTML = html; b.classList.toggle('hidden', !html); }
  function beep(freq) {
    try {
      S.actx = S.actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = S.actx.createOscillator(), g = S.actx.createGain(), t = S.actx.currentTime;
      o.frequency.value = freq || 660;
      g.gain.setValueAtTime(0.07, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      o.connect(g).connect(S.actx.destination);
      o.start(t); o.stop(t + 0.2);
    } catch (e) { /* звук недоступен */ }
  }
  function openModal(html) { const m = $('#modal'); m.innerHTML = '<div class="modal-box">' + html + '</div>'; m.classList.remove('hidden'); }
  function closeModal() { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; }
  function confirmBox(text, okLabel, onOk) {
    openModal(`<h3>Подтвердите</h3><p>${esc(text)}</p><div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-act="modal-close">Отмена</button><button class="btn danger" id="confirm-ok">${esc(okLabel)}</button></div>`);
    $('#confirm-ok').onclick = () => { closeModal(); onOk(); };
  }
  const nameOf = (st, id) => { const p = st.players.find((x) => x.id === id); return p ? p.name : '???'; };
  const time = (ts) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  // ---------- главный экран ----------
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
  function showRules() {
    openModal(`<h3>Правила игры</h3>
      <ol class="rules">
        <li><b>Соберите группу.</b> В игре могут участвовать от 2 до 30 человек. Ведущий выбирает паки карт, число мест и порядок голосования.</li>
        <li><b>Изучите катастрофу и своего персонажа.</b> Скрытые карты видны только вам. В начале каждого раунда открывается новая карта бункера.</li>
        <li><b>Раскрывайте карты по очереди.</b> В первый ход начните с обязательных характеристик. Расскажите, как вы поможете группе выжить.</li>
        <li><b>Обсудите кандидатов.</b> В раундах с голосованием выберите, кого изгнать. При ничьей голосуйте снова. Особые условия могут изменить исход.</li>
        <li><b>В финале</b> остаётся столько людей, сколько мест в бункере. Все карты открываются. Сможет ли ваша группа справиться с последней угрозой?</li>
      </ol>
      <button class="btn primary block" data-act="modal-close">Понятно</button>`);
    $('#modal button').focus({ preventScroll: true });
  }
  function goHome() {
    S.mode = 'home';
    S.state = null;
    $('#room-info').innerHTML = '';
    $('#leave-btn').classList.add('hidden');
    document.title = 'Убежище — игра на выживание';
    const params = new URLSearchParams(location.search);
    const code = (params.get('room') || '').toUpperCase();
    const last = kv.get(LKEY);
    const showLast = last && !S.session && Date.now() - last.ts < 12 * 3600 * 1000;
    document.body.className = 'home-page';
    closeModal();
    $('#screen').innerHTML = `
      <section class="shelter">
        <div class="home">
          <div class="hero">
            <div class="eyebrow"><i class="stripes"></i> Онлайн-игра на выживание</div>
            <h1>УБЕЖИЩЕ</h1>
            <p>Мест на всех не хватит. Убедите остальных, что именно вы нужны в бункере.</p>
          </div>
          <div class="entry">
            <h2>Начать игру <i class="stripes"></i></h2>
            ${showLast ? `<div class="hint row between"><span>Недавняя комната <b class="mono">${esc(last.code)}</b></span><button class="btn sm primary" data-act="resume-last">Вернуться</button></div>` : ''}
            <label class="name-label" for="name">Ваше имя</label>
            <div class="with-icon">${icon('user')}<input id="name" class="input" maxlength="24" placeholder="Введите имя" autocomplete="nickname" value="${esc(kv.get(NKEY) || '')}"></div>
            <button class="btn primary block lg" data-act="create">${icon('plus')} Создать комнату</button>
            <div class="or">или войти по коду</div>
            <div class="join">
              <div class="with-icon">${icon('code')}<input id="code" class="input code-input" aria-label="Код комнаты" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="Код комнаты" value="${esc(code)}"></div>
              <button class="btn" data-act="join">Войти ${icon('arrow')}</button>
            </div>
            <div class="voice">${icon('voice')}<span>Для голосовой связи используйте Discord или Telegram.</span></div>
          </div>
        </div>
      </section>
      <section class="guide">
        <div class="guide-head"><h2>Как играть</h2><span></span><button class="btn ghost" data-act="rules">${icon('book')} Правила игры</button></div>
        <ol class="steps">
          <li>${icon('id')}<div><h3>Получите персонажа</h3><p>У каждого свои скрытые карты с профессией, здоровьем, багажом и другими качествами.</p></div></li>
          <li>${icon('cards')}<div><h3>Раскрывайте карты</h3><p>По очереди открывайте карты и объясняйте, чем вы полезны группе.</p></div></li>
          <li>${icon('vote')}<div><h3>Голосуйте</h3><p>Решайте вместе, кто останется за дверью, пока в бункере не хватит места всем выжившим.</p></div></li>
        </ol>
      </section>`;
    window.scrollTo(0, 0);
    const nameInput = $('#name');
    if (code && !nameInput.value && matchMedia('(pointer: fine)').matches) nameInput.focus();
    $('#code').addEventListener('keydown', (e) => { if (e.key === 'Enter') act('join'); });
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') act($('#code').value.trim() ? 'join' : 'create'); });
  }
  function readName() {
    const n = ($('#name') && $('#name').value.trim()) || '';
    if (!n) { toast('Введите имя', 'err'); $('#name').focus(); return null; }
    kv.set(NKEY, n);
    return n;
  }

  // ---------- каркас комнаты ----------
  function showPage(page) {
    $('.layout').dataset.view = page;
    for (const button of $$('.mobile-nav button')) {
      button.setAttribute('aria-pressed', button.dataset.page === page);
    }
    if (page === 'chat') {
      $('[data-page="chat"]').classList.remove('unread');
      $('#feed').scrollTop = $('#feed').scrollHeight;
    }
    window.scrollTo(0, 0);
  }

  function buildShell() {
    window.scrollTo(0, 0);
    S.expandedPlayers.clear();
    document.body.className = 'room-page ' + S.mode;
    const lobby = S.mode === 'lobby';
    const pages = lobby
      ? [['room', 'users', 'Комната'], ['settings', 'settings', 'Настройки']]
      : [['players', 'users', 'Игроки'], ['bunker', 'layers', 'Бункер'], ['actions', 'cards', 'Условия']];
    pages.push(['chat', 'chat', 'Чат']);
    const initial = lobby ? 'room' : S.state.phase === 'intro' ? 'bunker' : 'players';
    $('#screen').innerHTML = `
      <nav class="mobile-nav" aria-label="Разделы комнаты">
        ${pages.map(([page, glyph, label]) => `<button data-act="page" data-page="${page}" aria-pressed="${page === initial}">${icon(glyph)}${label}</button>`).join('')}
      </nav>
      <div class="layout" data-view="${initial}">
        <div id="main" class="stack"></div>
        <aside class="side">
          <div id="side-extra"></div>
          <div class="panel tight chat-panel">
            <div class="tabs"><button class="tab" data-act="tab" data-tab="chat">Чат</button><button class="tab" data-act="tab" data-tab="log">Журнал</button></div>
            <div id="feed" class="feed"></div>
            <form id="chat-form" class="chat-form" autocomplete="off">
              <input id="chat-input" class="input sm" maxlength="400" aria-label="Сообщение" placeholder="Сообщение…">
              <button class="btn sm primary" type="submit" aria-label="Отправить">${icon('arrow')}</button>
            </form>
          </div>
        </aside>
      </div>`;
    $('#chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = $('#chat-input');
      const text = inp.value.trim();
      if (!text) return;
      send({ t: 'chat', text });
      inp.value = '';
      if (S.sideTab !== 'chat') { S.sideTab = 'chat'; S.feedKey = ''; renderFeed(S.state); }
    });
    S.feedKey = '';
  }

  function applyState(st) {
    const prev = S.state;
    S.state = st;
    const mode = st.phase === 'lobby' ? 'lobby' : 'game';
    if (S.mode !== mode) { S.mode = mode; buildShell(); if (mode === 'lobby') buildLobby(); }
    $('#leave-btn').classList.remove('hidden');
    $('#room-info').innerHTML = `<span class="badge accent mono">${esc(st.code)}</span><button class="btn xs ghost" data-act="copy" aria-label="Пригласить">${icon('copy')}<span>Пригласить</span></button>`;
    if (mode === 'lobby') renderLobby(st); else renderGame(st);
    const view = $('.layout').dataset.view;
    const mobile = $('.mobile-nav').offsetHeight > 0;
    if (prev && prev.phase !== st.phase && mode === 'game') {
      if (view === 'bunker' && ['reveal', 'voting'].includes(st.phase)) showPage('players');
      if (mobile && view === 'players' && ['result', 'final'].includes(st.phase)) window.scrollTo(0, 0);
      if (mobile && ['chat', 'actions'].includes(view)) toast($('.ptitle').textContent);
    }
    renderFeed(st);
    notify(prev, st, mobile && view !== 'chat');
  }

  function renderFeed(st) {
    if (!st) return;
    $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === S.sideTab));
    const list = S.sideTab === 'chat' ? st.chat : st.log;
    const key = S.sideTab + ':' + list.length + ':' + (list.length ? list[list.length - 1].ts + (list[list.length - 1].id || '') : '');
    if (key === S.feedKey) return;
    S.feedKey = key;
    const feed = $('#feed');
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    if (S.sideTab === 'chat') {
      feed.innerHTML = list.length ? list.map((m) => m.system
        ? `<div class="msg sys">${esc(m.text)}</div>`
        : `<div class="msg ${st.me && m.from === st.me.id ? 'me' : ''}"><span class="dim small">${time(m.ts)}</span> <b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('')
        : '<div class="msg sys">Сообщений пока нет</div>';
    } else {
      feed.innerHTML = list.map((l) => `<div class="logline ${l.text.startsWith('—') ? 'round' : ''}">${esc(l.text)}</div>`).join('');
    }
    if (atBottom || !S.prevFeedInit) feed.scrollTop = feed.scrollHeight;
    S.prevFeedInit = true;
  }

  // ---------- лобби ----------
  function buildLobby() {
    $('#main').innerHTML = `
      <div class="lobby-grid">
        <div class="stack lobby-members">
          <div class="panel" id="lobby-room"></div>
          <div class="panel" id="lobby-players"></div>
          <div id="lobby-start" class="stack"></div>
        </div>
        <div class="panel stack" id="lobby-settings"></div>
      </div>`;
    $('#lobby-settings').addEventListener('change', onSettingChange);
    // пока поле в фокусе, панель не перерисовывается — догоняем свежее состояние, когда фокус ушёл
    $('#lobby-settings').addEventListener('focusout', () => setTimeout(() => {
      const panel = $('#lobby-settings');
      if (panel && S.state && S.state.phase === 'lobby' && !panel.contains(document.activeElement)) renderLobby(S.state);
    }, 0));
  }

  function lobbyMath(st) {
    const n = st.players.filter((p) => !p.spectator && !p.left).length;
    const s = st.settings;
    const cap = Math.max(1, s.capacity > 0 ? Math.min(s.capacity, n - 1) : Math.floor(n / 2));
    return { n, cap, total: Math.max(0, n - cap) };
  }
  function planPreview(st) {
    const s = st.settings;
    const { n, cap, total } = lobbyMath(st);
    if (n < 2) return 'Нужно минимум 2 игрока (лучше 6–16).';
    const plan = PackCore.planVotes(total, s.rounds, s);
    const parts = [];
    let last = 0;
    for (let r = 1; r <= s.rounds; r++) if (plan[r]) { parts.push(`раунд ${r} — ${plan[r]}`); last = r; }
    let note = '';
    if (s.voteMode === 'custom') {
      const want = (s.votePlan || []).slice(0, s.rounds).reduce((a, b) => a + (b | 0), 0);
      if (want > total) note = ` По плану изгнаний больше, чем нужно — игра закончится в ${last}-м раунде.`;
      else if (want < total) note = ` Остальные ${total - want} — в последнем раунде.`;
    }
    return `Игроков: <b>${n}</b>, мест в бункере: <b>${cap}</b>, изгнать предстоит: <b>${total}</b>. Голосования: ${parts.join(', ') || 'нет'}.${note}`;
  }
  function votePlanControls(st, dis) {
    const s = st.settings;
    const mode = s.voteMode || 'auto';
    let extra = '';
    if (mode === 'auto') {
      extra = `<label class="field"><span>Первое голосование в раунде</span><input class="input sm" type="number" data-set="voteFrom" aria-label="Первое голосование в раунде" min="1" max="${s.rounds}" value="${esc(s.voteFrom || 2)}" ${dis}></label>`;
    } else if (mode === 'custom') {
      const cells = [];
      for (let r = 1; r <= s.rounds; r++) {
        const v = (s.votePlan || [])[r - 1] | 0;
        cells.push(`<label class="vp-cell"><span>${r}</span><input class="input sm" type="number" data-plan="${r - 1}" aria-label="Изгнаний в раунде ${r}" min="0" max="30" value="${v}" ${dis}></label>`);
      }
      extra = `<div class="field vp-field"><span>Изгнаний по раундам</span><div class="vp-row">${cells.join('')}</div>
        <span class="small dim">последний раунд всегда добирает оставшихся</span></div>`;
    }
    return `
        <label class="field"><span>Промежуточные голосования</span>
          <select class="input sm" data-set="voteMode" aria-label="Промежуточные голосования" ${dis}>
            <option value="auto" ${mode === 'auto' ? 'selected' : ''}>автоматически</option>
            <option value="final" ${mode === 'final' ? 'selected' : ''}>нет, только в финальном раунде</option>
            <option value="custom" ${mode === 'custom' ? 'selected' : ''}>вручную по раундам</option>
          </select></label>
        ${extra}`;
  }

  function renderLobby(st) {
    const me = st.me || {};
    const host = me.isHost;
    $('#lobby-room').innerHTML = `
      <h2>Комната</h2>
      <div class="row between"><div class="room-code">${esc(st.code)}</div><button class="btn sm" data-act="copy">${icon('copy')} Скопировать ссылку</button></div>
      <p class="muted small" style="margin-top:6px">Отправьте ссылку друзьям — по ней сразу откроется вход в эту комнату.</p>`;

    const players = st.players.filter((p) => !p.left);
    const active = players.filter((p) => !p.spectator);
    $('#lobby-players').innerHTML = `
      <div class="row between" style="margin-bottom:6px"><h2>Игроки · ${active.length}${players.length > active.length ? ` <span class="dim">+ ${players.length - active.length} зрит.</span>` : ''}</h2>
        <label class="check small"><input type="checkbox" data-act="spec-self" aria-label="Я только смотрю" ${me.spectator ? 'checked' : ''}> я только смотрю</label></div>
      <ul class="plist">${players.map((p) => `
        <li>
          <span class="dot ${p.connected ? '' : 'off'}" title="${p.connected ? 'онлайн' : 'не в сети'}"></span>
          <span class="pname">${esc(p.name)}</span>
          ${p.id === st.hostId ? '<span class="badge accent">ведущий</span>' : ''}
          ${p.id === me.id ? '<span class="badge info">вы</span>' : ''}
          ${p.spectator ? '<span class="badge">зритель</span>' : ''}
          ${host && p.id !== me.id ? `<span class="tools">
            <button class="btn xs ghost" data-act="spec" data-id="${p.id}" data-val="${p.spectator ? '' : '1'}" title="${p.spectator ? 'Сделать игроком' : 'Сделать зрителем'}">${p.spectator ? '▶ игрок' : '👁'}</button>
            <button class="btn xs ghost" data-act="host" data-id="${p.id}" title="Передать роль ведущего">👑</button>
            <button class="btn xs ghost" data-act="kick" data-id="${p.id}" title="Удалить из комнаты">✕</button></span>` : ''}
        </li>`).join('')}</ul>
      <p class="small dim" style="margin-top:8px">Ведущий тоже играет. Хотите только вести игру — отметьте «я только смотрю».</p>`;

    $('#lobby-start').innerHTML = `
      <div class="hint">${planPreview(st)}</div>
      ${host
        ? '<button class="btn primary lg block" data-act="start">Начать игру</button>'
        : '<div class="muted" style="text-align:center">Ждём, пока ведущий начнёт игру…</div>'}`;

    // настройки не перерисовываем, пока в них что-то редактируют
    const panel = $('#lobby-settings');
    if (panel.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
    const s = st.settings;
    const dis = host ? '' : 'disabled';
    const num = (key, label, min, max, hint) => `
      <label class="field"><span>${label}</span><input class="input sm" type="number" data-set="${key}" aria-label="${esc(label)}" min="${min}" max="${max}" value="${esc(s[key])}" ${dis}>${hint ? `<span class="small dim">${hint}</span>` : ''}</label>`;
    panel.innerHTML = `
      <h2>Настройки партии</h2>
      <div>
        <div class="small muted" style="margin-bottom:6px">Паки — можно выбрать несколько, колоды объединятся</div>
        <div class="packs">${(st.packs || []).map((p) => {
          const on = s.packs.includes(p.id);
          const c = p.counts;
          return `<label class="pack-item ${on ? 'on' : ''}">
            <input type="checkbox" data-pack="${esc(p.id)}" aria-label="Пак «${esc(p.name)}»" ${on ? 'checked' : ''} ${dis}>
            <div class="grow"><div class="row"><b>${esc(p.name)}</b>${p.room ? '<span class="badge info">только эта комната</span>' : p.builtin ? '<span class="badge">встроенный</span>' : '<span class="badge ok">пользовательский</span>'}</div>
              <div class="desc">${esc(p.description || '')}</div>
              <div class="desc dim">${c.categories} характ. · ${c.cards} карт · ${c.catastrophes} катастроф · ${c.bunker} карт бункера · ${c.actions} особых условий · ${c.threats} угроз${p.author ? ' · автор: ' + esc(p.author) : ''}</div></div>
          </label>`;
        }).join('') || '<div class="muted">Паков нет — создайте в конструкторе</div>'}</div>
        ${host ? `<div class="row" style="margin-top:8px">
          <label class="btn sm">Загрузить пак из файла (JSON/XML)<input type="file" id="room-pack-file" accept=".json,.xml,application/json,text/xml" hidden></label>
          <span class="small dim">файл будет доступен только в этой комнате</span></div>` : ''}
      </div>
      <div class="settings-grid">
        ${num('rounds', 'Раундов', 1, 12)}
        ${num('capacity', 'Мест в бункере', 0, 30, '0 — половина игроков')}
        ${num('revealsFirstRound', 'Карт за ход в 1-м раунде', 1, 5)}
        ${num('revealsPerRound', 'Карт за ход дальше', 0, 5)}
        ${num('actionsPerPlayer', 'Особых условий на игрока', 0, 4)}
        ${num('turnTime', 'Таймер хода, сек', 0, 600, '0 — без таймера')}
        ${num('discussionTime', 'Таймер обсуждения, сек', 0, 3600, '0 — без таймера')}
        ${num('voteTime', 'Таймер голосования, сек', 0, 600, '0 — без таймера')}
        ${num('threats', 'Угроз в финале', 0, 3)}
        ${num('maxPlayers', 'Макс. игроков', 2, 30)}
        <label class="field"><span>Если снова ничья</span>
          <select class="input sm" data-set="tieBreak" aria-label="Если снова ничья" ${dis}>
            <option value="random" ${s.tieBreak === 'random' ? 'selected' : ''}>жребий</option>
            <option value="none" ${s.tieBreak === 'none' ? 'selected' : ''}>никто не изгнан</option>
          </select></label>
        ${votePlanControls(st, dis)}
        <label class="check small" style="align-self:end;padding-bottom:6px"><input type="checkbox" data-set="revealOnExile" aria-label="Изгнанный раскрывает все карты" ${s.revealOnExile ? 'checked' : ''} ${dis}> изгнанный раскрывает все карты</label>
      </div>`;
    const file = $('#room-pack-file');
    if (file) file.addEventListener('change', onRoomPackFile);
  }

  function onSettingChange(e) {
    const t = e.target;
    const st = S.state;
    if (!st || !st.me || !st.me.isHost) return;
    if (t.dataset.pack !== undefined) {
      const set = new Set(st.settings.packs);
      if (t.checked) set.add(t.dataset.pack); else set.delete(t.dataset.pack);
      t.blur();
      return send({ t: 'settings', settings: { packs: [...set] } });
    }
    if (t.dataset.plan !== undefined) {
      const plan = (st.settings.votePlan || []).slice(0, st.settings.rounds);
      while (plan.length < st.settings.rounds) plan.push(0);
      plan[Number(t.dataset.plan)] = Math.max(0, Math.min(30, Number(t.value) | 0));
      t.blur();
      return send({ t: 'settings', settings: { votePlan: plan } });
    }
    const key = t.dataset.set;
    if (!key) return;
    if (key === 'voteMode' && t.value === 'custom') {
      // ручной план стартует с текущего автоматического — его удобно подправить
      const s = st.settings;
      const auto = PackCore.planVotes(lobbyMath(st).total, s.rounds, { ...s, voteMode: 'auto' }).slice(1);
      const hasOwn = (s.votePlan || []).some((v) => v > 0);
      t.blur();
      return send({ t: 'settings', settings: { voteMode: 'custom', votePlan: hasOwn ? s.votePlan : auto } });
    }
    const value = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Number(t.value) : t.value;
    send({ t: 'settings', settings: { [key]: value } });
    t.blur();
  }

  function onRoomPackFile(e) {
    const f = e.target.files[0];
    e.target.value = '';
    e.target.blur();
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const pack = Core.parsePackText(reader.result);
        const v = Core.validatePack(pack);
        if (v.errors.length) return toast('Ошибка в паке: ' + v.errors[0], 'err');
        send({ t: 'roomPack', pack });
        toast(`Пак «${pack.name}» загружен`, 'ok');
      } catch (err) { toast(err.message, 'err'); }
    };
    reader.readAsText(f, 'utf-8');
  }

  // ---------- игра ----------
  const ACTION_PHASES = ['intro', 'reveal', 'discussion', 'voting', 'result'];

  function renderGame(st) {
    const g = st.game;
    if (!g) return;
    const me = st.me || {};
    const mine = g.participants.find((p) => p.id === me.id);
    const main = $('#main');
    const tw = $('.table-wrap', main);
    const scrollLeft = tw ? tw.scrollLeft : 0;
    main.innerHTML = phaseBar(st, g, mine) + resultPanel(st, g) + infoPanels(st, g) + playerTable(st, g, mine) + spectatorsLine(st, g);
    const tw2 = $('.table-wrap', main);
    if (tw2) tw2.scrollLeft = scrollLeft;
    const extra = myActions(st, g, mine);
    $('#side-extra').innerHTML = extra;
    $('[data-page="actions"]').hidden = !extra;
    if (!extra && $('.layout').dataset.view === 'actions') showPage('players');
    tickTimer();
  }

  function phaseBar(st, g, mine) {
    const me = st.me || {};
    const host = me.isHost;
    let title = '', sub = '', buttons = '';
    const round = `Раунд ${g.round} из ${g.rounds}`;
    switch (st.phase) {
      case 'intro':
        title = 'Катастрофа случилась';
        sub = 'Прочитайте, что произошло, и изучите своего персонажа — скрытые карты видны только вам.';
        if (host) buttons = '<button class="btn primary" data-act="advance">Начать раунд 1</button>';
        break;
      case 'reveal': {
        const t = g.turn;
        const myTurn = t.pid === me.id;
        title = `${round} · ход: ${esc(nameOf(st, t.pid))}`;
        if (myTurn) {
          const left = t.required - t.revealed;
          const must = t.mustCats.length && mine ? mine.cards.filter((c) => !c.revealed && t.mustCats.includes(c.cat)).length : 0;
          sub = left > 0
            ? `<b style="color:var(--accent)">Ваш ход!</b> Нажмите на свою скрытую карту, чтобы раскрыть. Осталось: ${left}.${must ? ' Сначала — ' + t.mustCats.map((id) => esc(catName(g, id))).join(', ') + '.' : ''}`
            : '<b style="color:var(--accent)">Карты раскрыты.</b> Расскажите, почему вы нужны в бункере, и завершите ход.';
          buttons = `<button class="btn primary" data-act="end-turn" ${left > 0 ? 'disabled' : ''}>Завершить ход</button>`;
        } else {
          sub = `Раскрыто карт: ${t.revealed} из ${t.required}. Следующие: ${t.order.slice(t.index + 1).map((id) => esc(nameOf(st, id))).join(', ') || '—'}`;
        }
        if (host && !myTurn) buttons += '<button class="btn sm" data-act="skip">Завершить ход за игрока</button>';
        break;
      }
      case 'discussion':
        title = `${round} · обсуждение`;
        sub = g.votesLeft > 0 ? `Обсудите, кто нужен бункеру. Дальше голосование — изгнать: ${g.votesLeft}.` : 'В этом раунде без голосования. Обсудите раскрытые карты.';
        if (host) buttons = `<button class="btn primary" data-act="advance">${g.votesLeft > 0 ? 'Начать голосование' : (g.alive <= g.capacity ? 'К финалу' : `Раунд ${g.round + 1}`)}</button>`;
        break;
      case 'voting': {
        const v = g.vote;
        const canVote = mine && mine.alive && v.voters.includes(me.id);
        title = `${round} · ${v.revote ? 'повторное голосование' : 'голосование'}`;
        sub = canVote
          ? (v.myVote ? `Ваш голос: против <b>${esc(nameOf(st, v.myVote))}</b>. Можно передумать до конца голосования.` : 'Нажмите «Против» рядом с именем игрока, которого стоит изгнать.')
          : 'Игроки в бункере голосуют.';
        sub += ` <span class="dim">Проголосовали: ${v.voted.length} из ${v.voters.length}.</span>`;
        if (host) buttons = '<button class="btn" data-act="advance">Подвести итог</button>';
        break;
      }
      case 'result': {
        const r = g.result || {};
        title = `${round} · итог голосования`;
        sub = r.exiled ? `Бункер покидает <b>${esc(nameOf(st, r.exiled))}</b>.` : esc(r.note || '');
        if (r.exiled && r.note) sub += ` <span class="dim">${esc(r.note)}</span>`;
        if (host) {
          const label = g.alive <= g.capacity ? 'К финалу' : r.tie ? 'Повторное голосование' : g.votesLeft > 0 ? 'Следующее голосование' : `Раунд ${g.round + 1}`;
          buttons = `<button class="btn primary" data-act="advance">${label}</button>`;
        }
        break;
      }
      case 'final': {
        title = 'Игра окончена';
        const surv = g.participants.filter((p) => p.alive).map((p) => esc(nameOf(st, p.id)));
        sub = `В бункере: ${surv.join(', ') || 'никого'}. Все карты раскрыты — обсудите, выживет ли эта команда.`;
        if (host) buttons = '<button class="btn primary" data-act="new-game">Новая игра</button>';
        break;
      }
      default: break;
    }
    const endBtn = host && st.phase !== 'final' ? '<button class="btn sm danger" data-act="end-game">Завершить игру</button>' : '';
    return `<div class="phasebar">
      <div class="grow"><div class="ptitle">${title}</div><div class="psub">${sub}</div></div>
      <div id="timer" class="timer ${st.deadline ? '' : 'hidden'}"></div>
      <div class="row">${buttons}${endBtn}</div>
    </div>`;
  }

  function resultPanel(st, g) {
    if (st.phase === 'final') {
      const surv = g.participants.filter((p) => p.alive);
      return `<div class="panel stack">
        <h2>Финал</h2>
        <div class="survivors">${surv.map((p) => `<span class="badge ok">${esc(nameOf(st, p.id))}</span>`).join('')}</div>
        ${g.threats.length ? `<div class="small muted">Что ждёт выживших:</div>${g.threats.map((t) => `<div class="threat"><b>${esc(t.title)}</b><div>${esc(t.text)}</div></div>`).join('')}` : ''}
      </div>`;
    }
    if (st.phase !== 'result' || !g.result) return '';
    const r = g.result;
    const max = r.tally.length ? r.tally[0].votes : 1;
    return `<div class="panel result">
      <h2>Голоса</h2>
      ${r.tally.length ? `<div class="tally">${r.tally.map((e) => `
        <div class="tally-row"><b class="nowrap" style="overflow:hidden;text-overflow:ellipsis">${esc(nameOf(st, e.id))}</b>
          <div><div class="bar"><i style="width:${Math.round(e.votes / max * 100)}%"></i></div><div class="small dim">${e.voters.map((id) => esc(nameOf(st, id))).join(', ')}</div></div>
          <b>${e.votes}</b></div>`).join('')}</div>` : '<div class="muted">Никто не проголосовал</div>'}
    </div>`;
  }

  function infoPanels(st, g) {
    return `<div class="info-grid">
      <div class="panel">
        <h2>Катастрофа</h2>
        <div class="cata-title">${esc(g.catastrophe.title)}</div>
        <div class="pre">${esc(g.catastrophe.text)}</div>
      </div>
      <div class="panel">
        <h2>Бункер</h2>
        <div class="row">
          <div class="stat"><b>${g.capacity}</b><span>мест</span></div>
          <div class="stat"><b>${g.alive}</b><span>претендентов</span></div>
          <div class="stat"><b>${Math.max(0, g.alive - g.capacity)}</b><span>лишних</span></div>
        </div>
        <div class="bunker-cards">
          ${g.bunker.map((b) => `<div class="bcard"><b>${esc(b.title)}</b>${b.text ? ' — ' + esc(b.text) : ''}</div>`).join('')}
          ${g.bunkerHidden ? `<div class="bcard locked">🔒 Ещё карт бункера: ${g.bunkerHidden} — откроются в следующих раундах</div>` : ''}
          ${!g.bunker.length && !g.bunkerHidden ? '<div class="bcard locked">О бункере ничего не известно</div>' : ''}
        </div>
      </div>
    </div>`;
  }

  function catName(g, id) { const c = g.cats.find((x) => x.id === id); return c ? c.name : id; }

  function playerTable(st, g, mine) {
    const me = st.me || {};
    const t = g.turn, v = g.vote;
    const myTurn = st.phase === 'reveal' && t && t.pid === me.id;
    const canReveal = myTurn && t.revealed < t.required;
    const canVote = st.phase === 'voting' && mine && mine.alive && v && v.voters.includes(me.id);
    const head = `<tr><th>Игрок</th>${g.cats.map((c) => `<th>${c.icon ? `<span class="th-icon">${esc(c.icon)}</span>` : ''}${esc(c.name)}</th>`).join('')}<th>Особые условия</th></tr>`;
    const rows = g.participants.map((p) => {
      const isMe = p.id === me.id;
      const cls = [isMe ? 'me' : '', t && t.pid === p.id ? 'turn' : '', p.alive ? '' : 'out'].join(' ');
      const pl = st.players.find((x) => x.id === p.id) || {};
      const badges = [];
      if (isMe) badges.push('<span class="badge info">вы</span>');
      if (p.id === st.hostId) badges.push('<span class="badge accent" title="ведущий">👑</span>');
      if (!p.alive) badges.push(`<span class="badge danger">изгнан${p.exiledRound ? ' · р.' + p.exiledRound : ''}</span>`);
      if (st.phase === 'final' && p.alive) badges.push('<span class="badge ok">в бункере</span>');
      if (t && t.pid === p.id) badges.push('<span class="badge accent">ходит</span>');
      if (v && v.immune.includes(p.id)) badges.push('<span class="badge ok">иммунитет</span>');
      if (v && v.voted.includes(p.id)) badges.push('<span class="badge" title="проголосовал(а)">✓ голос</span>');
      if (pl.left) badges.push('<span class="badge">вышел</span>');
      let voteBtn = '';
      if (canVote && p.alive && !isMe && v.candidates.includes(p.id) && !v.immune.includes(p.id)) {
        voteBtn = `<button class="btn xs vote-btn ${v.myVote === p.id ? 'selected' : ''}" data-act="vote" data-id="${p.id}">${v.myVote === p.id ? '✓ Против' : 'Против'}</button>`;
      }
      const hidden = p.cards.filter((card) => card.text === undefined).length;
      const expanded = S.expandedPlayers.has(p.id);
      const toggle = hidden ? `<button class="btn ghost hidden-toggle" data-act="hidden-cards" data-id="${p.id}" aria-expanded="${expanded}">Скрыто карт: ${hidden}</button>` : '';
      const cells = g.cats.map((c) => {
        const cards = p.cards.filter((k) => k.cat === c.id);
        const closed = cards.length && cards.every((k) => k.text === undefined);
        return `<td class="trait ${closed ? 'closed' : ''}" data-label="${esc([c.icon, c.name].filter(Boolean).join(' '))}"><div class="cell">${cards.map((k) => {
          if (k.revealed) return `<div>${esc(k.text)}${k.detail ? `<span class="detail">${esc(k.detail)}</span>` : ''}</div>`;
          if (k.text !== undefined) {
            const must = t && t.mustCats.includes(k.cat);
            const inner = `<span class="lock">🔒</span> <span class="txt">${esc(k.text)}</span>${k.detail ? `<span class="detail">${esc(k.detail)}</span>` : ''}`;
            return canReveal
              ? `<div class="mine-hidden"><button type="button" class="revealable ${must ? 'must' : ''}" data-act="reveal" data-id="${k.id}" title="Раскрыть эту карту">${inner}</button></div>`
              : `<div class="mine-hidden" title="Скрыто — видно только вам">${inner}</div>`;
          }
          return '<div class="hidden-card">🔒</div>';
        }).join('')}</div></td>`;
      }).join('');
      const acts = `<td class="conditions" data-label="Особые условия"><div class="acts">${p.actions.map((a) => a.used
        ? `<span class="act-chip used" title="${esc(a.text)}">${esc(a.title)}</span>`
        : isMe ? `<span class="act-chip" title="${esc(a.text)}">${esc(a.title)}</span>` : '<span class="act-chip" title="Не сыграна">?</span>').join('')}</div></td>`;
      return `<tr class="${cls}">
        <td class="pcell"><div class="nm"><span class="dot ${pl.connected ? '' : 'off'}"></span>${esc(nameOf(st, p.id))}</div>
          <div class="row" style="gap:4px;margin-top:4px">${badges.join('')}${voteBtn}</div>${toggle}</td>
        ${cells}${acts}</tr>`;
    }).join('');
    return `<div class="table-wrap"><table class="ptable"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
  }

  function spectatorsLine(st, g) {
    const specs = st.players.filter((p) => !g.participants.some((x) => x.id === p.id) && !p.left);
    return specs.length ? `<div class="small dim">Зрители: ${specs.map((p) => esc(p.name)).join(', ')}</div>` : '';
  }

  function actionBlocked(st, mine, a) {
    if (a.used) return 'Уже сыграна';
    if (!mine || !mine.alive) return 'Только для игроков в бункере';
    if (!ACTION_PHASES.includes(st.phase)) return 'Сейчас нельзя';
    const def = Core.EFFECTS[a.effect && a.effect.type];
    if (def && def.phase === 'voting' && st.phase !== 'voting') return 'Только во время голосования';
    return '';
  }

  function myActions(st, g, mine) {
    if (!mine) return st.phase === 'final' ? '' : '<div class="panel tight small muted">Вы зритель: видите только раскрытые карты.</div>';
    if (!mine.actions.length) return '';
    return `<div class="panel tight">
      <h2 style="margin-bottom:8px">Мои особые условия</h2>
      <div class="mycards">${mine.actions.map((a) => {
        const blocked = actionBlocked(st, mine, a);
        const eff = Core.describeEffect(a.effect || {}, (id) => catName(g, id));
        return `<div class="action-card ${a.used ? 'used' : ''}">
          <div class="t">${esc(a.title)}</div>
          <div class="small">${esc(a.text)}</div>
          ${eff ? `<div class="e">${esc(eff)}</div>` : '<div class="e">Исполняется вручную</div>'}
          <div class="row" style="margin-top:8px">${a.used ? '<span class="badge">сыграна</span>'
            : `<button class="btn xs primary" data-act="use-action" data-id="${a.id}" ${blocked ? 'disabled' : ''}>Сыграть</button>${blocked ? `<span class="small dim">${esc(blocked)}</span>` : ''}`}</div>
        </div>`;
      }).join('')}</div>
    </div>`;
  }

  function openActionModal(actionId) {
    const st = S.state, g = st.game, me = st.me;
    const mine = g.participants.find((p) => p.id === me.id);
    const a = mine && mine.actions.find((x) => x.id === actionId);
    if (!a) return;
    const eff = a.effect || { type: 'manual' };
    const def = Core.EFFECTS[eff.type] || Core.EFFECTS.manual;
    let fields = '';
    if (def.category && (!eff.category || eff.category === '*')) {
      fields += `<label class="field"><span>Характеристика</span><select class="input" id="am-cat">${g.cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>`;
    }
    if (eff.target === 'chosen') {
      const opts = g.participants.filter((p) => p.alive && (p.id !== me.id || !['swap', 'reveal'].includes(eff.type)));
      fields += `<label class="field"><span>Игрок</span><select class="input" id="am-target">${opts.map((p) => `<option value="${p.id}">${esc(nameOf(st, p.id))}${p.id === me.id ? ' (вы)' : ''}</option>`).join('')}</select></label>`;
    }
    if (eff.target === 'exiled') {
      const opts = g.participants.filter((p) => !p.alive);
      if (!opts.length) return toast('Изгнанных игроков пока нет', 'err');
      fields += `<label class="field"><span>Кого вернуть</span><select class="input" id="am-target">${opts.map((p) => `<option value="${p.id}">${esc(nameOf(st, p.id))}</option>`).join('')}</select></label>`;
    }
    const descr = Core.describeEffect(eff, (id) => catName(g, id));
    openModal(`<h3>${esc(a.title)}</h3>
      <p>${esc(a.text)}</p>
      ${descr ? `<p class="small" style="color:var(--info)">${esc(descr)}</p>` : '<p class="small muted">Автоматического эффекта нет: карта откроется всем, условие исполняете вы и ведущий.</p>'}
      <div class="stack">${fields}</div>
      <div class="row" style="justify-content:flex-end;margin-top:14px">
        <button class="btn" data-act="modal-close">Отмена</button>
        <button class="btn primary" id="am-ok">Сыграть карту</button></div>`);
    $('#am-ok').onclick = () => {
      const msg = { t: 'useAction', actionId };
      if ($('#am-cat')) msg.category = $('#am-cat').value;
      if ($('#am-target')) msg.target = $('#am-target').value;
      send(msg);
      closeModal();
    };
  }

  // ---------- таймер и уведомления ----------
  function tickTimer() {
    const el = $('#timer');
    const st = S.state;
    if (!el || !st) return;
    if (!st.deadline) { el.classList.add('hidden'); return; }
    const left = Math.max(0, Math.round((st.deadline - (Date.now() + S.clockOffset)) / 1000));
    el.classList.remove('hidden');
    el.classList.toggle('low', left <= 10);
    el.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
  }
  setInterval(tickTimer, 250);

  function notify(prev, st, chatHidden) {
    const g = st.game, me = st.me || {};
    let attention = '';
    if (g && st.phase === 'reveal' && g.turn && g.turn.pid === me.id && !(prev && prev.game && prev.phase === 'reveal' && prev.game.turn && prev.game.turn.pid === me.id)) {
      beep(740); toast('Ваш ход!', 'ok'); attention = 'Ваш ход';
    }
    if (g && st.phase === 'voting' && (!prev || prev.phase !== 'voting')) {
      const mine = g.participants.find((p) => p.id === me.id);
      if (mine && mine.alive) { beep(520); attention = 'Голосование'; }
    }
    const lastId = (c) => (c && c.length ? c[c.length - 1].id : null);
    if (prev && st.chat.length && !st.chat[st.chat.length - 1].system && lastId(prev.chat) !== lastId(st.chat)) {
      if (document.hidden) attention = attention || 'Новое сообщение';
      if (chatHidden) $('[data-page="chat"]').classList.add('unread');
    }
    if (attention && document.hidden) document.title = '● ' + attention + ' — Убежище';
    else if (!document.hidden) document.title = `${st.code} — Убежище`;
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.state) document.title = `${S.state.code} — Убежище`; });

  // ---------- действия ----------
  function copyInvite() {
    const st = S.state;
    if (!st) return;
    const url = location.origin + '/?room=' + st.code;
    const done = () => toast('Ссылка скопирована: ' + url, 'ok');
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url).then(done, () => prompt('Ссылка-приглашение:', url));
    else prompt('Ссылка-приглашение:', url);
  }

  function act(name, el) {
    const id = el && el.dataset.id;
    const st = S.state;
    switch (name) {
      case 'rules': showRules(); break;
      case 'page': showPage(el.dataset.page); break;
      case 'hidden-cards':
        if (S.expandedPlayers.has(id)) S.expandedPlayers.delete(id);
        else S.expandedPlayers.add(id);
        el.setAttribute('aria-expanded', S.expandedPlayers.has(id));
        break;
      case 'create': { const n = readName(); if (n) send({ t: 'create', name: n }); break; }
      case 'join': {
        const n = readName(); if (!n) return;
        const code = $('#code').value.trim().toUpperCase();
        if (!code) { toast('Введите код комнаты', 'err'); $('#code').focus(); return; }
        send({ t: 'join', code, name: n });
        break;
      }
      case 'resume-last': {
        const last = kv.get(LKEY);
        if (!last) return;
        S.session = { code: last.code, token: last.token };
        kv.set(SKEY, S.session, true);
        send({ t: 'resume', code: last.code, token: last.token });
        break;
      }
      case 'reclaim':
        S.replaced = false; banner('');
        if (S.ws) S.ws.close();
        connect();
        break;
      case 'copy': copyInvite(); break;
      case 'leave':
        confirmBox(st && st.phase !== 'lobby' ? 'Выйти из комнаты? Ваш персонаж останется в игре без вас.' : 'Выйти из комнаты?', 'Выйти', () => {
          send({ t: 'leave' });
          clearSession(); goHome();
        });
        break;
      case 'tab': S.sideTab = el.dataset.tab; S.feedKey = ''; S.prevFeedInit = false; renderFeed(st); break;
      case 'start': send({ t: 'start' }); break;
      case 'advance': send({ t: 'advance' }); break;
      case 'skip': send({ t: 'skipTurn' }); break;
      case 'end-turn': send({ t: 'endTurn' }); break;
      case 'end-game': confirmBox('Завершить игру досрочно и раскрыть все карты?', 'Завершить', () => send({ t: 'endGame' })); break;
      case 'new-game': send({ t: 'newGame' }); break;
      case 'reveal': send({ t: 'reveal', cardId: id }); break;
      case 'vote': send({ t: 'vote', target: id }); break;
      case 'use-action': openActionModal(id); break;
      case 'modal-close': closeModal(); break;
      case 'kick': confirmBox(`Удалить игрока «${nameOf(st, id)}» из комнаты?`, 'Удалить', () => send({ t: 'kick', playerId: id })); break;
      case 'host': confirmBox(`Передать роль ведущего игроку «${nameOf(st, id)}»?`, 'Передать', () => send({ t: 'transferHost', playerId: id })); break;
      case 'spec': send({ t: 'spectate', playerId: id, value: !!el.dataset.val }); break;
      default: break;
    }
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (el.dataset.act === 'spec-self') return; // обрабатывается в change
    if (el.tagName === 'A' || el.tagName === 'BUTTON') e.preventDefault();
    act(el.dataset.act, el);
  });
  document.addEventListener('change', (e) => {
    if (e.target.dataset && e.target.dataset.act === 'spec-self') send({ t: 'spectate', value: e.target.checked });
  });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // ---------- старт ----------
  if (!S.session) goHome();
  else $('#screen').innerHTML = '<div class="home"><div class="muted">Подключение к комнате…</div></div>';
  connect();
})();
