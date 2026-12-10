'use strict';
// Validates and normalises a show's content.json.
// Returns { content, errors, warnings }. `content` is only usable when errors is empty.

const DEFAULT_SETTINGS = {
  wrong_answer_penalty: true,          // wrong answer subtracts the tile value
  reveal_answer_on_correct: false,     // false = correct answer goes straight back to the board
  auto_open_buzzers_on_question: true, // open buzzers as soon as the host opens a tile
  auto_open_buzzers_after_media: true, // open buzzers automatically when question audio/video ends
  round2_max_guesses: 3,
  round2_hint_scaling: false,          // true = winning payout shrinks the more hints were used
  round2_hint_multipliers: [1, 0.8, 0.6, 0.4, 0.2],
  round2_wager_floor: 500,             // everyone may wager at least up to this much (host can change it live)
  double_multiplier: 2                 // double points tile: right wins value x this, wrong loses it
};

const DOUBLE_CATEGORY = 5;             // the double points tile lives in this category (the last one on smaller boards)

// question_first: question shows, host clicks to show the picture (the default)
// image_first:    picture shows, host clicks to show the question (buzzers open then)
// together:       both show as soon as the tile opens
const IMAGE_TIMINGS = ['question_first', 'image_first', 'together'];

const LIMITS ={ contestants: 6, categories: 8, tiles: 10, hints: 10, rules: 30 };

function isStr(x) { return typeof x === 'string' && x.trim() !== ''; }
function optStr(x) { return isStr(x) ? x.trim() : null; }

function normalizeContent(raw) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { content: null, errors: ['content.json must be a JSON object { ... }'], warnings };
  }

  const show = {
    name: isStr(raw.show && raw.show.name) ? raw.show.name.trim() : 'The Makster Game Show',
    tagline: raw.show && typeof raw.show.tagline === 'string' ? raw.show.tagline : ''
  };

  // Contestants
  const contestants = [];
  if (!Array.isArray(raw.contestants) || raw.contestants.length === 0) {
    errors.push('"contestants" must be a list with at least one contestant.');
  } else {
    if (raw.contestants.length > LIMITS.contestants) errors.push(`At most ${LIMITS.contestants} contestants are supported.`);
    raw.contestants.slice(0, LIMITS.contestants).forEach((c, i) => {
      if (!c || !isStr(c.name)) errors.push(`contestants[${i}] needs a "name".`);
      contestants.push({ name: c && isStr(c.name) ? c.name.trim() : `Player ${i + 1}`, photo: optStr(c && c.photo) });
    });
  }

  // Rules: strings ("Heading\nBody") or { title, text }
  const rules = [];
  if (raw.rules !== undefined && !Array.isArray(raw.rules)) errors.push('"rules" must be a list of slide texts.');
  (Array.isArray(raw.rules) ? raw.rules : []).slice(0, LIMITS.rules).forEach((r, i) => {
    if (isStr(r)) {
      const lines = r.split('\n');
      if (lines.length > 1) rules.push({ title: lines[0].trim(), text: lines.slice(1).join('\n').trim() });
      else rules.push({ title: '', text: r.trim() });
    } else if (r && typeof r === 'object' && (isStr(r.text) || isStr(r.title))) {
      rules.push({ title: optStr(r.title) || '', text: optStr(r.text) || '' });
    } else {
      errors.push(`rules[${i}] must be a text string.`);
    }
  });

  // Categories / tiles
  const categories = [];
  if (!Array.isArray(raw.categories) || raw.categories.length === 0) {
    errors.push('"categories" must be a list with at least one category.');
  } else {
    if (raw.categories.length > LIMITS.categories) errors.push(`At most ${LIMITS.categories} categories are supported.`);
    raw.categories.slice(0, LIMITS.categories).forEach((cat, ci) => {
      const where = `categories[${ci}]`;
      if (!cat || !isStr(cat.name)) errors.push(`${where} needs a "name".`);
      const tiles = [];
      if (!cat || !Array.isArray(cat.tiles) || cat.tiles.length === 0) {
        errors.push(`${where} needs a "tiles" list.`);
      } else {
        if (cat.tiles.length > LIMITS.tiles) errors.push(`${where} has more than ${LIMITS.tiles} tiles.`);
        cat.tiles.slice(0, LIMITS.tiles).forEach((t, ti) => {
          const tw = `${where}.tiles[${ti}]`;
          if (!t || typeof t !== 'object') { errors.push(`${tw} must be an object.`); return; }
          const value = Number(t.value);
          if (!Number.isFinite(value)) errors.push(`${tw} needs a numeric "value".`);
          if (!isStr(t.question)) errors.push(`${tw} needs a "question".`);
          if (!isStr(t.answer)) errors.push(`${tw} needs an "answer".`);
          if (t.double !== undefined && typeof t.double !== 'boolean') errors.push(`${tw}.double must be true or false.`);
          // Multi-part answers: each part a player names scores part_points, up to the tile value in all.
          let parts = null;
          if (t.parts !== undefined) {
            if (!Array.isArray(t.parts) || t.parts.length < 2 || !t.parts.every(isStr)) errors.push(`${tw}.parts must be a list of at least 2 answers.`);
            else parts = t.parts.map((x) => x.trim());
          }
          let partPoints = null;
          if (t.part_points !== undefined) {
            const n = Number(t.part_points);
            if (!Number.isFinite(n) || n <= 0) errors.push(`${tw}.part_points must be a number above 0.`);
            else if (!parts) warnings.push(`${tw}.part_points is ignored: the tile has no "parts" list.`);
            else partPoints = n;
          }
          // When the picture appears on the TV, relative to the question text.
          let timing = 'question_first';
          if (t.image_timing !== undefined) {
            if (!IMAGE_TIMINGS.includes(t.image_timing)) errors.push(`${tw}.image_timing must be one of: ${IMAGE_TIMINGS.join(', ')}.`);
            else if (!isStr(t.image)) warnings.push(`${tw}.image_timing is ignored: the tile has no "image".`);
            else timing = t.image_timing;
          }
          tiles.push({
            image_timing: timing,
            parts,
            part_points: parts ? (partPoints || Math.round((Number.isFinite(value) ? value : 0) / parts.length)) : null,
            double: t.double === true,
            value: Number.isFinite(value) ? value : 0,
            question: isStr(t.question) ? t.question : '',
            answer: isStr(t.answer) ? t.answer : '',
            host_note: optStr(t.host_note),
            image: optStr(t.image),
            audio: optStr(t.audio),
            video: optStr(t.video),
            answer_image: optStr(t.answer_image)
          });
        });
        const vals = tiles.map((t) => t.value);
        if (vals.some((v, i) => i > 0 && v < vals[i - 1])) warnings.push(`${where} tile values are not in ascending order.`);
      }
      categories.push({ name: cat && isStr(cat.name) ? cat.name.trim() : `Category ${ci + 1}`, tiles });
    });
  }

  if (categories.length) checkDouble(categories, warnings);

  // Round 2
  const round2 = [];
  if (raw.round2 !== undefined && !Array.isArray(raw.round2)) errors.push('"round2" must be a list.');
  (Array.isArray(raw.round2) ? raw.round2 : []).forEach((e, i) => {
    const where = `round2[${i}]`;
    if (!e || typeof e !== 'object') { errors.push(`${where} must be an object.`); return; }
    const seat = resolveSeat(e.for_contestant, contestants);
    if (seat === null) errors.push(`${where}.for_contestant "${e.for_contestant}" does not match a contestant name (or seat number 1-${contestants.length}).`);
    if (!isStr(e.answer)) errors.push(`${where} needs an "answer".`);
    const hints = Array.isArray(e.hints) ? e.hints.filter(isStr) : [];
    if (hints.length === 0) errors.push(`${where} needs at least one hint in "hints".`);
    if (hints.length > 5) warnings.push(`${where} has ${hints.length} hints (the format suggests up to 5).`);
    if (!optStr(e.image) && !optStr(e.answer_image)) warnings.push(`${where} has no "image" of the mystery person to show on the TV.`);
    round2.push({
      seat: seat === null ? 0 : seat,
      for_contestant: e.for_contestant,
      answer: isStr(e.answer) ? e.answer : '',
      image: optStr(e.image) || optStr(e.answer_image),
      answer_image: optStr(e.answer_image),
      host_note: optStr(e.host_note),
      hints: hints.slice(0, LIMITS.hints)
    });
  });
  // Final question: Round 2 becomes one closest-guess question played for the wagers (instead of Guess Who Am I).
  let final = null;
  if (raw.final !== undefined && raw.final !== null) {
    const f = raw.final;
    const num = f && typeof f === 'object' ? toNumber(f.answer) : null;
    if (!f || typeof f !== 'object' || !isStr(f.question) || num === null) errors.push('"final" needs a "question" and a numeric "answer" (closest guess wins).');
    else final = { question: f.question.trim(), answer: num, unit: optStr(f.unit) || '', host_note: optStr(f.host_note) };
  }
  if (final) {
    if (round2.length) warnings.push('"round2" is ignored: this show plays the "final" question in Round 2 instead.');
    round2.length = 0;
  } else if (round2.length === 0) warnings.push('No Round 2 entries: the show will skip Round 2.');

  // Tiebreakers
  const tiebreakers = [];
  (Array.isArray(raw.tiebreakers) ? raw.tiebreakers : []).forEach((t, i) => {
    const num = t ? toNumber(t.answer) : null;
    if (!t || !isStr(t.question) || num === null) { errors.push(`tiebreakers[${i}] needs a "question" and a numeric "answer" (closest guess wins).`); return; }
    tiebreakers.push({ question: t.question, answer: num, unit: optStr(t.unit) || '', host_note: optStr(t.host_note) });
  });
  if (tiebreakers.length === 0) warnings.push('No tiebreaker questions: if the game ends tied you will have to pick the winner manually.');


  // Settings
  const settings = { ...DEFAULT_SETTINGS };
  const rs = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (rs[k] === undefined) continue;
    if (typeof def === 'boolean') {
      if (typeof rs[k] === 'boolean') settings[k] = rs[k]; else errors.push(`settings.${k} must be true or false.`);
    } else if (typeof def === 'number') {
      const n = Number(rs[k]);
      if (Number.isFinite(n) && n >= 0) settings[k] = n; else errors.push(`settings.${k} must be a number.`);
    } else if (Array.isArray(def)) {
      if (Array.isArray(rs[k]) && rs[k].every((x) => Number.isFinite(Number(x)))) settings[k] = rs[k].map(Number);
      else errors.push(`settings.${k} must be a list of numbers.`);
    }
  }
  if (settings.round2_max_guesses < 1) settings.round2_max_guesses = 1;
  if (settings.double_multiplier === 0) errors.push('settings.double_multiplier must be more than 0.');

  return {
    content: { show, contestants, rules, categories, round2, final, tiebreakers, settings },
    errors,
    warnings
  };
}

// Exactly one tile may be flagged. Leaves "double" set on at most one tile, so the game never has two.
function checkDouble(categories, warnings) {
  const ci = Math.min(DOUBLE_CATEGORY, categories.length) - 1;
  const where = `category ${ci + 1} ("${categories[ci].name}")`;
  const flagged = categories.flatMap((c) => c.tiles.filter((t) => t.double));
  const used = categories[ci].tiles.find((t) => t.double) || null;
  flagged.forEach((t) => { t.double = t === used; });
  if (!flagged.length) {
    warnings.push(`Double points: no tile is flagged. Add "double": true to one tile in ${where}.`);
  } else if (flagged.length > 1) {
    warnings.push(`Double points: ${flagged.length} tiles are flagged but only one is allowed. ${used ? `Only the first one in ${where} (value ${used.value}) counts.` : `None of them is in ${where}, so there is no double points tile.`}`);
  } else if (!used) {
    warnings.push(`Double points: the flagged tile must be in ${where}, so there is no double points tile.`);
  }
}

// 72, "72.5" or "1,200" -> number; anything else -> null.
function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function resolveSeat(v, contestants) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= contestants.length) return v - 1;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    const idx = contestants.findIndex((c) => c.name.toLowerCase() === s);
    if (idx >= 0) return idx;
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (n >= 1 && n <= contestants.length) return n - 1;
    }
  }
  return null;
}

// Every media path referenced by a content object (relative paths only).
function mediaPaths(content) {
  const out = [];
  const add = (p) => { if (p) out.push(p); };
  content.contestants.forEach((c) => add(c.photo));
  content.categories.forEach((cat) => cat.tiles.forEach((t) => { add(t.image); add(t.audio); add(t.video); add(t.answer_image); }));
  content.round2.forEach((e) => { add(e.image); add(e.answer_image); });

  return out;
}

module.exports = { normalizeContent, mediaPaths, toNumber, DEFAULT_SETTINGS };
