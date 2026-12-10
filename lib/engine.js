'use strict';
// The game state machine. One "run" = one playthrough of a show, with its own frozen copy of the
// content, the live state, an undo stack and an event log. Every change is saved to disk.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { toNumber, DEFAULT_SETTINGS } = require('./content');

const clone = (o) => JSON.parse(JSON.stringify(o));
const UNDO_LIMIT = 60;
const LOG_LIMIT = 3000;
// Actions that do not create an undo point (pure playback / view toggles).
const NO_UNDO = new Set(['playAudio', 'playVideo', 'stopMedia', 'toggleMute', 'toggleJoinQR', 'buzzTest', 'buzzTestReset', 'undo', 'renameRun']);
// r2final: the final question screen (shows with a "final" question play it instead of r2turn screens)
const R2_WAGER_SCREENS = ['r2intro', 'r2turn', 'r2final'];
const R2_SCREENS = [...R2_WAGER_SCREENS, 'r2reveal'];
// A finished turn's delta is only added to the score when the host reveals that wager.
const newTurn = (seat) => ({ seat, wager: null, wagerBy: null, pictureShown: false, hintsShown: 0, guesses: [], result: null, delta: 0, reason: null, revealed: false });
const newTiebreak = (seats) => ({ idx: 0, seats, revealed: false, winnerSeat: null, answers: {}, byPhone: {}, closest: [] });
// Final question: shown = question on the TV (wagers locked), answers = guesses by seat.
const newFinal = () => ({ shown: false, revealed: false, answers: {}, byPhone: {}, closest: [] });
// Who plays Round 2: everyone in a final question show, else one turn per round2 entry.
const r2SeatList = (content) => (content.final ? content.contestants.map((_, i) => i) : content.round2.map((e) => e.seat));

function emptyBuzz(eligible = null) {
  return { open: false, by: null, lockedOut: [], eligible, order: [], openedAt: null, firstAt: null, manual: false };
}

function freshState(content) {
  return {
    screen: { name: 'title', step: 0 },
    scores: content.contestants.map(() => 0),
    played: {},          // "cat-row" -> { by: seat|null }
    question: null,      // active Round 1 question
    buzz: emptyBuzz(),
    buzzTest: false,
    r2: r2SeatList(content).map((seat) => newTurn(seat)),
    fq: content.final ? newFinal() : null,  // final question (when the show has one)
    r2spot: null,        // turn in the spotlight on the wager reveal screen
    tb: null,            // tiebreaker: closest numeric guess wins
    winner: null,
    mute: false,
    showJoinQR: false,
    overrides: {}        // runtime setting overrides from the host panel
  };
}

// ver(p): optional version tag (from the file's change time) so a replaced file gets a new URL
// and no browser can keep showing the old one.
function mediaUrl(showId, p, ver) {
  if (!p) return null;
  if (/^(https?:)?\/\//.test(p) || p.startsWith('/')) return p;
  const v = ver ? ver(p) : '';
  return `/showmedia/${encodeURIComponent(showId)}/${p.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${v}` : ''}`;
}

// File change times, re-checked at most every 2 seconds per file.
const verCache = new Map();
function fileVersion(dir, p) {
  const file = path.join(dir, p);
  const hit = verCache.get(file);
  const now = Date.now();
  if (hit && now - hit.at < 2000) return hit.v;
  let v = '';
  try { v = Math.round(fs.statSync(file).mtimeMs).toString(36); } catch (e) { /* missing file: no tag */ }
  verCache.set(file, { v, at: now });
  return v;
}

function topSeats(scores) {
  const max = Math.max(...scores);
  return scores.map((s, i) => (s === max ? i : -1)).filter((i) => i >= 0);
}

function buildSteps(content, state) {
  const s = [{ name: 'title', step: 0, label: 'Title screen' }];
  content.contestants.forEach((c, i) => s.push({ name: 'contestants', step: i, label: `Meet the contestants: ${c.name}` }));
  s.push({ name: 'join', step: 0, label: 'Join the buzzers (QR code)' });
  s.push({ name: 'categories', step: 0, label: 'Categories (all hidden)' });
  content.categories.forEach((c, i) => s.push({ name: 'categories', step: i + 1, label: `Category reveal: ${c.name}` }));
  s.push({ name: 'board', step: 0, label: 'Round 1 board' });
  s.push({ name: 'r1standings', step: 0, label: 'Round 1 standings' });
  if (content.final) {
    s.push({ name: 'r2intro', step: 0, label: 'Round 2 intro (wagers)' });
    s.push({ name: 'r2final', step: 0, label: 'Final question' });
    s.push({ name: 'r2reveal', step: 0, label: 'Wager reveal' });
  } else if (content.round2.length) {
    s.push({ name: 'r2intro', step: 0, label: 'Round 2 intro' });
    content.round2.forEach((e, i) => {
      const who = content.contestants[e.seat] ? content.contestants[e.seat].name : `#${e.seat + 1}`;
      s.push({ name: 'r2turn', step: i, label: `Round 2 turn: ${who}` });
    });
    s.push({ name: 'r2reveal', step: 0, label: 'Wager reveal' });
  }
  s.push({ name: 'final', step: 0, label: 'Final standings' });
  if (state.tb || topSeats(state.scores).length > 1) s.push({ name: 'tiebreak', step: 0, label: 'Tiebreaker (closest guess)' });
  s.push({ name: 'winner', step: 0, label: 'Winner crowning' });

  return s;
}

// Put a round2 list in the given seat order (entries for other seats keep their order at the end).
function alignRound2(round2, seats) {
  const pool = round2.slice();
  const out = [];
  seats.forEach((seat) => {
    const k = pool.findIndex((e) => e.seat === seat);
    if (k >= 0) out.push(pool.splice(k, 1)[0]);
  });
  return out.concat(pool);
}

function stepIndex(list, screen) {
  let i = list.findIndex((x) => x.name === screen.name && x.step === (screen.step || 0));
  if (i < 0) i = list.findIndex((x) => x.name === screen.name);
  return i;
}

function fail(msg) { const e = new Error(msg); e.userError = true; throw e; }

class Engine extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.run = null;
  }

  get c() { return this.run.content; }
  get s() { return this.run.state; }
  settings() { return { ...DEFAULT_SETTINGS, ...this.c.settings, ...(this.s.overrides || {}) }; }

  // Points at stake on the open question (more than the tile value on the double points tile).
  points(q) { return Math.round(this.tile(q.cat, q.row).value * (q.double ? q.multiplier : 1)); }

  // While the double points splash is up, nothing about the question can happen yet.
  requireShown() {
    if (this.s.question && this.s.question.splash) fail('The Double Points splash is up: show the question first (or cancel it).');
  }

  // Multi-part tiles: which parts are found, what one part is worth and how many points are left.
  partState(q) {
    const t = this.tile(q.cat, q.row);
    if (!t.parts) return null;
    const claimed = q.claimed || {};
    const won = q.attempts.reduce((n, a) => n + (a.correct ? a.delta : 0), 0);
    return {
      parts: t.parts,
      per: Math.round(t.part_points * (q.double ? q.multiplier : 1)),
      claimed,
      left: Math.max(0, this.points(q) - won),
      open: t.parts.map((_, i) => i).filter((i) => claimed[i] === undefined)
    };
  }

  // Who the tile counts for on the board: whoever won the most points on it (null if nobody did).
  bestScorer(q) {
    const won = {};
    q.attempts.forEach((a) => { if (a.correct) won[a.seat] = (won[a.seat] || 0) + a.delta; });
    const seats = Object.keys(won).map(Number).sort((a, b) => won[b] - won[a]);
    return seats.length ? seats[0] : null;
  }

  // The question is fully answered: score it and go back to the board (or show the answer first).
  closeAnswered(q) {
    const s = this.s;
    const by = this.bestScorer(q);
    const shared = new Set(q.attempts.filter((a) => a.correct).map((a) => a.seat)).size > 1;
    q.result = { seat: by, correct: true, ...(shared ? { shared: true } : {}) };
    s.played[q.key] = { by };
    s.buzz = { ...emptyBuzz(), by };
    // A tile with an answer picture always shows its answer screen, so the picture gets seen.
    if (this.settings().reveal_answer_on_correct || this.tile(q.cat, q.row).answer_image) {
      q.revealed = true;
    } else {
      s.lastPlayed = q.key;
      s.question = null;
      s.buzz = emptyBuzz();
      this.event({ type: 'media', cmd: 'stop' });
    }
  }

  // Double points: the first buzz is the only one.
  doubleTaken() {
    const q = this.s.question;
    return !!(q && q.double && (this.s.buzz.by !== null || q.attempts.length));
  }

  // ---------- run lifecycle ----------
  // Server start. By default every start opens a fresh run of the last show, on the title screen,
  // with its latest content; the previous run stays saved in the runs library (Shows & runs → Resume).
  // With resume: true (config.json "resumeOnRestart"), a mid-game run carries on where it was.
  loadCurrent(defaultShowId, { resume = false } = {}) {
    const id = this.store.getCurrentRunId();
    if (id && this.store.runExists(id)) {
      this.run = this.store.loadRun(id);
      this.reconcile();
      const prev = this.run;
      const over = prev.state.screen.name === 'winner';
      if ((!resume || over) && this.store.showExists(prev.showId)) {
        // a run nobody touched is not worth keeping: replace it instead of piling up empty runs
        const untouched = !prev.undo.length && prev.state.screen.name === 'title' && !Object.keys(prev.state.played).length;
        try {
          const run = this.startRun(prev.showId);
          if (untouched) this.store.deleteRun(prev.id);
          return run;
        } catch (e) {
          console.error(`Could not start a new run: ${e.message}`);
          this.run = prev;
        }
      }
      return this.run;
    }
    const shows = this.store.listShows().filter((s) => !s.errors.length);
    const pick = shows.find((s) => s.id === defaultShowId) || shows[0];
    if (!pick) throw new Error('No valid show found in the shows/ folder.');
    return this.startRun(pick.id);
  }

  startRun(showId, opts = {}) {
    const content = opts.content ? clone(opts.content) : this.store.readShow(showId).content;
    const now = Date.now();
    const d = new Date(now);
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    this.run = {
      id: `run-${stamp}-${crypto.randomBytes(2).toString('hex')}`,
      name: opts.name || `${content.show.name} · ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`,
      showId,
      createdAt: now,
      updatedAt: now,
      status: 'active',
      replayOf: opts.replayOf || null,
      content,
      state: freshState(content),
      undo: [],
      log: []
    };
    this.log('run-start', { showId, replayOf: this.run.replayOf });
    this.store.setCurrentRunId(this.run.id);
    this.commit();
    return this.run;
  }

  resumeRun(id) {
    this.run = this.store.loadRun(id);
    this.reconcile();
    this.store.setCurrentRunId(id);
    this.commit();
  }

  // Replace the content snapshot of the current run (after the host edits content.json).
  applyContent(content) {
    const old = this.run.content;
    const structural = old.contestants.length !== content.contestants.length ||
      old.categories.length !== content.categories.length ||
      old.categories.some((c, i) => !content.categories[i] || content.categories[i].tiles.length !== c.tiles.length) ||
      old.round2.length !== content.round2.length || old.rules.length !== content.rules.length;
    this.run.content = clone(content);
    // keep this run's Round 2 play order (see orderRound2)
    this.run.content.round2 = alignRound2(this.run.content.round2, this.s.r2.map((t) => t.seat));
    if (structural) this.run.undo = [];
    this.reconcile();
    this.log('content-reloaded', { structural });
    this.commit();
    return structural;
  }

  // Make the state consistent with the content (after edits or loading an old run).
  reconcile() {
    const c = this.c;
    const s = this.s;
    const n = c.contestants.length;
    s.overrides = s.overrides || {};
    s.scores = Array.from({ length: n }, (_, i) => Number(s.scores && s.scores[i]) || 0);
    for (const k of Object.keys(s.played || {})) {
      const [ci, ri] = k.split('-').map(Number);
      if (!c.categories[ci] || !c.categories[ci].tiles[ri]) delete s.played[k];
    }
    if (c.final) {
      // one turn per contestant, matched by seat
      s.r2 = c.contestants.map((_, seat) => ({ ...newTurn(seat), ...((s.r2 || []).find((t) => t.seat === seat) || {}), seat }));
      s.fq = { ...newFinal(), ...(s.fq || {}) };
    } else {
      s.r2 = c.round2.map((e, i) => {
        const old = (s.r2 && s.r2[i]) || {};
        const t = { ...newTurn(e.seat), ...old };
        // runs saved before the wager reveal already had the result added to the score
        if (old.result && old.revealed === undefined) t.revealed = true;
        return { ...t, seat: e.seat, hintsShown: Math.min(t.hintsShown, e.hints.length) };
      });
      s.fq = null;
    }
    if (s.question && (!c.categories[s.question.cat] || !c.categories[s.question.cat].tiles[s.question.row])) s.question = null;
    if (s.tb) {
      s.tb = { ...newTiebreak([]), ...s.tb };
      if (!c.tiebreakers[s.tb.idx]) s.tb.idx = Math.max(0, c.tiebreakers.length - 1);
    }
    if (s.r2spot === undefined || !s.r2[s.r2spot]) s.r2spot = null;
    // runs saved with screens that no longer exist
    if (s.screen.name === 'prize' || s.screen.name === 'winner') s.screen = { name: 'winner', step: 0 };
    if (s.screen.name === 'r2standings') s.screen = { name: 'r2turn', step: Math.min(s.screen.step, Math.max(0, c.round2.length - 1)) };
    // runs saved before the rules moved to the host panel
    if (s.screen.name === 'rules') s.screen = { name: 'categories', step: c.categories.length };
    const fix = (seat) => (seat !== null && seat >= n ? null : seat);
    s.winner = fix(s.winner);
    s.buzz.by = fix(s.buzz.by);
    const list = buildSteps(c, s);
    if (stepIndex(list, s.screen) < 0 && !s.question) s.screen = { name: 'title', step: 0 };
  }

  commit() {
    this.run.updatedAt = Date.now();
    this.store.saveRun(this.run);
    this.emit('change');
  }

  log(type, data = {}) {
    this.run.log.push({ t: Date.now(), type, ...data });
    if (this.run.log.length > LOG_LIMIT) this.run.log.splice(0, this.run.log.length - LOG_LIMIT);
  }

  event(ev) { this.emit('event', ev); }
  sfx(name) { this.event({ type: 'sfx', name }); }

  // ---------- host actions ----------
  host(action, p = {}) {
    const fn = ACTIONS[action];
    if (!fn) fail(`Unknown action: ${action}`);
    const snapshot = clone(this.s);
    const wasRound2 = R2_SCREENS.includes(this.s.screen.name);
    const pendingEvents = [];
    const realEvent = this.event;
    this.event = (ev) => pendingEvents.push(ev); // only fire events if the action succeeds
    try {
      fn.call(this, p || {});
    } catch (e) {
      this.run.state = snapshot;
      throw e;
    } finally {
      this.event = realEvent;
    }
    // entering Round 2: the turns are played from the lowest score to the highest
    if (action !== 'undo' && !wasRound2 && R2_SCREENS.includes(this.s.screen.name)) this.orderRound2();
    // undo restores scores and winner together, so there is nothing to re-check
    if (action !== 'undo') this.recheckWinner(snapshot.scores);
    if (!NO_UNDO.has(action)) {
      this.run.undo.push({ label: action, state: snapshot });
      if (this.run.undo.length > UNDO_LIMIT) this.run.undo.shift();
    }
    this.commit();
    pendingEvents.forEach((ev) => this.event(ev));
  }

  // Round 2 order: lowest score plays first, so the leader goes last; ties go by seat order.
  // Runs once when the show moves into Round 2, and only while no turn has started.
  // The run's own round2 list and turns are reordered together, so steps and turn numbers follow.
  orderRound2() {
    const s = this.s;
    if (this.c.final) return; // everyone answers the final question at once
    if (s.r2.some((t) => t.result || t.hintsShown || t.pictureShown || t.guesses.length)) return;
    const score = (i) => Number(s.scores[s.r2[i].seat]) || 0;
    const idx = s.r2.map((_, i) => i).sort((a, b) => score(a) - score(b) || s.r2[a].seat - s.r2[b].seat || a - b);
    if (idx.every((x, k) => x === k)) return;
    s.r2 = idx.map((i) => s.r2[i]);
    this.run.content.round2 = idx.map((i) => this.c.round2[i]);
    s.r2spot = null;
    this.log('r2-order', { seats: s.r2.map((t) => t.seat) });
  }

  // Phone buzz. Node handles one message at a time, so the first buzz processed wins.
  buzz(seat) {
    const s = this.s;
    const b = s.buzz;
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.c.contestants.length) return { ok: false, reason: 'seat' };
    const now = Date.now();
    const eligible = !b.lockedOut.includes(seat) && (!b.eligible || b.eligible.includes(seat));
    if (b.by !== null) {
      if (b.by !== seat && eligible && b.firstAt && now - b.firstAt < 3000 && !b.order.some((o) => o.seat === seat)) {
        b.order.push({ seat, ms: now - b.firstAt });
        this.commit();
      }
      return { ok: false, reason: b.by === seat ? 'already' : 'late' };
    }
    if (!b.open) return { ok: false, reason: 'closed' };
    if (!eligible) return { ok: false, reason: 'locked' };
    b.by = seat;
    b.open = false;
    b.firstAt = now;
    b.manual = false;
    b.order = [{ seat, ms: 0 }];
    this.log('buzz', { seat, test: s.buzzTest, reactionMs: b.openedAt ? now - b.openedAt : null });
    this.commit();
    this.sfx('buzz');
    return { ok: true };
  }

  mediaEnded(kind) {
    const s = this.s;
    const q = s.question;
    if (!q || q.result || q.revealed) return;
    if (!this.settings().auto_open_buzzers_after_media) return;
    const b = s.buzz;
    if (b.open || b.by !== null) return;
    if (this.remainingSeats().length === 0) return;
    b.open = true;
    b.openedAt = Date.now();
    this.log('buzzers-auto-open', { after: kind });
    this.commit();
    this.sfx('open');
  }

  // ---------- phone submissions ----------
  // Round 2 wager sent from a contestant's own phone.
  playerWager(seat, turn, amount) {
    const t = this.s.r2[turn];
    if (!R2_WAGER_SCREENS.includes(this.s.screen.name)) fail('Wagers are not open right now.');
    if (!t || t.seat !== seat) fail('That is not your turn.');
    if (this.s.fq && this.s.fq.shown) fail('Wagers are locked: the question is on the TV.');
    if (t.result || t.hintsShown > 0) fail('Your wager is locked: your turn has started.');
    const amt = toNumber(amount);
    if (amt === null || amt < 0 || !Number.isInteger(amt)) fail('Enter a whole number, 0 or more.');
    const max = this.maxWager(seat);
    if (amt > max) fail(`The most you can wager is ${max}.`);
    t.wager = amt;
    t.wagerBy = 'phone';
    this.log('r2-wager', { seat, amount: amt, from: 'phone' });
    this.commit();
    this.sfx('select');
  }

  // Tiebreaker or final question guess sent from a contestant's own phone.
  playerGuess(seat, value) {
    if (this.s.screen.name === 'r2final' && this.s.fq) {
      const fq = this.s.fq;
      if (!fq.shown) fail('The question is not up yet.');
      if (fq.revealed) fail('Answers are closed.');
      if (!(seat >= 0 && seat < this.c.contestants.length)) fail('Unknown contestant.');
      const num = toNumber(value);
      if (num === null) fail('Enter a number.');
      fq.answers[seat] = num;
      fq.byPhone[seat] = true;
      this.log('final-guess', { seat, value: num });
      this.commit();
      this.sfx('select');
      return;
    }
    const tb = this.s.tb;
    if (this.s.screen.name !== 'tiebreak' || !tb) fail('There is no tiebreaker question right now.');
    if (!tb.seats.includes(seat)) fail('You are not part of this tiebreaker.');
    if (tb.revealed) fail('Answers are closed.');
    const num = toNumber(value);
    if (num === null) fail('Enter a number.');
    tb.answers[seat] = num;
    tb.byPhone[seat] = true;
    this.log('tiebreak-guess', { seat, value: num });
    this.commit();
    this.sfx('select');
  }

  remainingSeats() {
    const b = this.s.buzz;
    return this.c.contestants.map((_, i) => i).filter((i) => !b.lockedOut.includes(i) && (!b.eligible || b.eligible.includes(i)));
  }

  // ---------- helpers used by actions ----------
  steps() { return buildSteps(this.c, this.s); }

  // A winner or tiebreaker only holds while the same players lead. If a score change alters who
  // is on top, drop both so the crown follows the corrected scores.
  recheckWinner(oldScores) {
    const s = this.s;
    const top = topSeats(s.scores);
    if (top.join() === topSeats(oldScores).join()) return;
    const tb = s.tb;
    s.winner = null;
    s.tb = null;
    if (s.screen.name === 'winner' && top.length === 1) s.winner = top[0];
    if (s.screen.name !== 'tiebreak') return;
    if (top.length > 1) {
      // still tied, but between different players: move on if this question's answer is out
      const idx = tb ? Math.min(tb.idx + (tb.revealed ? 1 : 0), Math.max(0, this.c.tiebreakers.length - 1)) : 0;
      s.tb = { ...newTiebreak(top), idx };
    } else {
      // no tie left to break
      s.screen = { name: 'final', step: 0 };
      s.buzz = emptyBuzz();
    }
  }

  enter(step) {
    const s = this.s;
    if (['final', 'tiebreak', 'winner'].includes(step.name) && s.r2.some((t) => t.result && !t.revealed)) {
      fail('Reveal every wager first (Wager reveal screen).');
    }
    // The final question goes straight onto the TV, which locks the wagers: every wager must be in first.
    const showFinal = step.name === 'r2final' && s.fq && !s.fq.shown;
    if (showFinal) {
      const missing = s.r2.filter((t) => t.wager === null).map((t) => this.c.contestants[t.seat].name);
      if (missing.length) fail(`Waiting for wagers from ${missing.join(', ')}. Enter them on the host panel (0 is fine) before the final question.`);
    }
    const prev = s.screen;
    s.screen = { name: step.name, step: step.step || 0 };
    if (showFinal) {
      s.fq.shown = true;
      this.log('final-show');
    }
    s.buzz = emptyBuzz();
    s.buzzTest = false;
    if (step.name === 'tiebreak') {
      // (re)build the tiebreaker until someone has actually answered
      const untouched = s.tb && !s.tb.revealed && s.tb.winnerSeat === null && s.tb.idx === 0 && !Object.keys(s.tb.answers).length;
      if (!s.tb || untouched) s.tb = newTiebreak(topSeats(s.scores));
    }
    if (step.name === 'winner' && s.winner === null) {
      const top = topSeats(s.scores);
      if (top.length === 1) s.winner = top[0];
    }
    if (step.name === 'winner') this.run.status = 'finished';
    const sfxFor = { title: 'intro', contestants: 'reveal', join: 'reveal', categories: step.step ? 'reveal' : 'intro', board: prev.name === 'board' ? null : 'board', r1standings: 'reveal', r2intro: 'intro', r2final: 'drumroll', r2reveal: 'drumroll', final: 'drumroll', tiebreak: 'drumroll', winner: 'win' };
    if (sfxFor[step.name]) this.sfx(sfxFor[step.name]);
    this.log('screen', { name: step.name, step: step.step || 0 });
  }

  go(dir) {
    if (this.s.question) fail('Close the current question first (Back to board).');
    const list = this.steps();
    let i = stepIndex(list, this.s.screen);
    if (i < 0) i = 0;
    const j = i + dir;
    if (j < 0) fail('Already at the first screen.');
    if (j >= list.length) fail('This is the last screen.');
    this.enter(list[j]);
  }

  tile(cat, row) {
    const t = this.c.categories[cat] && this.c.categories[cat].tiles[row];
    if (!t) fail('No such tile.');
    return t;
  }

  r2Turn() {
    if (this.s.screen.name !== 'r2turn') fail('Go to a Round 2 turn screen first.');
    const i = this.s.screen.step;
    return { i, t: this.s.r2[i], e: this.c.round2[i] };
  }

  maxWager(seat) { return Math.max(this.s.scores[seat], this.settings().round2_wager_floor, 0); }

  r2Finish(t, e, win, reason) {
    const st = this.settings();
    const wager = t.wager || 0;
    let delta;
    if (win) {
      const mult = st.round2_hint_scaling ? (st.round2_hint_multipliers[Math.min(t.hintsShown, st.round2_hint_multipliers.length) - 1] ?? 1) : 1;
      delta = Math.round(wager * mult);
    } else {
      delta = -wager;
    }
    t.revealed = false;
    t.result = win ? 'win' : 'lose';
    t.delta = delta;
    t.reason = reason;
    t.pictureShown = true;
    this.log('r2-result', { seat: t.seat, result: t.result, delta, hints: t.hintsShown, guesses: t.guesses.length, answer: e.answer });
    this.sfx(win ? 'win' : 'lose');
  }

  // ---------- views ----------
  // Version tag for a media path of the current show (see mediaUrl).
  mediaVer() {
    if (!this.store.showMediaDir) return null;
    const dir = this.store.showMediaDir(this.run.showId);
    return (p) => fileVersion(dir, p);
  }

  hostView(extra = {}) {
    const r = this.run;
    const ver = this.mediaVer();
    const mediaVersions = {};
    if (ver) {
      const c = r.content;
      const add = (p) => { if (p && !/^(https?:)?\/\//.test(p) && !p.startsWith('/')) mediaVersions[p] = ver(p); };
      c.contestants.forEach((x) => add(x.photo));
      c.categories.forEach((cat) => cat.tiles.forEach((t) => { add(t.image); add(t.audio); add(t.video); add(t.answer_image); }));
      c.round2.forEach((e) => { add(e.image); add(e.answer_image); });
    }
    return {
      run: { id: r.id, name: r.name, showId: r.showId, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt },
      content: r.content,
      mediaBase: `/showmedia/${encodeURIComponent(r.showId)}/`,
      mediaVersions,
      state: r.state,
      steps: this.steps(),
      settings: this.settings(),
      undo: { count: r.undo.length, label: r.undo.length ? r.undo[r.undo.length - 1].label : null },
      remaining: this.remainingSeats(),
      maxWagers: r.state.scores.map((_, i) => this.maxWager(i)),
      top: topSeats(r.state.scores),
      ...extra
    };
  }

  // audience: 'display' (TV) or 'buzz' (a phone; seat = that player, or null before joining).
  // Phones never receive Round 2 pictures or hints, so the blindfolded player's phone shows nothing.
  publicView(audience = 'display', seat = null) {
    const c = this.c;
    const s = this.s;
    const id = this.run.showId;
    const url = (p) => mediaUrl(id, p, this.mediaVer());
    const b = s.buzz;
    const n = s.screen.name;
    const v = {
      runId: this.run.id,
      show: c.show,
      contestants: c.contestants.map((x, i) => ({ name: x.name, photo: url(x.photo), score: s.scores[i] })),
      screen: s.screen,
      mute: s.mute,
      showJoinQR: s.showJoinQR,
      buzzTest: s.buzzTest,
      buzz: { open: b.open, by: b.by, lockedOut: b.lockedOut, eligible: b.eligible, manual: b.manual },
      counts: { categories: c.categories.length, round2: c.final ? 1 : c.round2.length },
      top: topSeats(s.scores),
      winner: s.winner,
      manifest: audience === 'display' ? this.manifest() : []
    };
    // only names already revealed leave the server
    if (n === 'categories') v.categories = c.categories.map((x, i) => (i < s.screen.step ? x.name : null));
    if (n === 'board') {
      v.board = c.categories.map((cat, ci) => ({
        name: cat.name,
        tiles: cat.tiles.map((t, ri) => ({ value: t.value, played: !!s.played[`${ci}-${ri}`] }))
      }));
      v.lastPlayed = s.lastPlayed || null;
    }
    if (s.question) {
      const q = s.question;
      const cat = c.categories[q.cat];
      const t = cat.tiles[q.row];
      // only the TV is ever told about double points, and only once the tile has been picked
      const dbl = audience === 'display' && q.double ? { double: true, multiplier: q.multiplier } : null;
      if (q.splash) {
        // no question text yet; phones just see a locked buzzer
        v.question = dbl ? { key: q.key, splash: true, ...dbl, points: this.points(q) } : { key: q.key };
      } else v.question = {
        key: q.key,
        category: cat.name,
        value: dbl ? this.points(q) : t.value,
        ...dbl,
        text: q.textHidden && !q.revealed ? null : t.question,
        hasImage: !!t.image,
        image: q.imageShown ? url(t.image) : null,
        audio: t.audio ? url(t.audio) : null,
        video: t.video && q.videoShown ? url(t.video) : null,
        revealed: q.revealed,
        answer: q.revealed ? t.answer : null,
        answerImage: q.revealed ? url(t.answer_image) : null,
        result: q.result,
        attempts: q.attempts,
        parts: audience === 'display' ? this.partsView(q) : null
      };
    }
    if (R2_SCREENS.includes(n)) {
      const st = this.settings();
      v.r2 = {
        maxGuesses: st.round2_max_guesses,
        spot: n === 'r2reveal' ? s.r2spot : null,
        turns: s.r2.map((t, i) => {
          const e = c.final ? { hints: [], answer: null } : c.round2[i];
          const current = n === 'r2turn' && i === s.screen.step;
          const onTv = audience === 'display' && current;
          return {
            seat: t.seat,
            wagered: t.wager !== null,
            wager: t.revealed ? t.wager : null,   // secret until the host reveals it
            revealed: t.revealed,
            hintsShown: t.hintsShown,
            hintsTotal: e.hints.length,
            guesses: t.guesses,
            result: t.result,
            delta: t.revealed ? t.delta : null,
            reason: t.reason,
            image: onTv && (t.pictureShown || t.hintsShown > 0 || t.result) ? url(t.result ? e.answer_image || e.image : e.image || e.answer_image) : null,
            hints: onTv ? e.hints.slice(0, t.hintsShown) : [],
            answer: t.result ? e.answer : null
          };
        })
      };
    }
    if (c.final && s.fq && R2_SCREENS.includes(n)) {
      // the question text only once the host shows it; guesses and the answer only at the reveal
      const fq = s.fq;
      v.fq = {
        shown: fq.shown,
        revealed: fq.revealed,
        question: fq.shown ? c.final.question : null,
        unit: c.final.unit || '',
        submitted: s.r2.map((t) => t.seat).filter((i) => fq.answers[i] !== undefined),
        guesses: fq.revealed ? s.r2.map((t) => ({ seat: t.seat, value: fq.answers[t.seat] === undefined ? null : fq.answers[t.seat] })) : null,
        answer: fq.revealed ? c.final.answer : null,
        closest: fq.revealed ? fq.closest : []
      };
    }
    if (n === 'tiebreak' && s.tb) {
      const tb = s.tb;
      const q = c.tiebreakers[tb.idx];
      const answer = q ? toNumber(q.answer) : null;
      v.tb = {
        seats: tb.seats,
        idx: tb.idx,
        total: c.tiebreakers.length,
        question: q ? q.question : null,
        unit: q ? q.unit || '' : '',
        revealed: tb.revealed,
        submitted: tb.seats.filter((i) => tb.answers[i] !== undefined),
        guesses: tb.revealed ? tb.seats.map((i) => ({ seat: i, value: tb.answers[i] === undefined ? null : tb.answers[i] })) : null,
        answer: tb.revealed ? answer : null,
        closest: tb.revealed ? tb.closest : [],
        winnerSeat: tb.winnerSeat
      };
    }
    if (audience === 'buzz' && seat !== null && seat < c.contestants.length) {
      v.me = { seat, wager: null, tb: null, fq: null };
      if (R2_WAGER_SCREENS.includes(n)) {
        const i = s.r2.findIndex((t) => t.seat === seat && !t.result);
        const locked = !!(s.fq && s.fq.shown);
        if (i >= 0) v.me.wager = { turn: i, amount: s.r2[i].wager, max: this.maxWager(seat), editable: s.r2[i].hintsShown === 0 && !locked };
      }
      if (n === 'r2final' && s.fq && s.fq.shown) {
        v.me.fq = { value: s.fq.answers[seat] === undefined ? null : s.fq.answers[seat], open: !s.fq.revealed };
      }
      if (n === 'tiebreak' && s.tb) {
        v.me.tb = { eligible: s.tb.seats.includes(seat), value: s.tb.answers[seat] === undefined ? null : s.tb.answers[seat] };
      }
    }

    return v;
  }

  // Only parts already found (said out loud) leave the server.
  partsView(q) {
    const ps = this.partState(q);
    if (!ps) return null;
    const found = Object.keys(ps.claimed).map(Number).sort((a, b) => a - b).map((i) => ({ text: ps.parts[i], seat: ps.claimed[i] }));
    return { total: ps.parts.length, per: ps.per, left: ps.left, found };
  }

  manifest() {
    const c = this.c;
    const id = this.run.showId;
    const out = new Set();
    const add = (p) => { if (p) out.add(mediaUrl(id, p, this.mediaVer())); };
    c.contestants.forEach((x) => add(x.photo));
    c.categories.forEach((cat) => cat.tiles.forEach((t) => { add(t.image); add(t.audio); add(t.video); add(t.answer_image); }));
    c.round2.forEach((e) => { add(e.image); add(e.answer_image); });
    return [...out];
  }
}

// ---------- action table (this = Engine) ----------
const ACTIONS = {
  next() { this.go(+1); },
  back() { this.go(-1); },
  goto(p) {
    if (this.s.question) fail('Close the current question first (Back to board).');
    const list = this.steps();
    const st = list.find((x) => x.name === p.name && x.step === (Number(p.step) || 0));
    if (!st) fail('Unknown screen.');
    this.enter(st);
  },

  // --- Round 1 ---
  openTile(p) {
    const s = this.s;
    if (s.screen.name !== 'board') fail('Go to the board first.');
    if (s.question) fail('A question is already open.');
    const cat = Number(p.cat);
    const row = Number(p.row);
    const t = this.tile(cat, row);
    const key = `${cat}-${row}`;
    if (s.played[key] && !p.force) fail('That tile has already been played.');
    const double = !!t.double;
    const timing = t.image ? t.image_timing : 'question_first';
    // textHidden: picture-first tiles keep the question text off the TV until the host shows it
    s.question = { cat, row, key, imageShown: timing !== 'question_first', textHidden: timing === 'image_first', videoShown: false, audioPlays: 0, revealed: false, result: null, attempts: [], claimed: {}, double, multiplier: double ? this.settings().double_multiplier : 1, splash: double };
    s.buzz = emptyBuzz();
    s.buzzTest = false;
    if (!double && !s.question.textHidden && this.settings().auto_open_buzzers_on_question) {
      s.buzz.open = true;
      s.buzz.openedAt = Date.now();
    }
    this.log('tile-open', { cat, row, value: t.value, ...(double ? { double: true } : {}) });
    this.sfx(double ? 'double' : 'select');
  },
  // Leave the double points splash, or put the question text under a picture-first image.
  // The buzzers open once the question text is on the TV.
  showQuestion() {
    const s = this.s;
    const q = s.question;
    if (!q || !(q.splash || q.textHidden)) fail('The question is already on the TV.');
    if (q.splash) q.splash = false;
    else q.textHidden = false;
    if (q.textHidden) { this.sfx('select'); return; }  // splash gone: the picture shows first
    if (!s.buzz.open && s.buzz.by === null && this.settings().auto_open_buzzers_on_question) {
      s.buzz.open = true;
      s.buzz.openedAt = Date.now();
    }
    this.sfx('select');
  },
  showImage() {
    this.requireShown();
    const q = this.s.question;
    if (!q) fail('No question is open.');
    const t = this.tile(q.cat, q.row);
    if (!t.image) fail('This question has no image.');
    q.imageShown = !q.imageShown;
  },
  playAudio() {
    this.requireShown();
    const q = this.s.question;
    if (!q) fail('No question is open.');
    const t = this.tile(q.cat, q.row);
    if (!t.audio) fail('This question has no audio.');
    q.audioPlays++;
    this.event({ type: 'media', cmd: 'play', kind: 'audio' });
  },
  playVideo() {
    this.requireShown();
    const q = this.s.question;
    if (!q) fail('No question is open.');
    const t = this.tile(q.cat, q.row);
    if (!t.video) fail('This question has no video.');
    q.videoShown = true;
    this.event({ type: 'media', cmd: 'play', kind: 'video' });
  },
  stopMedia() { this.event({ type: 'media', cmd: 'stop' }); },
  reveal() {
    const s = this.s;
    if (s.question) {
      this.requireShown();
      const q = s.question;
      q.revealed = true;
      s.buzz.open = false;
      if (!s.played[q.key]) s.played[q.key] = { by: this.bestScorer(q) };
      this.log('reveal', { key: q.key });
      this.sfx('reveal');
    } else if (s.screen.name === 'r2final' && s.fq) {
      // closest guess (or guesses, if equally close) wins the wager; everyone else loses theirs
      const fq = s.fq;
      if (!fq.shown) fail('Show the question first.');
      if (fq.revealed) fail('Already revealed.');
      const answer = this.c.final.answer;
      const guesses = s.r2.filter((t) => fq.answers[t.seat] !== undefined).map((t) => ({ seat: t.seat, diff: Math.abs(fq.answers[t.seat] - answer) }));
      if (!guesses.length) fail('Nobody has answered yet.');
      const best = Math.min(...guesses.map((g) => g.diff));
      fq.closest = guesses.filter((g) => g.diff - best < 1e-9).map((g) => g.seat);
      fq.revealed = true;
      s.r2.forEach((t) => {
        const win = fq.closest.includes(t.seat);
        t.result = win ? 'win' : 'lose';
        t.delta = win ? (t.wager || 0) : -(t.wager || 0);
        t.reason = win ? 'closest' : fq.answers[t.seat] === undefined ? 'no answer' : 'not closest';
        t.revealed = false;
      });
      this.log('final-reveal', { answer, closest: fq.closest, guesses: { ...fq.answers } });
      this.sfx('reveal');
    } else if (s.screen.name === 'tiebreak' && s.tb) {
      const tb = s.tb;
      if (tb.revealed) fail('Already revealed.');
      const q = this.c.tiebreakers[tb.idx];
      const answer = q ? toNumber(q.answer) : null;
      if (answer === null) fail('This tiebreaker has no numeric answer: crown the winner manually.');
      const guesses = tb.seats.filter((i) => tb.answers[i] !== undefined).map((i) => ({ seat: i, diff: Math.abs(tb.answers[i] - answer) }));
      if (!guesses.length) fail('Nobody has answered yet.');
      const best = Math.min(...guesses.map((g) => g.diff));
      tb.closest = guesses.filter((g) => g.diff - best < 1e-9).map((g) => g.seat);
      tb.revealed = true;
      if (tb.closest.length === 1) {
        tb.winnerSeat = tb.closest[0];
        s.winner = tb.closest[0];
        this.log('tiebreak-win', { seat: tb.winnerSeat });
        this.sfx('win');
      } else this.sfx('reveal');
    } else fail('Nothing to reveal right now.');
  },
  backToBoard() {
    const s = this.s;
    const q = s.question;
    if (!q) fail('No question is open.');
    this.requireShown();
    if (!s.played[q.key]) s.played[q.key] = { by: this.bestScorer(q) };
    s.lastPlayed = q.key;
    s.question = null;
    s.buzz = emptyBuzz();
    this.event({ type: 'media', cmd: 'stop' });
  },
  cancelQuestion() {
    const s = this.s;
    if (!s.question) fail('No question is open.');
    s.question = null;
    s.buzz = emptyBuzz();
    this.event({ type: 'media', cmd: 'stop' });
  },

  // --- buzzers ---
  openBuzzers() {
    const s = this.s;
    this.requireShown();
    const ctx = s.buzzTest || (s.question && !s.question.result && !s.question.revealed);
    if (!ctx) fail(s.question ? 'This question is finished.' : 'Buzzers only open during a question or a buzzer test.');
    if (s.buzz.by !== null) fail('Someone already buzzed in: mark Correct/Wrong or Clear the buzz first.');
    if (this.remainingSeats().length === 0) fail('Everyone is locked out of this question.');
    s.buzz.open = true;
    s.buzz.openedAt = Date.now();
    this.log('buzzers-open');
    this.sfx('open');
  },
  closeBuzzers() { this.s.buzz.open = false; },
  toggleBuzzers() {
    if (this.s.buzz.open) ACTIONS.closeBuzzers.call(this);
    else ACTIONS.openBuzzers.call(this);
  },
  clearBuzz() {
    const b = this.s.buzz;
    if (this.doubleTaken()) fail('Double points: only the first buzz counts. Cancel the question (or Undo) to start it over.');
    b.by = null; b.order = []; b.firstAt = null; b.manual = false;
  },
  awardBuzz(p) {
    const s = this.s;
    const seat = Number(p.seat);
    if (!(seat >= 0 && seat < this.c.contestants.length)) fail('Unknown contestant.');
    const ctx = s.buzzTest || (s.question && !s.question.result && !s.question.revealed);
    if (!ctx) fail('No question is open.');
    this.requireShown();
    if (this.doubleTaken()) fail('Double points: only the first buzz counts. Cancel the question (or Undo) to start it over.');
    const b = s.buzz;
    b.lockedOut = b.lockedOut.filter((x) => x !== seat);
    b.by = seat; b.open = false; b.firstAt = Date.now(); b.order = [{ seat, ms: 0 }]; b.manual = true;
    this.log('buzz', { seat, manual: true });
    this.sfx('buzz');
  },
  correct(p) {
    const s = this.s;
    const seat = p.seat !== undefined && p.seat !== null ? Number(p.seat) : s.buzz.by;
    if (seat === null || seat === undefined || Number.isNaN(seat)) fail('Nobody has buzzed in.');
    if (s.question) {
      this.requireShown();
      const q = s.question;
      if (q.result) fail('This question has already been answered.');
      if (q.double && seat !== s.buzz.by) fail('Double points: only the first player to buzz may answer.');
      // on a multi-part tile, Correct means every part still open: the player gets what is left
      const ps = this.partState(q);
      const delta = ps ? ps.left : this.points(q);
      s.scores[seat] += delta;
      if (ps) { q.claimed = { ...ps.claimed }; ps.open.forEach((i) => { q.claimed[i] = seat; }); }
      q.attempts.push({ seat, correct: true, delta });
      this.log('correct', { seat, key: q.key, delta });
      this.sfx('correct');
      this.event({ type: 'flash', kind: 'correct', seat, delta });
      this.closeAnswered(q);
    } else fail('Correct/Wrong only applies to an open question. (Round 2 has its own buttons.)');
  },
  // Multi-part tile: the player named some of the parts. They score part_points for each (never more
  // than the points left), then the others can steal the rest. The tile ends when no points are left.
  partial(p) {
    const s = this.s;
    const q = s.question;
    if (!q) fail('No question is open.');
    this.requireShown();
    const seat = p.seat !== undefined && p.seat !== null ? Number(p.seat) : s.buzz.by;
    if (seat === null || seat === undefined || Number.isNaN(seat)) fail('Nobody has buzzed in.');
    if (q.result || q.revealed) fail('This question is finished.');
    if (q.double && seat !== s.buzz.by) fail('Double points: only the first player to buzz may answer.');
    const ps = this.partState(q);
    if (!ps) fail('This question has no parts.');
    const picked = [...new Set((Array.isArray(p.parts) ? p.parts : []).map(Number))];
    if (!picked.length) fail('Tick the parts they got right (or mark the answer Wrong).');
    if (picked.some((i) => !ps.open.includes(i))) fail('That part has already been found.');
    const all = picked.length === ps.open.length;
    const delta = all ? ps.left : Math.min(picked.length * ps.per, ps.left);
    s.scores[seat] += delta;
    q.claimed = { ...ps.claimed };
    picked.forEach((i) => { q.claimed[i] = seat; });
    q.attempts.push({ seat, correct: true, partial: !all, delta, parts: picked });
    this.log('partial', { seat, key: q.key, parts: picked.length, delta });
    this.sfx('correct');
    this.event({ type: 'flash', kind: 'correct', seat, delta });
    // all the points are gone (one part can be left over), or double points: no steal
    if (all || ps.left - delta <= 0 || q.double) return this.closeAnswered(q);
    const b = s.buzz;
    if (!b.lockedOut.includes(seat)) b.lockedOut.push(seat);
    b.by = null; b.order = []; b.firstAt = null; b.manual = false;
    b.open = this.remainingSeats().length > 0;
    if (b.open) b.openedAt = Date.now();
  },
  wrong(p) {
    const s = this.s;
    const seat = p.seat !== undefined && p.seat !== null ? Number(p.seat) : s.buzz.by;
    if (seat === null || seat === undefined || Number.isNaN(seat)) fail('Nobody has buzzed in.');
    const b = s.buzz;
    if (s.question) {
      this.requireShown();
      const q = s.question;
      if (q.result) fail('This question has already been answered.');
      if (q.double && seat !== b.by) fail('Double points: only the first player to buzz may answer.');
      // the double points tile always costs points, whatever the penalty setting says
      const delta = q.double || this.settings().wrong_answer_penalty ? -this.points(q) : 0;
      s.scores[seat] += delta;
      q.attempts.push({ seat, correct: false, delta });
      this.log('wrong', { seat, key: q.key, delta });
      this.event({ type: 'flash', kind: 'wrong', seat, delta });
      if (q.double) {
        // no steal: the question is over
        q.result = { seat, correct: false };
        s.played[q.key] = { by: null };
        s.buzz = { ...emptyBuzz(), lockedOut: [seat] };
        this.sfx('wrong');
        return;
      }
    } else fail('Correct/Wrong only applies to an open question. (Round 2 has its own buttons.)');
    if (!b.lockedOut.includes(seat)) b.lockedOut.push(seat);
    b.by = null; b.order = []; b.firstAt = null; b.manual = false;
    this.sfx('wrong');
    if (this.remainingSeats().length > 0) {
      b.open = true;
      b.openedAt = Date.now();
    } else {
      b.open = false;
    }
  },

  // --- tiebreaker ---
  tbNext() {
    const s = this.s;
    if (s.screen.name !== 'tiebreak' || !s.tb) fail('Go to the tiebreaker screen first.');
    if (s.tb.idx + 1 >= this.c.tiebreakers.length) fail('No more tiebreaker questions: pick the winner manually.');
    // after a dead heat, only the players who were equally closest play on
    const seats = s.tb.revealed && s.tb.closest.length > 1 ? s.tb.closest : s.tb.seats;
    s.tb = { ...newTiebreak(seats), idx: s.tb.idx + 1 };
    s.winner = null;
  },
  tbSet(p) {
    const tb = this.s.tb;
    if (this.s.screen.name !== 'tiebreak' || !tb) fail('Go to the tiebreaker screen first.');
    if (tb.revealed) fail('Answers are closed.');
    const seat = Number(p.seat);
    const value = toNumber(p.value);
    if (!tb.seats.includes(seat) || value === null) fail('Enter a number for a tied player.');
    tb.answers[seat] = value;
    delete tb.byPhone[seat];
  },
  setWinner(p) {
    const seat = Number(p.seat);
    if (!(seat >= 0 && seat < this.c.contestants.length)) fail('Unknown contestant.');
    this.s.winner = seat;
    if (this.s.tb) { this.s.tb.winnerSeat = seat; }
    this.log('winner-set', { seat });
  },

  // --- scores ---
  adjustScore(p) {
    const seat = Number(p.seat);
    const delta = Math.round(Number(p.delta));
    if (!(seat >= 0 && seat < this.c.contestants.length) || !Number.isFinite(delta)) fail('Bad score adjustment.');
    this.s.scores[seat] += delta;
    this.log('score-adjust', { seat, delta });
  },
  setScore(p) {
    const seat = Number(p.seat);
    const value = Math.round(Number(p.value));
    if (!(seat >= 0 && seat < this.c.contestants.length) || !Number.isFinite(value)) fail('Bad score.');
    this.log('score-set', { seat, from: this.s.scores[seat], to: value });
    this.s.scores[seat] = value;
  },

  // --- Round 2 ---
  r2Wager(p) {
    if (!R2_WAGER_SCREENS.includes(this.s.screen.name)) fail('Go to a Round 2 screen first.');
    const t = p.turn !== undefined ? this.s.r2[Number(p.turn)] : this.r2Turn().t;
    if (!t) fail('Unknown turn.');
    if (t.result) fail('This turn is over.');
    const amt = Math.floor(Number(p.amount));
    if (!Number.isFinite(amt) || amt < 0) fail('Enter a wager of 0 or more.');
    const max = this.maxWager(t.seat);
    if (amt > max) fail(`The most this contestant can wager is ${max}.`);
    t.wager = amt;
    t.wagerBy = 'host';
    this.log('r2-wager', { seat: t.seat, amount: amt });
  },
  setWagerFloor(p) {
    const amt = Math.floor(Number(p.amount));
    if (p.amount === '' || !Number.isFinite(amt) || amt < 0) fail('Enter a minimum of 0 or more.');
    this.s.overrides.round2_wager_floor = amt;
    // pull back any wager that is no longer allowed
    this.s.r2.forEach((t) => { if (!t.result && !t.hintsShown && t.wager !== null) t.wager = Math.min(t.wager, this.maxWager(t.seat)); });
    this.log('r2-floor', { amount: amt });
  },
  r2Picture() {
    const { t, e } = this.r2Turn();
    if (!e.image && !e.answer_image) fail('This entry has no picture.');
    if (t.result) fail('This turn is over.');
    t.pictureShown = !t.pictureShown;
    if (t.pictureShown) this.sfx('reveal');
  },
  r2Hint() {
    const { t, e } = this.r2Turn();
    if (t.result) fail('This turn is over.');
    if (t.wager === null) fail('Enter the wager first.');
    if (t.hintsShown >= e.hints.length) fail('No more hints.');
    t.hintsShown++;
    t.pictureShown = true;
    this.log('r2-hint', { seat: t.seat, n: t.hintsShown });
    this.sfx('hint');
  },
  r2Correct() {
    const { t, e } = this.r2Turn();
    if (t.result) fail('This turn is over.');
    if (t.hintsShown < 1) fail('Read the first hint before taking a guess.');
    t.guesses.push(true);
    this.r2Finish(t, e, true, 'correct');
  },
  r2Wrong() {
    const { t, e } = this.r2Turn();
    if (t.result) fail('This turn is over.');
    if (t.hintsShown < 1) fail('Read the first hint before taking a guess.');
    t.guesses.push(false);
    const max = this.settings().round2_max_guesses;
    this.event({ type: 'flash', kind: 'wrong', seat: t.seat, delta: 0, label: `Guess ${t.guesses.length} of ${max}` });
    if (t.guesses.length >= max) this.r2Finish(t, e, false, 'out of guesses');
    else if (t.hintsShown >= e.hints.length) this.r2Finish(t, e, false, 'out of hints');
    else this.sfx('wrong');
  },
  r2EndTurn() {
    const { t, e } = this.r2Turn();
    if (t.result) fail('This turn is over.');
    this.r2Finish(t, e, false, 'turn ended');
  },
  r2ResetTurn() {
    const { i, t } = this.r2Turn();
    if (t.result && t.revealed) this.s.scores[t.seat] -= t.delta;
    this.s.r2[i] = newTurn(t.seat);
  },
  // --- final question (Round 2 in shows with a "final" question) ---
  // Put the question on the TV. This locks the wagers, so every wager must be in first.
  fqShow() {
    const s = this.s;
    if (s.screen.name !== 'r2final' || !s.fq) fail('Go to the final question screen first.');
    if (s.fq.shown) fail('The question is already on the TV.');
    const missing = s.r2.filter((t) => t.wager === null).map((t) => this.c.contestants[t.seat].name);
    if (missing.length) fail(`Waiting for wagers from ${missing.join(', ')}. Enter them on the host panel (0 is fine) before showing the question.`);
    s.fq.shown = true;
    this.log('final-show');
    this.sfx('reveal');
  },
  // A guess typed in by the host (phone not working).
  fqSet(p) {
    const fq = this.s.fq;
    if (this.s.screen.name !== 'r2final' || !fq) fail('Go to the final question screen first.');
    if (!fq.shown) fail('Show the question first.');
    if (fq.revealed) fail('Answers are closed.');
    const seat = Number(p.seat);
    const value = toNumber(p.value);
    if (!(seat >= 0 && seat < this.c.contestants.length) || value === null) fail('Enter a number for that contestant.');
    fq.answers[seat] = value;
    delete fq.byPhone[seat];
  },

  // --- wager reveal: the host picks the order ---
  r2Spot(p) {
    if (this.s.screen.name !== 'r2reveal') fail('Go to the wager reveal screen first.');
    const t = this.s.r2[Number(p.turn)];
    if (!t || !t.result) fail('That turn has not been played yet.');
    if (t.revealed) fail('That wager is already revealed.');
    this.s.r2spot = Number(p.turn);
    this.sfx('drumroll');
  },
  r2Reveal(p) {
    if (this.s.screen.name !== 'r2reveal') fail('Go to the wager reveal screen first.');
    const t = this.s.r2[Number(p.turn)];
    if (!t || !t.result) fail('That turn has not been played yet.');
    if (t.revealed) fail('That wager is already revealed.');
    t.revealed = true;
    this.s.r2spot = Number(p.turn);
    this.s.scores[t.seat] += t.delta;
    // scores changed, so any earlier winner or tiebreaker no longer applies
    this.s.winner = null;
    this.s.tb = null;
    this.log('r2-reveal', { seat: t.seat, wager: t.wager, delta: t.delta });
    this.sfx(t.result === 'win' ? 'win' : 'lose');
  },

  // --- test / toggles ---
  buzzTest(p) {
    const s = this.s;
    const on = p.on !== undefined ? !!p.on : !s.buzzTest;
    if (on && s.question) fail('Finish the current question before testing buzzers.');
    s.buzzTest = on;
    s.buzz = emptyBuzz();
    if (on) { s.buzz.open = true; s.buzz.openedAt = Date.now(); }
    this.log('buzz-test', { on });
  },
  buzzTestReset() {
    const s = this.s;
    if (!s.buzzTest) fail('Buzzer test is not running.');
    s.buzz = emptyBuzz();
    s.buzz.open = true;
    s.buzz.openedAt = Date.now();
  },
  toggleMute() { this.s.mute = !this.s.mute; },
  toggleJoinQR() { this.s.showJoinQR = !this.s.showJoinQR; },
  setSetting(p) {
    const allowed = ['wrong_answer_penalty', 'reveal_answer_on_correct', 'auto_open_buzzers_on_question', 'auto_open_buzzers_after_media', 'round2_hint_scaling'];
    if (!allowed.includes(p.key)) fail('That setting cannot be changed here.');
    this.s.overrides[p.key] = !!p.value;
  },
  playSfx(p) { this.sfx(String(p.name || '')); },
  renameRun(p) {
    const name = String(p.name || '').trim().slice(0, 120);
    if (!name) fail('Name cannot be empty.');
    this.run.name = name;
  },
  undo() {
    const u = this.run.undo.pop();
    if (!u) fail('Nothing to undo.');
    const cur = this.s;
    // wagers and guesses typed on phones are not host actions: undo must not wipe them
    u.state.r2.forEach((t) => {
      const now = cur.r2.find((x) => x.seat === t.seat);
      if (now && now.wagerBy === 'phone' && !t.result && !t.hintsShown) { t.wager = now.wager; t.wagerBy = 'phone'; }
    });
    if (u.state.fq && cur.fq && u.state.fq.shown && !u.state.fq.revealed) {
      for (const k of Object.keys(cur.fq.byPhone || {})) { u.state.fq.answers[k] = cur.fq.answers[k]; u.state.fq.byPhone[k] = true; }
    }
    if (u.state.tb && cur.tb && u.state.tb.idx === cur.tb.idx && !u.state.tb.revealed) {
      for (const k of Object.keys(cur.tb.byPhone || {})) { u.state.tb.answers[k] = cur.tb.answers[k]; u.state.tb.byPhone[k] = true; }
    }
    // toggles and playback have no undo point of their own, so undo leaves them as they are now
    u.state.mute = cur.mute;
    u.state.showJoinQR = cur.showJoinQR;
    const q = u.state.question;
    if (q && !q.splash && cur.question && cur.question.key === q.key) {
      q.videoShown = cur.question.videoShown;
      q.audioPlays = cur.question.audioPlays;
    }
    if (cur.buzzTest || u.state.buzzTest) {
      // a running test survives only if undo stays on the same screen with no question open
      const keep = cur.buzzTest && !q && cur.screen.name === u.state.screen.name && cur.screen.step === u.state.screen.step;
      if (keep) u.state.buzz = cur.buzz;
      else if (u.state.buzzTest) u.state.buzz = emptyBuzz();
      u.state.buzzTest = keep;
    }
    this.run.state = u.state;
    // the Round 2 order may have changed since that point: line the run's round2 list up with it again
    this.run.content.round2 = alignRound2(this.c.round2, u.state.r2.map((t) => t.seat));
    this.reconcile();
    this.log('undo', { action: u.label });
    this.event({ type: 'media', cmd: 'stop' });
  }
};
// playSfx needs no undo point either
NO_UNDO.add('playSfx');

module.exports = { Engine, buildSteps, mediaUrl, topSeats, freshState };
