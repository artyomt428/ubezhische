/* Конструктор паков «Убежища» */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const Core = window.PackCore;
  const DKEY = 'ubezh.editor.draft', KKEY = 'ubezh.editor.keys';
  const kv = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* переполнение — пропускаем */ } }
  };

  const STD_CATS = [
    ['profession', 'Профессия', '💼', true], ['biology', 'Биология', '🧬'], ['health', 'Здоровье', '❤️'], ['hobby', 'Хобби', '🎯'],
    ['phobia', 'Фобия', '😱'], ['trait', 'Характер', '🎭'], ['baggage', 'Багаж', '🎒'], ['fact', 'Факт', '📌']
  ];
  const SECTIONS = {
    catastrophes: { title: 'Катастрофы', item: 'катастрофу', hint: 'Одна катастрофа выбирается случайно в начале партии. Укажите, что случилось и сколько придётся сидеть в бункере.' },
    bunker: { title: 'Карты бункера', item: 'карту бункера', hint: 'В каждом раунде открывается одна карта: помещения, запасы, проблемы бункера.' },
    threats: { title: 'Угрозы финала', item: 'угрозу', hint: 'Открываются в финале — выжившие обсуждают, справятся ли они.' }
  };

  function blankPack() {
    return {
      format: Core.FORMAT, version: Core.VERSION, id: 'my-pack', name: 'Мой пак', author: '', description: '',
      categories: STD_CATS.map(([id, name, icon, first]) => ({ id, name, icon, count: 1, revealFirst: !!first, cards: [] })),
      catastrophes: [], bunker: [], actions: [], threats: []
    };
  }

  const draft = kv.get(DKEY);
  const E = { pack: draft && draft.pack ? draft.pack : blankPack(), section: (draft && draft.section) || 'meta', serverPacks: [], saveTimer: null };

  // ---------- общее ----------
  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = text;
    $('#toast').appendChild(el);
    setTimeout(() => el.remove(), kind === 'err' ? 5000 : 3000);
  }
  function openModal(html) { const m = $('#modal'); m.innerHTML = '<div class="modal-box">' + html + '</div>'; m.classList.remove('hidden'); }
  function closeModal() { $('#modal').classList.add('hidden'); }
  function confirmBox(text, okLabel, onOk) {
    openModal(`<h3>Подтвердите</h3><p>${esc(text)}</p><div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-act="modal-close">Отмена</button><button class="btn danger" id="confirm-ok">${esc(okLabel)}</button></div>`);
    $('#confirm-ok').onclick = () => { closeModal(); onOk(); };
  }
  function saveDraft() {
    clearTimeout(E.saveTimer);
    $('#save-state').textContent = 'сохранение…';
    E.saveTimer = setTimeout(() => {
      kv.set(DKEY, { pack: E.pack, section: E.section, ts: Date.now() });
      $('#save-state').textContent = 'черновик сохранён в браузере';
    }, 400);
  }
  function setPath(path, value) {
    const parts = path.split('.');
    let o = E.pack;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = value;
  }
  function readVal(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.type === 'number') { const n = parseInt(el.value, 10); return Number.isNaN(n) ? 0 : n; }
    return el.value;
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function loadPack(pack, note) {
    toggleMenu();
    E.pack = Core.normalizePack(pack);
    E.section = 'meta';
    render(); saveDraft();
    if (note) toast(note, 'ok');
  }
  function catLabel(c) { return (c.icon ? c.icon + ' ' : '') + (c.name || c.id || 'без названия'); }

  // ---------- навигация ----------
  function renderNav() {
    const P = E.pack;
    const v = Core.validatePack(Core.normalizePack(P));
    const item = (sec, label, cnt, sub) => `<button class="nav-item ${sub ? 'nav-sub' : ''} ${E.section === sec ? 'on' : ''}" data-act="go" data-sec="${sec}"><span>${label}</span>${cnt !== undefined ? `<span class="cnt">${cnt}</span>` : ''}</button>`;
    $('#nav').innerHTML = [
      item('meta', '📝 Описание пака'),
      '<div class="nav-sep"></div>',
      `<div class="row between" style="padding:2px 10px"><span class="small muted">ХАРАКТЕРИСТИКИ</span><button class="btn xs ghost" data-act="add-cat" title="Добавить характеристику">+ добавить</button></div>`,
      P.categories.map((c, i) => item('cat:' + i, esc(catLabel(c)), c.cards.length, true)).join('') || '<div class="small dim" style="padding:4px 18px">нет характеристик</div>',
      '<div class="nav-sep"></div>',
      item('catastrophes', '☢️ Катастрофы', P.catastrophes.length),
      item('bunker', '🏚️ Карты бункера', P.bunker.length),
      item('actions', '🃏 Особые условия', P.actions.length),
      item('threats', '⚠️ Угрозы финала', P.threats.length),
      '<div class="nav-sep"></div>',
      item('check', `✅ Проверка и превью ${v.errors.length ? `<span class="badge danger">${v.errors.length}</span>` : v.warnings.length ? `<span class="badge accent">${v.warnings.length}</span>` : ''}`)
    ].join('');
  }

  // ---------- разделы ----------
  function renderMeta() {
    const P = E.pack;
    return `
      <div class="panel stack">
        <h2>Описание пака</h2>
        <div class="settings-grid meta-fields">
          <label class="field"><span>Название</span><input class="input" data-path="name" data-live value="${esc(P.name)}" maxlength="80"></label>
          <label class="field"><span>id (латиница, уникальный на сервере)</span>
            <div class="row"><input class="input grow mono" data-path="id" data-slug value="${esc(P.id)}" maxlength="40"><button class="btn sm" data-act="id-from-name" title="Сделать из названия">↺</button></div></label>
          <label class="field"><span>Автор</span><input class="input" data-path="author" value="${esc(P.author)}" maxlength="80"></label>
        </div>
        <label class="field"><span>Описание (видно в лобби)</span><textarea class="input" data-path="description" maxlength="1500">${esc(P.description)}</textarea></label>
      </div>
      <div class="panel stack">
        <h2>Как устроены паки</h2>
        <ul class="small muted" style="margin:0;padding-left:18px">
          <li><b>Характеристики</b> — колоды карт персонажа. Каждому игроку раздаётся по карте из каждой (или несколько — поле «Карт на игрока»).</li>
          <li><b>Паки объединяются.</b> Ведущий может выбрать несколько паков: характеристики с одинаковым id сливаются в одну колоду. Так делаются дополнения — например, пак только с новыми профессиями (id <code>profession</code>).</li>
          <li><b>Особые условия</b> — карты с эффектами, которые движок исполняет сам: обмен, замена, раскрытие, иммунитет и т. д.</li>
          <li>Пак хранится в <b>JSON</b> или <b>XML</b> — скачайте файл или опубликуйте на сервер, чтобы он появился в лобби.</li>
        </ul>
        <div class="row">
          <button class="btn sm" data-act="copy-base">Начать с копии базового набора</button>
          <button class="btn sm" data-act="std-cats">Добавить стандартные характеристики</button>
        </div>
      </div>`;
  }

  function renderCategory(i) {
    const c = E.pack.categories[i];
    if (!c) { E.section = 'meta'; return renderMeta(); }
    const rows = c.cards.map((k, j) => `
      <div class="card-row">
        <span class="num">${j + 1}</span>
        <input class="input sm" data-path="categories.${i}.cards.${j}.text" value="${esc(k.text)}" placeholder="Текст карты" maxlength="600">
        <input class="input sm" data-path="categories.${i}.cards.${j}.detail" value="${esc(k.detail || '')}" placeholder="Пояснение (необязательно)" maxlength="300">
        <button class="btn xs ghost" data-act="del-card" data-i="${j}" title="Удалить">✕</button>
      </div>`).join('');
    return `
      <div class="panel stack">
        <div class="row between"><h3>${esc(catLabel(c))}</h3>
          <div class="row"><button class="btn sm ghost" data-act="cat-move" data-d="-1" ${i === 0 ? 'disabled' : ''}>↑</button><button class="btn sm ghost" data-act="cat-move" data-d="1" ${i === E.pack.categories.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="btn sm danger" data-act="del-cat">Удалить характеристику</button></div></div>
        <div class="settings-grid">
          <label class="field"><span>Название</span><input class="input sm" data-path="categories.${i}.name" data-live value="${esc(c.name)}" maxlength="40"></label>
          <label class="field"><span>id</span><input class="input sm mono" data-path="categories.${i}.id" data-slug value="${esc(c.id)}" maxlength="40"></label>
          <label class="field"><span>Значок (эмодзи)</span><input class="input sm" data-path="categories.${i}.icon" data-live value="${esc(c.icon)}" maxlength="8"></label>
          <label class="field"><span>Карт на игрока</span><input class="input sm" type="number" min="1" max="5" data-path="categories.${i}.count" value="${esc(c.count)}"></label>
        </div>
        <label class="check"><input type="checkbox" data-path="categories.${i}.revealFirst" ${c.revealFirst ? 'checked' : ''}> обязательно раскрыть в 1-м раунде (как профессию)</label>
      </div>
      <div class="panel stack">
        <div class="row between"><h2>Карты · ${c.cards.length}</h2><button class="btn sm" data-act="sample" data-i="${i}">🎲 Пример раздачи</button></div>
        <div id="sample"></div>
        <div class="hint">Шаблоны в тексте: <code>{18-80}</code> — случайное число, <code>{1-30:год,года,лет}</code> — число со склонением («1 год», «3 года», «12 лет»), <code>{лёгкая|тяжёлая}</code> — случайный вариант.</div>
        <div class="card-rows">${rows || '<div class="muted small">Карт пока нет</div>'}</div>
        <div class="row"><button class="btn sm" data-act="add-card">+ Карта</button></div>
        <details>
          <summary class="small muted" style="cursor:pointer">Добавить много карт сразу</summary>
          <div class="stack" style="margin-top:8px">
            <textarea id="bulk" class="input" rows="6" placeholder="По одной карте в строке.&#10;Пояснение можно добавить после « | », например:&#10;Хирург, стаж {2-30:год,года,лет} | Может оперировать"></textarea>
            <div><button class="btn sm primary" data-act="bulk-add">Добавить строки</button></div>
          </div>
        </details>
      </div>`;
  }

  function renderTextSection(key) {
    const meta = SECTIONS[key];
    const list = E.pack[key];
    return `
      <div class="panel stack">
        <div class="row between"><h2>${meta.title} · ${list.length}</h2><button class="btn sm" data-act="add-item">+ Добавить ${meta.item}</button></div>
        <div class="hint">${meta.hint} Шаблоны <code>{1-5:год,года,лет}</code> и <code>{а|б}</code> работают и здесь.</div>
        ${list.map((x, i) => `
          <div class="tcard">
            <div class="row"><input class="input sm grow" data-path="${key}.${i}.title" value="${esc(x.title)}" placeholder="Название" maxlength="120"><button class="btn xs ghost" data-act="del-item" data-i="${i}" title="Удалить">✕</button></div>
            <textarea class="input" rows="2" data-path="${key}.${i}.text" placeholder="Описание" maxlength="600">${esc(x.text)}</textarea>
          </div>`).join('') || '<div class="muted small">Пока пусто</div>'}
        ${list.length ? `<div><button class="btn sm" data-act="add-item">+ Добавить ${meta.item}</button></div>` : ''}
      </div>`;
  }

  function editActionMode(play, i, second) {
    const e = play.effect || { type: 'manual' };
    const def = Core.EFFECTS[e.type] || Core.EFFECTS.manual;
    const path = 'actions.' + i + (second ? '.alternative' : '');
    return `<div class="edit-mode">
      <textarea class="input" rows="2" data-path="${path}.text" placeholder="Текст карты для игроков" maxlength="600">${esc(play.text)}</textarea>
      <div class="row">
        <label class="field effect-field"><span>Эффект</span>
          <select class="input sm" data-effect="${i}" data-second="${second ? 1 : 0}">${Object.entries(Core.EFFECTS).map(([k,d]) => `<option value="${k}" ${k === e.type ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select></label>
        ${def.category ? `<label class="field effect-field"><span>Характеристика (id)</span><input class="input sm mono" list="cat-ids" data-path="${path}.effect.category" value="${esc(e.category || '*')}"></label>` : ''}
        ${def.targets.length > 1 ? `<label class="field effect-field"><span>Цель</span><select class="input sm" data-path="${path}.effect.target">${def.targets.map(t => `<option value="${t}" ${t === e.target ? 'selected' : ''}>${esc(Core.TARGETS[t])}</option>`).join('')}</select></label>` : ''}
        ${def.value ? `<label class="field"><span>Изменение</span><input class="input sm" type="number" min="-10" max="10" data-path="${path}.effect.value" value="${esc(e.value || 1)}"></label>` : ''}
      </div>
      <div class="small dim">${esc(def.hint)}${def.phase === 'voting' ? ' · во время голосования' : def.phase === 'result' ? ' · после подсчёта' : ''}</div>
    </div>`;
  }

  function renderActions() {
    const P = E.pack;
    return `<div class="panel stack">
      <div class="row between"><h2>Особые условия · ${P.actions.length}</h2><button class="btn sm" data-act="add-action">+ Добавить</button></div>
      <div class="hint">У карты может быть два хода. Игрок выбирает один, второй сгорает. Старые версии игры читают и сохраняют только основной ход. В поле характеристики введите id или <code>*</code> для выбора игроком.</div>
      <datalist id="cat-ids"><option value="*">на выбор игрока</option>${P.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</datalist>
      ${P.actions.map((a, i) => `<div class="tcard">
        <div class="row"><input class="input sm grow" data-path="actions.${i}.title" value="${esc(a.title)}" placeholder="Название карты" maxlength="120"><button class="btn xs ghost" data-act="del-action" data-i="${i}" title="Удалить">✕</button></div>
        ${a.alternative ? '<b class="small">Основной ход</b>' : ''}
        ${editActionMode(a, i, false)}
        ${a.alternative ? `<div class="row between alt-heading"><b class="small">Второй ход</b><button class="btn xs ghost" data-act="del-alt" data-i="${i}">Убрать вариант</button></div>
          ${editActionMode(a.alternative, i, true)}`
          : `<button class="btn sm" data-act="add-alt" data-i="${i}">+ Второй ход</button>`}
      </div>`).join('') || '<div class="muted small">Пока пусто</div>'}
      ${P.actions.length ? '<div><button class="btn sm" data-act="add-action">+ Добавить</button></div>' : ''}
    </div>`;
  }

  function renderCheck() {
    const pack = Core.normalizePack(E.pack);
    const v = Core.validatePack(pack);
    const s = Core.summarize(pack).counts;
    const keys = kv.get(KKEY) || {};
    const onServer = E.serverPacks.find((p) => p.id === pack.id);
    return `
      <div class="panel stack">
        <h2>Проверка</h2>
        ${v.errors.length || v.warnings.length ? `<ul class="issues" style="margin:0;padding-left:18px">
          ${v.errors.map((e) => `<li class="e">Ошибка: ${esc(e)}</li>`).join('')}
          ${v.warnings.map((w) => `<li class="w">${esc(w)}</li>`).join('')}</ul>` : '<div style="color:var(--ok)">Ошибок нет — пак готов к игре.</div>'}
        <div class="row">
          <div class="stat"><b>${s.categories}</b><span>характеристик</span></div>
          <div class="stat"><b>${s.cards}</b><span>карт</span></div>
          <div class="stat"><b>${s.catastrophes}</b><span>катастроф</span></div>
          <div class="stat"><b>${s.bunker}</b><span>карт бункера</span></div>
          <div class="stat"><b>${s.actions}</b><span>особых условий</span></div>
          <div class="stat"><b>${s.threats}</b><span>угроз</span></div>
        </div>
        <div class="small muted">Сколько игроков выдержит колода без повторов: ${pack.categories.some((c) => c.cards.length) ? Math.min(...pack.categories.filter((c) => c.cards.length).map((c) => Math.floor(c.cards.length / c.count))) : 0}
          (при нехватке карты перемешиваются заново и могут повториться).</div>
      </div>
      <div class="panel stack">
        <div class="row between"><h2>Предпросмотр персонажа</h2><button class="btn sm" data-act="gen-char">🎲 Сгенерировать</button></div>
        <div id="char-preview" class="muted small">Нажмите «Сгенерировать», чтобы посмотреть случайного персонажа из этого пака.</div>
      </div>
      <div class="panel stack">
        <h2>Публикация на сервер</h2>
        <p class="small muted">После публикации пак появится в лобби у всех, кто играет на этом сервере. Обновлять и удалять его можно только из этого браузера — здесь хранится ваш ключ автора.</p>
        ${onServer ? `<div class="small">На сервере уже есть пак с id <code>${esc(pack.id)}</code>${onServer.builtin ? ' — это встроенный пак, для публикации смените id.' : keys[pack.id] ? ' — вы его автор.' : ' — опубликован не из этого браузера.'}</div>` : ''}
        <div class="row"><button class="btn primary" data-act="publish">Опубликовать</button>
          ${onServer && !onServer.builtin && keys[pack.id] ? '<button class="btn danger" data-act="unpublish">Удалить с сервера</button>' : ''}</div>
      </div>`;
  }

  function render() {
    renderNav();
    const sec = E.section;
    let html;
    if (sec === 'meta') html = renderMeta();
    else if (sec.startsWith('cat:')) html = renderCategory(+sec.slice(4));
    else if (SECTIONS[sec]) html = renderTextSection(sec);
    else if (sec === 'actions') html = renderActions();
    else if (sec === 'check') html = renderCheck();
    else { E.section = 'meta'; html = renderMeta(); }
    $('#content').innerHTML = html;
  }

  // ---------- сервер ----------
  async function refreshServerPacks() {
    try {
      E.serverPacks = await (await fetch('/api/packs')).json();
    } catch (e) { E.serverPacks = []; }
    $('#server-packs').innerHTML = '<option value="">— пак с сервера —</option>' + E.serverPacks.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.builtin ? ' (встроенный)' : ''}</option>`).join('');
  }
  async function fetchPack(id) {
    const r = await fetch('/api/packs/' + encodeURIComponent(id));
    if (!r.ok) throw new Error('Не удалось загрузить пак');
    return r.json();
  }
  async function publish() {
    const pack = Core.normalizePack(E.pack);
    const v = Core.validatePack(pack);
    if (v.errors.length) { E.section = 'check'; render(); return toast('Сначала исправьте ошибки', 'err'); }
    const keys = kv.get(KKEY) || {};
    try {
      const r = await fetch('/api/packs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack, key: keys[pack.id] }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Ошибка сервера');
      keys[data.id] = data.key;
      kv.set(KKEY, keys);
      await refreshServerPacks();
      if (E.section === 'check') render();
      toast(`Пак «${pack.name}» опубликован — он уже доступен в лобби`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }
  async function unpublish() {
    const id = Core.normalizePack(E.pack).id;
    const keys = kv.get(KKEY) || {};
    const r = await fetch('/api/packs/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'x-pack-key': keys[id] || '' } });
    const data = await r.json();
    if (!r.ok) return toast(data.error || 'Ошибка', 'err');
    delete keys[id]; kv.set(KKEY, keys);
    await refreshServerPacks();
    render();
    toast('Пак удалён с сервера (черновик в браузере остался)', 'ok');
  }

  // восстановление: публикуем паки из файла выгрузки (или отдельных файлов паков)
  async function importPacks(files) {
    const packs = [], report = [];
    for (const f of files) {
      try { packs.push(...Core.parsePackFile(await f.text())); }
      catch (e) { report.push({ name: f.name, ok: false, msg: 'не читается: ' + e.message }); }
    }
    if (!packs.length && !report.length) return;
    const keys = kv.get(KKEY) || {};
    for (const pack of packs) {
      const label = `«${pack.name || pack.id}» (${pack.id})`;
      const v = Core.validatePack(pack);
      if (v.errors.length) { report.push({ name: label, ok: false, msg: v.errors[0] }); continue; }
      try {
        const r = await fetch('/api/packs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack, key: keys[pack.id] }) });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'ошибка сервера');
        keys[data.id] = data.key;
        report.push({ name: label, ok: true });
      } catch (e) { report.push({ name: label, ok: false, msg: e.message }); }
    }
    kv.set(KKEY, keys);
    await refreshServerPacks();
    if (E.section === 'check') render();
    const okN = report.filter((x) => x.ok).length;
    openModal(`<h3>Загрузка паков</h3>
      <p>Опубликовано: <b>${okN}</b> из ${report.length}.</p>
      <ul class="import-report">${report.map((x) => `<li class="${x.ok ? 'ok' : 'err'}">${x.ok ? '✓' : '✗'} ${esc(x.name)}${x.msg ? ` — <span class="dim">${esc(x.msg)}</span>` : ''}</li>`).join('')}</ul>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="modal-close">Готово</button></div>`);
  }

  // ---------- действия ----------
  function sectionKey() { return E.section; }
  function curCat() { return E.pack.categories[+E.section.slice(4)]; }

  function toggleMenu(id) {
    for (const button of document.querySelectorAll('.editor-menu button')) {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      const open = panel.id === id && !panel.classList.contains('expanded');
      panel.classList.toggle('expanded', open);
      button.setAttribute('aria-expanded', open);
    }
    window.scrollTo(0, 0);
  }

  function act(name, el) {
    const P = E.pack;
    switch (name) {
      case 'toggle-tools': toggleMenu('tools'); break;
      case 'toggle-nav': toggleMenu('nav'); break;
      case 'go': E.section = el.dataset.sec; render(); saveDraft(); toggleMenu(); break;
      case 'modal-close': closeModal(); break;
      case 'new':
        confirmBox('Начать новый пак? Текущий черновик будет заменён (скачайте его, если он нужен).', 'Новый пак', () => loadPack(blankPack(), 'Создан новый пак'));
        break;
      case 'id-from-name': P.id = Core.slug(P.name) || 'my-pack'; render(); saveDraft(); break;
      case 'copy-base':
        confirmBox('Заменить черновик копией базового набора?', 'Заменить', async () => {
          try {
            const base = await fetchPack('base-ru');
            base.id = 'my-pack'; base.name = 'Мой набор (на основе базового)'; base.author = '';
            loadPack(base, 'Скопирован базовый набор — меняйте как угодно');
          } catch (e) { toast(e.message, 'err'); }
        });
        break;
      case 'std-cats': {
        let added = 0;
        STD_CATS.forEach(([id, n, icon, first]) => { if (!P.categories.some((c) => c.id === id)) { P.categories.push({ id, name: n, icon, count: 1, revealFirst: !!first, cards: [] }); added++; } });
        render(); saveDraft(); toast(added ? `Добавлено характеристик: ${added}` : 'Все стандартные уже есть', 'ok');
        break;
      }
      case 'add-cat': {
        toggleMenu();
        let n = P.categories.length + 1, id = 'cat' + n;
        while (P.categories.some((c) => c.id === id)) id = 'cat' + (++n);
        P.categories.push({ id, name: 'Новая характеристика', icon: '', count: 1, revealFirst: false, cards: [] });
        E.section = 'cat:' + (P.categories.length - 1);
        render(); saveDraft();
        break;
      }
      case 'del-cat': {
        const c = curCat();
        confirmBox(`Удалить характеристику «${c.name || c.id}» и все её карты (${c.cards.length})?`, 'Удалить', () => {
          P.categories.splice(+E.section.slice(4), 1); E.section = 'meta'; render(); saveDraft();
        });
        break;
      }
      case 'cat-move': {
        const i = +E.section.slice(4), j = i + +el.dataset.d;
        if (j < 0 || j >= P.categories.length) return;
        [P.categories[i], P.categories[j]] = [P.categories[j], P.categories[i]];
        E.section = 'cat:' + j; render(); saveDraft();
        break;
      }
      case 'add-card': {
        curCat().cards.push({ text: '', detail: '' });
        render(); saveDraft();
        const inputs = document.querySelectorAll('.card-row input[data-path$=".text"]');
        if (inputs.length) inputs[inputs.length - 1].focus();
        break;
      }
      case 'del-card': curCat().cards.splice(+el.dataset.i, 1); render(); saveDraft(); break;
      case 'bulk-add': {
        const lines = $('#bulk').value.split('\n').map((l) => l.trim()).filter(Boolean);
        lines.forEach((l) => { const [text, ...rest] = l.split(' | '); curCat().cards.push({ text: text.trim(), detail: rest.join(' | ').trim() }); });
        render(); saveDraft(); toast(`Добавлено карт: ${lines.length}`, 'ok');
        break;
      }
      case 'sample': {
        const c = Core.normalizePack({ categories: [curCat()] }).categories[0];
        const box = $('#sample');
        if (!c || !c.cards.length) { box.innerHTML = '<div class="muted small">Добавьте карты</div>'; return; }
        const picks = [];
        const deck = c.cards.slice().sort(() => Math.random() - 0.5);
        for (let k = 0; k < Math.min(5, deck.length); k++) { const card = deck[k]; picks.push(esc(Core.expandTemplate(card.text)) + (card.detail ? ` <span class="dim">(${esc(Core.expandTemplate(card.detail))})</span>` : '')); }
        box.innerHTML = '<div class="hint">' + picks.map((p) => '• ' + p).join('<br>') + '</div>';
        break;
      }
      case 'add-item': E.pack[sectionKey()].push({ title: '', text: '' }); render(); saveDraft(); break;
      case 'del-item': E.pack[sectionKey()].splice(+el.dataset.i, 1); render(); saveDraft(); break;
      case 'add-action': P.actions.push({ title: '', text: '', effect: { type: 'manual' } }); render(); saveDraft(); break;
      case 'add-alt': {
        const i = Number(el.dataset.i);
        P.actions[i].alternative = { text: '', effect: { type: 'manual' } };
        render(); saveDraft();
        $('[data-path="actions.' + i + '.alternative.text"]').focus();
        break;
      }
      case 'del-alt': {
        const a = P.actions[Number(el.dataset.i)];
        confirmBox('Удалить второй ход? Основной ход останется.', 'Убрать', () => {
          delete a.alternative; render(); saveDraft();
        });
        break;
      }
      case 'del-action': P.actions.splice(+el.dataset.i, 1); render(); saveDraft(); break;
      case 'gen-char': {
        const pack = Core.normalizePack(E.pack);
        const m = Core.mergePacks([pack]);
        const rnd = (a) => a[Math.floor(Math.random() * a.length)];
        const rows = m.categories.map((c) => {
          const cards = [];
          for (let k = 0; k < c.count; k++) cards.push(Core.expandTemplate(rnd(c.cards).text));
          return `<dt>${esc(catLabel(c))}</dt><dd>${cards.map(esc).join('<br>')}</dd>`;
        });
        const cat = m.catastrophes.length ? rnd(m.catastrophes) : null;
        const acts = m.actions.length ? [rnd(m.actions)] : [];
        const modes = a => [a, a.alternative].filter(Boolean).map(mode => esc(Core.expandTemplate(mode.text) || Core.EFFECTS[mode.effect.type]?.label)).join(' <b>или</b> ');
        $('#char-preview').innerHTML = (rows.length ? `<dl class="preview-char">${rows.join('')}${acts.map((a) => `<dt>🃏 Особое условие</dt><dd><b>${esc(a.title)}</b> — ${modes(a)}</dd>`).join('')}</dl>` : '<div class="muted">Нет характеристик с картами</div>') +
          (cat ? `<div class="hint" style="margin-top:10px"><b style="color:var(--rust)">${esc(cat.title)}</b> — ${esc(Core.expandTemplate(cat.text))}</div>` : '');
        break;
      }
      case 'download-json': { const p = Core.normalizePack(E.pack); download(p.id + '.json', Core.toJSON(p), 'application/json'); break; }
      case 'download-xml': { const p = Core.normalizePack(E.pack); download(p.id + '.xml', Core.toXML(p), 'application/xml'); break; }
      case 'publish': publish(); break;
      case 'unpublish': confirmBox('Удалить пак с сервера? Он пропадёт из лобби у всех.', 'Удалить', unpublish); break;
      case 'load-server': {
        const id = $('#server-packs').value;
        if (!id) return toast('Выберите пак в списке', 'err');
        const info = E.serverPacks.find((p) => p.id === id);
        confirmBox(`Открыть пак «${info ? info.name : id}» в редакторе? Текущий черновик будет заменён.`, 'Открыть', async () => {
          try {
            const pack = await fetchPack(id);
            if (info && info.builtin) { pack.id = pack.id + '-my'; pack.name = pack.name + ' (моя версия)'; }
            loadPack(pack, info && info.builtin ? 'Встроенный пак открыт как копия с новым id' : 'Пак открыт');
          } catch (e) { toast(e.message, 'err'); }
        });
        break;
      }
      default: break;
    }
  }

  // ---------- события ----------
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    act(el.dataset.act, el);
  });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  const content = $('#content');
  content.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.dataset.path) return;
    setPath(el.dataset.path, readVal(el));
    saveDraft();
    if (el.dataset.live !== undefined) renderNav();
  });
  content.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.effect !== undefined) {
      const card = E.pack.actions[+el.dataset.effect];
      const a = el.dataset.second === '1' ? card.alternative : card;
      const def = Core.EFFECTS[el.value];
      const prev = a.effect || {};
      a.effect = { type: el.value };
      if (def.category) a.effect.category = prev.category || '*';
      if (def.targets.length) a.effect.target = def.targets.includes(prev.target) ? prev.target : def.targets[0];
      if (def.value) a.effect.value = prev.value || 1;
      render(); saveDraft();
      return;
    }
    if (el.dataset.slug !== undefined) {
      const v = Core.slug(el.value);
      el.value = v;
      setPath(el.dataset.path, v);
      saveDraft();
    }
    if (el.dataset.path && /\.count$/.test(el.dataset.path)) {
      const v = Math.max(1, Math.min(5, readVal(el) || 1)); el.value = v; setPath(el.dataset.path, v);
    }
    renderNav();
  });

  $('#import-file').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) importPacks(files);
  });
  $('#open-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const pack = Core.parsePackText(reader.result);
        const go = () => loadPack(pack, `Открыт «${pack.name}» (${/\.xml$/i.test(f.name) ? 'XML' : 'JSON'})`);
        confirmBox(`Открыть «${pack.name}» из файла ${f.name}? Текущий черновик будет заменён.`, 'Открыть', go);
      } catch (err) { toast(err.message, 'err'); }
    };
    reader.readAsText(f, 'utf-8');
  });
  window.addEventListener('beforeunload', () => { kv.set(DKEY, { pack: E.pack, section: E.section, ts: Date.now() }); });

  render();
  refreshServerPacks().then(() => { if (E.section === 'check') render(); });
  if (draft) $('#save-state').textContent = 'черновик восстановлен';
})();
