'use strict';
// File storage for shows (shows/<id>/content.json + media/) and runs (runs/<runId>.json).
const fs = require('fs');
const path = require('path');
const { normalizeContent, mediaPaths } = require('./content');

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function slugify(s) {
  return String(s || 'show').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'show';
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows can briefly lock files (antivirus, indexer). Fall back to a direct write.
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    fs.writeFileSync(file, text);
  }
}

function createStore(dataDir) {
  const showsDir = path.join(dataDir, 'shows');
  const runsDir = path.join(dataDir, 'runs');
  fs.mkdirSync(showsDir, { recursive: true });
  fs.mkdirSync(runsDir, { recursive: true });
  const currentFile = path.join(runsDir, 'current.json');

  function checkId(id) { if (!ID_RE.test(String(id))) throw new Error('Invalid id'); return id; }
  function showDir(id) { return path.join(showsDir, checkId(id)); }
  function contentFile(id) { return path.join(showDir(id), 'content.json'); }

  function parseShowText(id, text) {
    let raw;
    try { raw = JSON.parse(text); } catch (e) {
      return { content: null, errors: [`JSON syntax error: ${e.message}`], warnings: [] };
    }
    const res = normalizeContent(raw);
    if (res.content) {
      const mdir = path.join(showDir(id), 'media');
      for (const p of mediaPaths(res.content)) {
        if (/^(https?:)?\/\//.test(p)) { res.warnings.push(`"${p}" is an internet URL: it will not load without internet.`); continue; }
        const abs = p.startsWith('/') ? path.join(dataDir, p) : path.join(mdir, p);
        if (!fs.existsSync(abs)) res.warnings.push(`Missing media file: ${p.startsWith('/') ? p : `shows/${id}/media/${p}`}`);
      }
    }
    return res;
  }

  return {
    showsDir,
    runsDir,
    showMediaDir(id) { return path.join(showDir(id), 'media'); },

    listShows() {
      const out = [];
      for (const d of fs.readdirSync(showsDir, { withFileTypes: true })) {
        if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
        const f = path.join(showsDir, d.name, 'content.json');
        if (!fs.existsSync(f)) continue;
        const res = parseShowText(d.name, fs.readFileSync(f, 'utf8'));
        const c = res.content;
        out.push({
          id: d.name,
          folder: path.join(showsDir, d.name),
          name: c ? c.show.name : d.name,
          tagline: c ? c.show.tagline : '',
          contestants: c ? c.contestants.map((x) => x.name) : [],
          categories: c ? c.categories.map((x) => x.name) : [],
          tiles: c ? c.categories.reduce((n, x) => n + x.tiles.length, 0) : 0,
          round2: c ? c.round2.length : 0,
          errors: res.errors,
          warnings: res.warnings,
          updatedAt: fs.statSync(f).mtimeMs
        });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    showExists(id) { return ID_RE.test(String(id)) && fs.existsSync(contentFile(id)); },

    readShowText(id) { return fs.readFileSync(contentFile(id), 'utf8'); },

    readShow(id) {
      const res = parseShowText(id, this.readShowText(id));
      if (res.errors.length) {
        const e = new Error(`Show "${id}" has errors in content.json:\n- ${res.errors.join('\n- ')}`);
        e.details = res;
        throw e;
      }
      return res;
    },

    validateShowText(id, text) { return parseShowText(id, text); },

    writeShowText(id, text) {
      const res = parseShowText(id, text);
      if (res.errors.length) return res;
      writeAtomic(contentFile(id), text);
      return res;
    },

    duplicateShow(id, newName) {
      const src = showDir(id);
      let base = slugify(newName);
      let newId = base;
      for (let n = 2; fs.existsSync(path.join(showsDir, newId)); n++) newId = `${base}-${n}`;
      const dst = path.join(showsDir, newId);
      fs.cpSync(src, dst, { recursive: true });
      const raw = JSON.parse(fs.readFileSync(path.join(dst, 'content.json'), 'utf8'));
      raw.show = raw.show || {};
      raw.show.name = newName || raw.show.name;
      writeAtomic(path.join(dst, 'content.json'), JSON.stringify(raw, null, 2) + '\n');
      return newId;
    },

    // ---- runs ----
    runFile(id) { return path.join(runsDir, `${checkId(id)}.json`); },

    saveRun(run) { writeAtomic(this.runFile(run.id), JSON.stringify(run)); },

    loadRun(id) { return JSON.parse(fs.readFileSync(this.runFile(id), 'utf8')); },

    runExists(id) { return ID_RE.test(String(id)) && fs.existsSync(this.runFile(id)); },

    deleteRun(id) { fs.unlinkSync(this.runFile(id)); },

    listRuns() {
      const out = [];
      for (const f of fs.readdirSync(runsDir)) {
        if (!f.endsWith('.json') || f === 'current.json') continue;
        try {
          const r = JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8'));
          out.push({
            id: r.id,
            name: r.name,
            showId: r.showId,
            showName: r.content && r.content.show ? r.content.show.name : r.showId,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            status: r.status,
            screen: r.state && r.state.screen ? r.state.screen.name : '',
            contestants: (r.content ? r.content.contestants : []).map((c, i) => ({ name: c.name, score: r.state.scores[i] || 0 })),
            tilesPlayed: r.state ? Object.keys(r.state.played || {}).length : 0,
            tilesTotal: r.content ? r.content.categories.reduce((n, x) => n + x.tiles.length, 0) : 0
          });
        } catch (e) { /* skip unreadable run */ }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    getCurrentRunId() {
      try { return JSON.parse(fs.readFileSync(currentFile, 'utf8')).runId || null; } catch (e) { return null; }
    },
    setCurrentRunId(id) { writeAtomic(currentFile, JSON.stringify({ runId: id })); }
  };
}

module.exports = { createStore, slugify, ID_RE };
