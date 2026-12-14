'use strict';
/*
 * Хранилище паков на диске.
 *   packs/builtin/*.json|*.xml — встроенные паки (только чтение)
 *   packs/user/*.json|*.xml    — паки, опубликованные из конструктора
 * Для опубликованных паков хранится хеш «ключа автора» (packs/user/.owners.json),
 * чтобы чужой пак с тем же id нельзя было перезаписать или удалить.
 * Папку пользовательских паков можно вынести на постоянный диск (userDir / USER_PACKS_DIR).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Core = require('../public/js/pack-core.js');

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

class PackStore {
  constructor(dir, { userDir } = {}) {
    this.builtinDir = path.join(dir, 'builtin');
    this.userDir = userDir ? path.resolve(userDir) : path.join(dir, 'user');
    fs.mkdirSync(this.builtinDir, { recursive: true });
    fs.mkdirSync(this.userDir, { recursive: true });
    this.ownersFile = path.join(this.userDir, '.owners.json');
    try { this.owners = JSON.parse(fs.readFileSync(this.ownersFile, 'utf8')); } catch { this.owners = {}; }
    this.entries = new Map();
    this.reload();
  }

  reload() {
    this.entries.clear();
    this.loadDir(this.builtinDir, true);
    this.loadDir(this.userDir, false);
  }

  loadDir(dir, builtin) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.startsWith('.') || !/\.(json|xml)$/i.test(f)) continue;
      const file = path.join(dir, f);
      try {
        const pack = Core.parsePackText(fs.readFileSync(file, 'utf8'));
        const v = Core.validatePack(pack);
        if (v.errors.length) { console.warn(`[паки] ${f} пропущен: ${v.errors.join('; ')}`); continue; }
        const prev = this.entries.get(pack.id);
        if (prev) { console.warn(`[паки] ${f} пропущен: id «${pack.id}» уже занят (${path.basename(prev.file)})`); continue; }
        this.entries.set(pack.id, { pack, builtin, file });
      } catch (e) {
        console.warn(`[паки] ${f} не загружен: ${e.message}`);
      }
    }
  }

  defaultPackIds() {
    const builtin = [...this.entries.values()].filter((e) => e.builtin).map((e) => e.pack.id);
    if (builtin.includes('base-ru')) return ['base-ru'];
    return builtin.length ? [builtin[0]] : [...this.entries.keys()].slice(0, 1);
  }
  get(id) { const e = this.entries.get(id); return e ? e.pack : null; }
  entry(id) { return this.entries.get(id) || null; }
  list() { return [...this.entries.values()].map((e) => Core.summarize(e.pack, { builtin: e.builtin })); }

  save(raw, key) {
    const pack = Core.normalizePack(raw);
    const v = Core.validatePack(pack);
    if (v.errors.length) throw new Error(v.errors.join('; '));
    const prev = this.entries.get(pack.id);
    if (prev && prev.builtin) throw new Error(`id «${pack.id}» занят встроенным паком — задайте другой id`);
    const owner = this.owners[pack.id];
    if (prev && owner && owner !== hash(key || '')) throw new Error(`Пак с id «${pack.id}» уже опубликован другим автором. Задайте другой id.`);
    const authorKey = typeof key === 'string' && key.length >= 16 ? key.slice(0, 128) : crypto.randomBytes(16).toString('hex');
    const file = path.join(this.userDir, pack.id + '.json');
    fs.writeFileSync(file, Core.toJSON(pack), 'utf8');
    if (prev && prev.file !== file) { try { fs.unlinkSync(prev.file); } catch { /* ignore */ } }
    this.owners[pack.id] = hash(authorKey);
    this.saveOwners();
    this.entries.set(pack.id, { pack, builtin: false, file });
    return { id: pack.id, key: authorKey, warnings: v.warnings };
  }

  remove(id, key) {
    const e = this.entries.get(id);
    if (!e) throw new Error('Пак не найден');
    if (e.builtin) throw new Error('Встроенный пак нельзя удалить');
    const owner = this.owners[id];
    if (owner && owner !== hash(key || '')) throw new Error('Удалить пак может только его автор (нужен ключ автора из браузера, где пак публиковали)');
    fs.unlinkSync(e.file);
    delete this.owners[id];
    this.saveOwners();
    this.entries.delete(id);
  }

  saveOwners() { fs.writeFileSync(this.ownersFile, JSON.stringify(this.owners, null, 2), 'utf8'); }
}

module.exports = { PackStore };
