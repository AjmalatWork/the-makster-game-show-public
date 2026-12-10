'use strict';
// End-to-end self test: plays a whole show against a real server with 3 simulated phones.
//   npm test
// Checks: full 25-tile board + Round 2 + finale with no code edits, the buzzer race under
// simultaneous presses, restart-restores-state, display/phone never receive secrets, runs library.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const SHOW = 'sample-show'; // the board the test plays (the sample show that ships with the game)
const PORT = 3900 + Math.floor(Math.random() * 90);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'makster-test-'));
fs.cpSync(path.join(ROOT, 'shows'), path.join(DATA, 'shows'), { recursive: true });
// Pin the double points tile (and a non-default multiplier) so the test does not depend on the host's choice.
let FINAL = null; // the show's final question, for the final question checks
{
  const file = path.join(DATA, 'shows', SHOW, 'content.json');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  c.categories.forEach((cat) => cat.tiles.forEach((t) => { delete t.double; }));
  c.categories[c.categories.length - 1].tiles[2].double = true;
  c.settings.double_multiplier = 3;
  // The live run plays Round 2 as Guess Who Am I (the final question mode is checked in engineChecks).
  FINAL = c.final || { question: 'How tall is it, in metres?', answer: 330, unit: 'm' };
  delete c.final;
  c.round2 = [
    { for_contestant: 1, answer: 'Albert Einstein', image: 'round2/einstein.svg', hints: ['Born in Germany in 1879.', 'Worked in a patent office.', 'Nobel Prize in 1921.', 'Famous hair.', 'E = mc2.'] },
    { for_contestant: 2, answer: 'Cleopatra', image: 'round2/cleopatra.svg', hints: ['Ruled along a famous river.', 'Last of my dynasty.', 'Spoke many languages.', 'Caesar and Mark Antony.', 'A snake was involved.'] },
    { for_contestant: 3, answer: 'Leonardo da Vinci', image: 'round2/da-vinci.svg', hints: ['Born in Italy in 1452.', 'Wrote in mirror writing.', 'Sketched flying machines.', 'Painted The Last Supper.', 'A mysterious smile.'] }
  ];
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
}
const { normalizeContent } = require(path.join(ROOT, 'lib', 'content'));
const { createStore } = require(path.join(ROOT, 'lib', 'store'));
const { Engine } = require(path.join(ROOT, 'lib', 'engine'));

let failures = 0;
let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
// crash: true starts the server the way the launcher does after a crash (carry on with the same run)
function startServer({ crash = false } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, MAKSTER_DATA: DATA, PORT: String(PORT), MAKSTER_QUIET: '1' };
    delete env.MAKSTER_RESUME;
    if (crash) env.MAKSTER_RESUME = '1';
    server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('listening')) resolve(); });
    server.stderr.on('data', (d) => process.stderr.write(d));
    server.on('exit', (c) => { if (!out.includes('listening')) reject(new Error(`server exited ${c}`)); });
  });
}
function stopServer() {
  return new Promise((r) => { server.once('exit', r); server.kill(); });
}

function client(role) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?role=${role}`);
    const c = { ws, msgs: [], state: null, waiters: [] };
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      c.msgs.push(m);
      if (m.type === 'state') c.state = m.view;
      c.waiters = c.waiters.filter((w) => !w(m));
    });
    ws.on('open', () => resolve(c));
  });
}
function next(c, pred, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for message')), timeout);
    c.waiters.push((m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
  });
}
let seq = 0;
async function act(host, action, payload = {}, expectOk = true) {
  const id = ++seq;
  const p = next(host, (m) => m.type === 'ack' && m.id === id);
  host.ws.send(JSON.stringify({ type: 'action', id, action, payload }));
  const ack = await p;
  if (expectOk && !ack.ok) throw new Error(`${action} failed: ${ack.error}`);
  await sleep(15);
  return ack;
}
function api(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: { 'content-type': 'application/json' } }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(s) }); } catch (e) { resolve({ status: res.statusCode, body: s }); } });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function phones() {
  const ps = [];
  for (let i = 0; i < 3; i++) {
    const p = await client('buzz');
    const j = next(p, (m) => m.type === 'joined');
    p.ws.send(JSON.stringify({ type: 'join', seat: i, clientId: `test-phone-${i}` }));
    await j;
    ps.push(p);
  }
  return ps;
}

// All three phones press at the same instant; returns the seat that won.
async function raceBuzz(ps, order) {
  const results = order.map((i) => next(ps[i], (m) => m.type === 'buzzResult'));
  order.forEach((i) => ps[i].ws.send(JSON.stringify({ type: 'buzz', seat: i })));
  const rs = await Promise.all(results);
  const winners = rs.map((r, k) => (r.ok ? order[k] : -1)).filter((x) => x >= 0);
  ok(winners.length === 1, `exactly one buzz accepted (got ${winners.length})`);
  await sleep(15);
  return winners[0];
}

// The double points tile: splash first, only the first buzz counts, win or lose the multiplied value.
async function doubleTile(host, display, ps, tile, cat, row, scores) {
  const hv = () => host.state;
  const pts = tile.value * 3;
  const same = () => JSON.stringify(hv().state.scores) === JSON.stringify(scores);
  const toldPhones = () => ps.some((p) => /"double"|"multiplier"|"splash"/.test(JSON.stringify(p.state)));
  const blocked = async (action, payload) => ok(!(await act(host, action, payload, false)).ok, `double points: ${action} is blocked`);
  const tryBuzz = async (i) => { const p = next(ps[i], (m) => m.type === 'buzzResult'); ps[i].ws.send(JSON.stringify({ type: 'buzz', seat: i })); return (await p).ok; };
  ok(!JSON.stringify(display.state.board).includes('double'), 'TV board does not mark the double tile');
  ok(hv().content.categories[cat].tiles[row].double === true, 'host sees the double tile flag');

  await act(host, 'openTile', { cat, row });
  const dq = display.state.question;
  ok(dq.splash && dq.multiplier === 3 && dq.points === pts && dq.text === undefined, 'TV gets the splash without the question');
  ok(display.msgs.some((m) => m.type === 'event' && m.event.name === 'double'), 'splash plays its sound');
  ok(!toldPhones(), 'phones are told nothing during the splash');
  ok(!hv().state.buzz.open && !(await tryBuzz(0)), 'buzzers stay closed during the splash');
  for (const a of ['openBuzzers', 'awardBuzz', 'correct', 'wrong', 'reveal', 'backToBoard']) await blocked(a, { seat: 0 });

  await act(host, 'showQuestion');
  ok(display.state.question.text === tile.question && display.state.question.double && display.state.question.value === pts, 'question follows the splash');
  ok(hv().state.buzz.open && !toldPhones(), 'buzzers open with the question; phones still told nothing');
  await act(host, 'reveal'); await act(host, 'backToBoard');
  ok(same(), 'nobody buzzed: no points change');

  await act(host, 'openTile', { cat, row, force: true });
  await act(host, 'showQuestion');
  const w = await raceBuzz(ps, [1, 2, 0]);
  const other = (w + 1) % 3;
  await blocked('clearBuzz'); await blocked('openBuzzers'); await blocked('awardBuzz', { seat: other });
  await blocked('correct', { seat: other }); await blocked('wrong', { seat: other });
  await act(host, 'correct');
  scores[w] += pts;
  ok(same(), 'correct wins the multiplied value');
  await act(host, 'undo');
  scores[w] -= pts;
  ok(same() && hv().state.buzz.by === w, 'undo returns to the buzz');
  await act(host, 'setSetting', { key: 'wrong_answer_penalty', value: false });
  await act(host, 'wrong');
  scores[w] -= pts;
  ok(same(), 'wrong loses the multiplied value, even with penalties off');
  await act(host, 'setSetting', { key: 'wrong_answer_penalty', value: true });
  display.ws.send(JSON.stringify({ type: 'mediaEnded', kind: 'audio' }));
  await sleep(30);
  ok(!hv().state.buzz.open && !(await tryBuzz(other)), 'no steal after a wrong answer');
  await blocked('openBuzzers'); await blocked('awardBuzz', { seat: other }); await blocked('correct', { seat: other });
  await act(host, 'reveal');
  ok(display.state.question.answer === tile.answer, 'answer revealed after the miss');
  await act(host, 'backToBoard');
  ok(same() && !hv().state.question, 'double tile finished');
}

function contentChecks(content) {
  const L = content.categories.length - 1; // the double tile lives in the last category on a board this size
  const build = (flags, multiplier) => {
    const c = JSON.parse(JSON.stringify(content));
    c.categories.forEach((cat) => cat.tiles.forEach((t) => { delete t.double; }));
    flags.forEach(([i, r]) => { c.categories[i].tiles[r].double = true; });
    if (multiplier !== undefined) c.settings.double_multiplier = multiplier;
    const res = normalizeContent(c);
    return { warned: res.warnings.some((w) => w.startsWith('Double points')), count: res.content.categories.flatMap((x) => x.tiles).filter((t) => t.double).length, errors: res.errors };
  };
  const one = build([[L, 0]]);
  ok(!one.warned && one.count === 1, 'one double tile in the last category: no warning');
  const none = build([]);
  ok(none.warned && none.count === 0, 'warns when no tile is flagged');
  const two = build([[L, 0], [L, 3]]);
  ok(two.warned && two.count === 1, 'warns about two flags and uses only one');
  const wrongCat = build([[0, 0]]);
  ok(wrongCat.warned && wrongCat.count === 0, 'warns about a flag outside the double category');
  ok(build([[L, 0]], 0).errors.length === 1, 'multiplier of 0 is rejected');
  const parts = (t) => { const c = JSON.parse(JSON.stringify(content)); Object.assign(c.categories[0].tiles[0], t); return normalizeContent(c); };
  ok(parts({ parts: ['A', 'B'] }).content.categories[0].tiles[0].part_points === Math.round(content.categories[0].tiles[0].value / 2), 'part points default to value / parts');
  ok(parts({ parts: ['A'] }).errors.length === 1 && parts({ parts: ['A', 'B'], part_points: 0 }).errors.length === 1, 'bad parts lists are rejected');
  ok(parts({ image: 'x.jpg', image_timing: 'sideways' }).errors.length === 1, 'unknown image timing is rejected');
  ok(parts({ image: undefined, image_timing: 'image_first' }).content.categories[0].tiles[0].image_timing === 'question_first', 'image timing without an image is ignored');
}

// Round 2 as a final question: wagers, then one closest-guess question for everyone.
function finalChecks(content) {
  console.log('• Final question (Round 2)');
  const withFinal = (f, extra = {}) => normalizeContent({ ...JSON.parse(JSON.stringify(content)), final: f, ...extra });
  ok(withFinal({ question: 'Q?' }).errors.length === 1 && withFinal({ answer: 5 }).errors.length === 1, 'a final question needs a question and a numeric answer');
  const both = withFinal(FINAL);
  ok(!both.errors.length && both.content.round2.length === 0 && both.warnings.some((w) => /round2.*ignored/.test(w)), 'with a final question, round2 is ignored (with a warning)');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'makster-final-'));
  const board = withFinal(FINAL).content;
  const e = new Engine(createStore(dir));
  e.startRun(SHOW, { content: board });
  [500, 100, 300].forEach((value, seat) => e.host('setScore', { seat, value }));
  ok(e.steps().filter((x) => /^r2/.test(x.name)).map((x) => x.name).join() === 'r2intro,r2final,r2reveal', 'Round 2 is: wagers, final question, wager reveal');
  e.host('goto', { name: 'r2intro', step: 0 });
  e.playerWager(0, 0, 400);
  e.playerWager(1, 1, 500);
  const dv = () => e.publicView('display');
  ok(dv().fq.question === null && e.publicView('buzz', 0).fq.question === null, 'nobody sees the question during the wagers');
  let threw = false; try { e.host('next'); } catch (x) { threw = /wager/i.test(x.message); }
  ok(threw && e.s.screen.name === 'r2intro' && !e.s.fq.shown, 'the final question waits until every wager is in');
  threw = false; try { e.playerGuess(0, 10); } catch (x) { threw = true; }
  ok(threw, 'no guesses before the question is shown');
  e.playerWager(2, 2, 300);
  e.host('next');
  ok(e.s.screen.name === 'r2final' && e.s.fq.shown, 'the final question screen opens straight on the question');
  threw = false; try { e.playerWager(0, 0, 1); } catch (x) { threw = /locked/.test(x.message); }
  ok(threw && e.s.r2[0].wager === 400, 'showing the question locks the wagers');
  ok(dv().fq.question === FINAL.question && e.publicView('buzz', 1).me.fq.open, 'question on the TV and phones, answers open');
  const a = FINAL.answer;
  e.playerGuess(0, a + 40);
  e.playerGuess(1, a - 25);
  ok(dv().fq.guesses === null && dv().fq.answer === null && dv().fq.submitted.join() === '0,1' && !JSON.stringify(dv()).includes(String(a - 25)), 'guesses and the answer stay hidden until the reveal');
  e.host('fqSet', { seat: 2, value: a + 100 });
  e.host('undo');
  ok(e.s.fq.answers[0] === a + 40 && e.s.fq.answers[2] === undefined, 'undo keeps phone guesses');
  e.host('reveal');
  ok(e.s.fq.closest.join() === '1' && e.s.r2.map((t) => `${t.result}${t.delta}`).join() === 'lose-400,win500,lose-300', 'closest wins the wager, everyone else (and no answer) loses');
  ok(e.s.r2[2].reason === 'no answer' && dv().fq.answer === a && dv().fq.guesses.length === 3, 'TV gets the answer and the guesses at the reveal');
  ok(e.s.scores.join() === '500,100,300' && dv().r2.turns.every((t) => t.wager === null), 'scores and amounts wait for the wager reveal');
  e.host('undo');
  e.playerGuess(2, a + 25);
  e.host('reveal');
  ok(e.s.fq.closest.join() === '1,2' && e.s.r2.filter((t) => t.result === 'win').length === 2, 'equally close guesses all win');
  e.host('next');
  threw = false; try { e.host('next'); } catch (x) { threw = true; }
  ok(threw, 'final standings wait for the wager reveal');
  e.s.r2.forEach((_, i) => e.host('r2Reveal', { turn: i }));
  ok(e.s.scores.join() === '100,600,600', 'the wager reveal applies the results');
  e.host('next');
  ok(e.s.screen.name === 'final', 'then on to the final standings');
  fs.rmSync(dir, { recursive: true, force: true });
}

// Score corrections move the crown, and undo leaves toggles and playback alone.
function engineChecks(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'makster-engine-'));
  const board = normalizeContent(content).content;
  board.categories[0].tiles[0].video = 'questions/clip.mp4';
  // these checks expect buzzers to open with the tile; picture-first timing is checked on its own below
  board.categories.forEach((c) => c.tiles.forEach((t) => { t.image_timing = 'question_first'; }));
  const e = new Engine(createStore(dir));
  const start = (scores) => {
    e.startRun(SHOW, { content: board });
    scores.forEach((value, seat) => e.host('setScore', { seat, value }));
  };
  const go = (name) => e.host('goto', { name, step: 0 });

  start([500, 0, 0]);
  go('winner');
  ok(e.s.winner === 0, 'sole leader is crowned');
  e.host('back');
  e.host('setScore', { seat: 1, value: 900 });
  go('winner');
  ok(e.s.winner === 1, 'a corrected score moves the crown');
  e.host('setScore', { seat: 2, value: 2000 });
  ok(e.s.winner === 2, 'correcting on the winner screen moves the crown at once');
  e.host('undo');
  ok(e.s.winner === 1 && e.s.scores[2] === 0, 'undo brings the earlier winner back');
  e.host('setWinner', { seat: 0 });
  e.host('adjustScore', { seat: 2, delta: 10 });
  ok(e.s.winner === 0, 'a change that leaves the leader alone keeps the chosen winner');

  start([700, 700, 100]);
  go('tiebreak');
  e.host('tbSet', { seat: 0, value: 1 });
  e.host('adjustScore', { seat: 2, delta: 10 });
  ok(e.s.tb.answers[0] === 1, 'tiebreaker answers survive an unrelated correction');
  e.host('setScore', { seat: 2, value: 700 });
  ok(e.s.screen.name === 'tiebreak' && e.s.tb.seats.join() === '0,1,2', 'tiebreaker follows a changed tie');
  e.host('setScore', { seat: 0, value: 800 });
  ok(e.s.screen.name === 'final' && e.s.tb === null && e.s.winner === null, 'a broken tie leaves the tiebreaker');
  go('winner');
  ok(e.s.winner === 0, 'new leader crowned after the broken tie');

  start([0, 0, 0]);
  e.host('adjustScore', { seat: 0, delta: 100 });
  e.host('toggleMute');
  e.host('toggleJoinQR');
  e.host('undo');
  ok(e.s.scores[0] === 0 && e.s.mute && e.s.showJoinQR, 'undo keeps mute and the QR code as they are');
  e.host('adjustScore', { seat: 0, delta: 100 });
  e.host('buzzTest', { on: true });
  e.buzz(1);
  e.host('undo');
  ok(e.s.buzzTest && e.s.buzz.by === 1, 'undo keeps a running buzzer test');
  e.host('adjustScore', { seat: 0, delta: 100 });
  e.host('buzzTest', { on: false });
  e.host('undo');
  ok(!e.s.buzzTest && !e.s.buzz.open && e.s.buzz.by === null, 'undo does not restart a stopped buzzer test');

  go('board');
  e.host('openTile', { cat: 0, row: 0 });
  e.host('closeBuzzers');
  e.host('playVideo');
  e.host('undo');
  ok(e.s.question.videoShown && e.s.buzz.open, 'undo keeps the video on screen');
  e.host('cancelQuestion');

  // multi-part tile: 6 parts at 100 each on a 500 tile, so one part is free
  board.categories[1].tiles[4] = { ...board.categories[1].tiles[4], double: false, parts: ['a', 'b', 'c', 'd', 'e', 'f'], part_points: 100, value: 500 };
  board.categories[1].tiles[3] = { ...board.categories[1].tiles[3], double: false, parts: ['x', 'y'], part_points: 150, value: 300 };
  start([0, 0, 0]);
  go('board');
  e.host('openTile', { cat: 1, row: 4 });
  e.buzz(0);
  e.host('partial', { parts: [0, 1] });
  ok(e.s.scores[0] === 200 && e.s.buzz.lockedOut.includes(0) && e.s.buzz.open, 'two parts score 200 and the others can steal');
  ok(e.publicView('display').question.parts.found.length === 2 && e.publicView('display').question.parts.left === 300, 'TV shows the parts found and points left');
  ok(!e.publicView('buzz', 1).question.parts, 'phones get no parts');
  let threw = false;
  try { e.host('partial', { seat: 1, parts: [0] }); } catch (err) { threw = true; }
  ok(threw, 'a part already found cannot be claimed again');
  e.buzz(1);
  e.host('partial', { parts: [2, 3, 4, 5] });
  ok(e.s.scores[1] === 300 && !e.s.question && e.s.played['1-4'].by === 1, 'a steal of the rest is capped at what is left and ends the tile');
  e.host('undo');
  ok(e.s.scores[1] === 0 && e.s.question && e.s.question.attempts.length === 1, 'undo takes back a part award');
  e.host('correct');
  ok(e.s.scores[1] === 300 && !e.s.question, 'Correct on a part tile awards what is left');
  e.host('openTile', { cat: 1, row: 3 });
  e.buzz(2);
  e.host('partial', { parts: [1] });
  e.buzz(0);
  e.host('wrong');
  e.host('reveal');
  ok(e.s.scores[2] === 150 && e.s.scores[0] === 200 - 300 && e.s.played['1-3'].by === 2, 'a half-answered tile can still be revealed');
  e.host('backToBoard');

  // picture-first: the picture shows, the question and buzzers wait for Show question
  const pf = board.categories[2].tiles[0];
  Object.assign(pf, { image: 'questions/pf.jpg', image_timing: 'image_first' });
  Object.assign(board.categories[2].tiles[1], { image: 'questions/pf2.jpg', image_timing: 'image_first', double: true });
  start([0, 0, 0]);
  go('board');
  e.host('openTile', { cat: 2, row: 0 });
  let qv = e.publicView('display').question;
  ok(qv.image && qv.text === null && !e.s.buzz.open, 'picture first: picture only, buzzers closed');
  e.host('showQuestion');
  qv = e.publicView('display').question;
  ok(qv.text === pf.question && e.s.buzz.open, 'Show question adds the text and opens the buzzers');
  e.host('undo');
  ok(e.publicView('display').question.text === null && !e.s.buzz.open, 'undo hides the question again');
  e.host('reveal');
  ok(e.publicView('display').question.text === pf.question, 'revealing the answer also shows the question');
  e.host('backToBoard');
  e.host('openTile', { cat: 2, row: 1 });
  ok(e.s.question.splash && e.publicView('display').question.text === undefined, 'double + picture first: splash comes first');
  e.host('showQuestion');
  ok(!e.s.question.splash && e.publicView('display').question.text === null && !e.s.buzz.open, 'then the picture alone');
  e.host('showQuestion');
  ok(e.publicView('display').question.text && e.s.buzz.open, 'then the question, with buzzers open');

  // Round 2 order: lowest score first, ties by seat, fixed once a turn has started
  const r2seats = () => e.c.round2.map((x) => x.seat).join();
  const turnSeats = () => e.s.r2.map((t) => t.seat).join();
  const fileOrder = board.round2.map((x) => x.seat).join();
  start([900, 100, 100]);
  go('r1standings');
  ok(r2seats() === fileOrder, 'Round 1: Round 2 keeps the content order');
  e.host('next');
  ok(e.s.screen.name === 'r2intro' && r2seats() === '1,2,0' && turnSeats() === '1,2,0', 'entering Round 2 sorts the turns lowest score first, ties by seat');
  ok(e.steps().filter((x) => x.name === 'r2turn').map((x) => x.label).join() === [1, 2, 0].map((i) => `Round 2 turn: ${board.contestants[i].name}`).join(), 'turn screens are listed in play order');
  e.applyContent(board);
  ok(r2seats() === '1,2,0' && turnSeats() === '1,2,0', 'reloading content keeps the play order');
  e.host('undo');
  ok(e.s.screen.name === 'r1standings' && r2seats() === fileOrder && turnSeats() === fileOrder, 'undo puts the old order back in step');
  e.host('next');
  e.host('next');
  e.host('r2Picture');
  e.host('back');
  e.host('back');
  e.host('setScore', { seat: 0, value: 0 });
  e.host('next');
  ok(r2seats() === '1,2,0', 'the order does not change once a turn has started');
  fs.rmSync(dir, { recursive: true, force: true });
}

// A phone on the Wi-Fi must not be able to open the TV view. Needs a network address to test from.
async function displayAuthChecks() {
  const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal);
  if (!lan) { console.log('  (no network address: TV key checks skipped)'); return; }
  const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'));
  const first = (role, key) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${lan.address}:${PORT}/ws?role=${role}${key ? `&key=${key}` : ''}`);
    const t = setTimeout(() => { ws.terminate(); reject(new Error(`no reply from ${lan.address}`)); }, 3000);
    ws.once('message', (d) => { clearTimeout(t); ws.close(); resolve(JSON.parse(d)); });
    ws.once('error', (err) => { clearTimeout(t); reject(err); });
  });
  const refused = (m) => m.type === 'auth' && m.ok === false;
  ok(refused(await first('display')), 'TV view refused over the network without a key');
  ok(refused(await first('display', 'wrong')), 'TV view refused with a wrong key');
  ok((await first('display', cfg.displayKey)).type === 'state', 'TV key opens the TV view');
  ok((await first('display', cfg.hostKey)).type === 'state', 'host key opens the TV view');
  ok(refused(await first('host', cfg.displayKey)), 'TV key gives no host controls');
  ok((await first('buzz')).type === 'state', 'phones need no key');
}

async function main() {
  console.log(`Self test · data in ${DATA} · port ${PORT}`);
  await startServer();
  let host = await client('host');
  let display = await client('display');
  let ps = await phones();
  await sleep(50);

  const content = JSON.parse(fs.readFileSync(path.join(DATA, 'shows', SHOW, 'content.json'), 'utf8'));
  const hv = () => host.state;
  const nCats = content.categories.length;
  const nTiles = content.categories.reduce((n, c) => n + c.tiles.length, 0);
  ok(hv().content.categories.length === nCats && hv().content.categories.every((c) => c.tiles.length === 5), `board is ${nCats}x5`);

  contentChecks(content);
  engineChecks(content);
  finalChecks(content);
  await displayAuthChecks();

  // ---- intro screens ----
  console.log('• Intro screens');
  const steps = hv().steps;
  const boardIdx = steps.findIndex((s) => s.name === 'board');
  for (let i = 0; i < boardIdx; i++) await act(host, 'next');
  ok(hv().state.screen.name === 'board', 'reached the board via Next');
  ok(display.state.board && display.state.board.length === nCats, 'display has board');
  ok(steps.map((s) => s.name).slice(0, 6).join() === 'title,contestants,contestants,contestants,join,categories', 'QR screen sits between contestants and categories');
  ok(!steps.some((s) => s.name === 'rules'), 'no rules screens on the TV');
  const back = await act(host, 'back', {}, false);
  ok(back.ok && hv().state.screen.name === 'categories', 'Back works');
  await act(host, 'goto', { name: 'categories', step: 0 });
  ok(display.state.categories.every((x) => x === null), 'categories start hidden');
  await act(host, 'next');
  ok(display.state.categories[0] === content.categories[0].name && display.state.categories[1] === null, 'one category per click');
  await act(host, 'goto', { name: 'board', step: 0 });

  // buzzers must be locked outside a question
  const early = next(ps[0], (m) => m.type === 'buzzResult');
  ps[0].ws.send(JSON.stringify({ type: 'buzz', seat: 0 }));
  ok(!(await early).ok, 'buzz rejected while locked');

  // buzzer test mode
  await act(host, 'buzzTest', { on: true });
  const tw = await raceBuzz(ps, [2, 0, 1]);
  ok(display.state.buzzTest && display.state.buzz.by === tw, 'test buzz shows on display');
  await act(host, 'buzzTest', { on: false });

  // ---- Round 1 ----
  console.log(`• Round 1: ${nTiles} tiles with simultaneous buzzes`);
  const scores = [0, 0, 0];
  let tileNo = 0;
  for (let ci = 0; ci < nCats; ci++) {
    for (let ri = 0; ri < 5; ri++) {
      const tile = content.categories[ci].tiles[ri];
      if (tile.double) { await doubleTile(host, display, ps, tile, ci, ri, scores); tileNo++; continue; }
      await act(host, 'openTile', { cat: ci, row: ri });
      ok(display.state.question && display.state.question.answer === null, 'answer hidden when question opens');
      if (tile.image && tile.image_timing === 'image_first') {
        ok(!!display.state.question.image && display.state.question.text === null, 'picture first: TV shows the picture without the question');
        ok(ps.every((p) => !JSON.stringify(p.state).includes(JSON.stringify(tile.question).slice(1, -1))), 'picture first: phones do not get the question yet');
        ok(!hv().state.buzz.open, 'picture first: buzzers wait for the question');
        await act(host, 'showQuestion');
        ok(display.state.question.text === tile.question, 'question appears after Show question');
      } else if (tile.image && tile.image_timing === 'together') {
        ok(!!display.state.question.image && display.state.question.text === tile.question, 'together: picture and question at once');
      } else if (tile.image) {
        ok(display.state.question.image === null, 'image hidden until host shows it');
        await act(host, 'showImage');
        ok(!!display.state.question.image, 'image shown after Show image');
      }
      ok(hv().state.buzz.open && display.state.buzz.open, 'buzzers open as soon as the tile is clicked');
      if (tile.audio) {
        await act(host, 'closeBuzzers');
        await act(host, 'playAudio');
        // display reports the audio ended -> buzzers re-open
        display.ws.send(JSON.stringify({ type: 'mediaEnded', kind: 'audio' }));
        await sleep(40);
        ok(hv().state.buzz.open, 'buzzers re-open after audio ends');
      }
      const order = [tileNo % 3, (tileNo + 1) % 3, (tileNo + 2) % 3];
      const pattern = tileNo % 4; // 0: correct first, 1: wrong then correct, 2: all wrong + reveal, 3: correct first
      let w = await raceBuzz(ps, order);
      ok(hv().state.buzz.by === w && display.state.buzz.by === w, 'winner shown on host + display');
      if (pattern === 1 || pattern === 2) {
        await act(host, 'wrong');
        scores[w] -= tile.value;
        ok(hv().state.buzz.lockedOut.includes(w) && hv().state.buzz.open, 'wrong: player locked out and buzzers reopen');
        const lockTry = next(ps[w], (m) => m.type === 'buzzResult');
        ps[w].ws.send(JSON.stringify({ type: 'buzz', seat: w }));
        ok(!(await lockTry).ok, 'locked-out player cannot buzz again');
        const rest = order.filter((x) => x !== w);
        const w2 = await raceBuzz(ps, rest);
        if (pattern === 1) {
          await act(host, 'correct');
          scores[w2] += tile.value;
        } else {
          await act(host, 'wrong'); scores[w2] -= tile.value;
          const w3 = await raceBuzz(ps, rest.filter((x) => x !== w2));
          await act(host, 'wrong'); scores[w3] -= tile.value;
          ok(!hv().state.buzz.open, 'everyone missed: buzzers stay closed');
          await act(host, 'reveal');
          ok(display.state.question.answer === tile.answer, 'answer on display after reveal');
          await act(host, 'backToBoard');
        }
      } else {
        await act(host, 'correct');
        scores[w] += tile.value;
      }
      if (tile.answer_image && pattern !== 2) {
        // a tile with an answer picture shows its answer screen even after a correct answer
        ok(display.state.question && display.state.question.answer === tile.answer && !!display.state.question.answerImage, 'answer picture shown after a correct answer');
        await act(host, 'backToBoard');
      }
      ok(!hv().state.question, 'back on the board');
      ok(JSON.stringify(hv().state.scores) === JSON.stringify(scores), `scores match after tile ${tileNo + 1}`);
      tileNo++;
    }
  }
  ok(Object.keys(hv().state.played).length === nTiles, `all ${nTiles} tiles played`);
  ok(display.state.board.every((c) => c.tiles.every((t) => t.played)), 'display shows all tiles played');

  // manual award + undo
  await act(host, 'adjustScore', { seat: 0, delta: 50 });
  await act(host, 'undo');
  ok(hv().state.scores[0] === scores[0], 'undo restores score');

  await act(host, 'next'); // r1standings
  await act(host, 'next'); // r2intro
  // Round 2 plays from the lowest Round 1 score to the highest (ties by seat)
  const r2run = hv().content.round2;
  const playOrder = r2run.map((e) => e.seat);
  const expectOrder = content.round2.map((e) => (typeof e.for_contestant === 'number' ? e.for_contestant - 1 : content.contestants.findIndex((c) => c.name === e.for_contestant)))
    .sort((a, b) => scores[a] - scores[b] || a - b);
  ok(playOrder.join() === expectOrder.join(), `Round 2 order is lowest score first (${playOrder.map((s) => scores[s]).join(' → ')})`);
  ok(hv().steps.filter((x) => x.name === 'r2turn').map((x) => x.label).join() === r2run.map((e) => `Round 2 turn: ${content.contestants[e.seat].name}`).join(), 'turn screens follow the play order');

  // ---- wagers from the phones ----
  const submit = async (p, msg) => {
    const reply = next(p, (m) => m.type === 'submitResult');
    p.ws.send(JSON.stringify(msg));
    const r = await reply;
    await sleep(20);
    return r;
  };
  await act(host, 'setWagerFloor', { amount: 700 });
  ok(ps[0].state.me.wager.max === Math.max(scores[0], 700), 'phone wager limit follows the host minimum');
  for (let k = 0; k < 3; k++) {
    const seat = r2run[k].seat;
    ok(!(await submit(ps[seat], { type: 'wager', turn: k, amount: Math.max(scores[seat], 700) + 1 })).ok, 'over-limit wager rejected');
    ok(!(await submit(ps[(seat + 1) % 3], { type: 'wager', turn: k, amount: 1 })).ok, 'cannot wager for someone else');
    ok((await submit(ps[seat], { type: 'wager', turn: k, amount: 700 })).ok, 'everyone can wager the minimum');
  }
  ok(hv().state.r2.every((t) => t.wager === 700), 'host sees all wagers');
  ok(display.state.r2.turns.every((t) => t.wagered && t.wager === null), 'TV shows wagers locked but not the amounts');
  await act(host, 'undo'); // undoes the minimum change, not the phone wagers
  ok(hv().state.r2.every((t) => t.wager !== null), 'undo keeps phone wagers');
  await act(host, 'setWagerFloor', { amount: 500 });
  await act(host, 'next'); // r2turn 0
  ok(hv().state.screen.name === 'r2turn', 'on Round 2 turn');

  // ---- Round 2 ----
  console.log('• Round 2 + restart mid-turn');
  const r2 = r2run;
  const seatOf = (e) => e.seat;
  // turn 1: wager, hint, then restart the server mid-turn
  let s0 = seatOf(r2[0]);
  const tooMuch = await act(host, 'r2Wager', { amount: Math.max(scores[s0], 500) + 1 }, false);
  ok(!tooMuch.ok, 'wager above score rejected');
  const w1 = 300;
  await act(host, 'r2Wager', { amount: w1 });
  ok(display.state.r2.turns[0].image === null && display.state.r2.turns[0].hints.length === 0, 'TV hides picture and hints before the host reveals them');
  await act(host, 'r2Picture');
  ok(!!display.state.r2.turns[0].image, 'TV shows the mystery picture');
  await act(host, 'r2Hint');
  ok(display.state.r2.turns[0].hints.join() === r2[0].hints.slice(0, 1).join(), 'first hint appears on the TV');
  ok(ps.every((p) => !p.state.r2.turns[0].image && p.state.r2.turns[0].hints.length === 0), 'phones get no picture or hints');
  ok(!(await submit(ps[s0], { type: 'wager', turn: 0, amount: 0 })).ok, 'wager locked once the turn starts');
  await act(host, 'r2Wrong');
  await act(host, 'r2Hint');
  const before = JSON.stringify(hv().state);
  const undoBefore = hv().undo.count;
  host.ws.close(); display.ws.close(); ps.forEach((p) => p.ws.close());
  await stopServer();
  await startServer({ crash: true });
  host = await client('host');
  display = await client('display');
  ps = await phones();
  await sleep(50);
  ok(JSON.stringify(hv().state) === before, 'state identical after a crash restart');
  ok(hv().undo.count === undoBefore, 'undo history survives a crash restart');
  await act(host, 'r2Correct');
  const hidden = () => display.state.r2.turns.every((t) => t.revealed || (t.wager === null && t.delta === null));
  ok(hv().state.scores[s0] === scores[s0], 'score does not move before the wager reveal');
  ok(display.state.r2.turns[0].answer === r2[0].answer, 'display shows the name after the turn');
  ok(hidden(), 'TV never gets the wager amount on the question screen');
  await act(host, 'next');

  // turn 2: three wrong guesses = lose
  const s1 = seatOf(r2[1]);
  const w2 = 200;
  await act(host, 'r2Wager', { amount: w2 });
  for (let k = 0; k < 3; k++) { await act(host, 'r2Hint'); await act(host, 'r2Wrong'); }
  ok(hv().state.r2[1].result === 'lose' && hv().state.r2[1].delta === -w2 && hv().state.scores[s1] === scores[s1], 'three wrong guesses lose the wager (held back)');
  ok(hidden(), 'lost wager also hidden');
  await act(host, 'next');

  // turn 3: all-in, correct on first hint
  const s2 = seatOf(r2[2]);
  const w3 = Math.max(500, scores[s2]);
  await act(host, 'r2Wager', { amount: w3 });
  await act(host, 'r2Hint');
  await act(host, 'r2Correct');
  ok(JSON.stringify(hv().state.scores) === JSON.stringify(scores), 'scores unchanged after all three turns');
  await act(host, 'next'); // wager reveal
  ok(hv().state.screen.name === 'r2reveal' && hidden(), 'wager reveal starts with everything face down');
  ok(!(await act(host, 'next', {}, false)).ok, 'final standings locked until every wager is revealed');
  const reveal = async (turn, seat, delta) => {
    await act(host, 'r2Spot', { turn });
    ok(display.state.r2.spot === turn && display.state.r2.turns[turn].wager === null, 'spotlight does not show the amount yet');
    await act(host, 'r2Reveal', { turn });
    scores[seat] += delta;
    ok(display.state.r2.turns[turn].wager === Math.abs(delta) && display.state.contestants[seat].score === scores[seat] && hidden(), 'one wager revealed and applied');
  };
  await reveal(2, s2, w3);
  await reveal(0, s0, w1);
  ok(!(await act(host, 'r2Reveal', { turn: 0 }, false)).ok, 'cannot apply a wager twice');
  await act(host, 'undo');
  scores[s0] -= w1;
  ok(hv().state.scores[s0] === scores[s0] && !hv().state.r2[0].revealed, 'undo takes a reveal back');
  await reveal(1, s1, -w2);
  await reveal(0, s0, w1);
  ok(JSON.stringify(hv().state.scores) === JSON.stringify(scores), 'scores match after the reveal');
  await act(host, 'next'); // final

  // ---- finale (force a tie to exercise the tiebreaker) ----
  console.log('• Finale + tiebreaker');
  await act(host, 'setScore', { seat: 0, value: 1000 });
  await act(host, 'setScore', { seat: 1, value: 1000 });
  await act(host, 'setScore', { seat: 2, value: 400 });
  ok(hv().steps.some((s) => s.name === 'tiebreak'), 'tiebreak step appears on a tie');
  await act(host, 'next');
  ok(hv().state.screen.name === 'tiebreak', 'on tiebreaker');
  const answer = Number(content.tiebreakers[0].answer);
  ok(!(await submit(ps[2], { type: 'guess', value: answer })).ok, 'non-tied player cannot answer the tiebreaker');
  ok(ps[0].state.me.tb.eligible && !ps[2].state.me.tb.eligible, 'only tied phones get the answer box');
  // dead heat first
  await submit(ps[0], { type: 'guess', value: answer - 5 });
  await submit(ps[1], { type: 'guess', value: answer + 5 });
  ok(display.state.tb.guesses === null && display.state.tb.submitted.length === 2 && ps[1].state.me.tb.value === answer + 5, 'guesses stay secret until revealed');
  await act(host, 'reveal');
  ok(hv().state.winner === null && hv().state.tb.closest.length === 2, 'equal distance is a dead heat');
  await act(host, 'tbNext');
  const answer2 = Number(content.tiebreakers[1].answer);
  await submit(ps[0], { type: 'guess', value: answer2 + 40 });
  await submit(ps[1], { type: 'guess', value: answer2 - 3 });
  await act(host, 'reveal');
  const tbw = 1;
  ok(hv().state.winner === tbw && display.state.tb.winnerSeat === tbw, 'closest guess wins the tiebreaker');
  ok(!(await submit(ps[0], { type: 'guess', value: answer2 })).ok, 'answers closed after reveal');
  await act(host, 'next'); // winner
  ok(display.state.screen.name === 'winner' && display.state.winner === tbw, 'display crowns the winner');
  ok(!hv().steps.some((s) => s.name === 'prize'), 'no prize screens');
  const last = await act(host, 'next', {}, false);
  ok(!last.ok, 'winner screen is the last one');

  // ---- leak check on everything the display and phones ever received ----
  console.log('• Leak check');
  const secrets = [];
  content.categories.forEach((c) => c.tiles.forEach((t) => { if (t.host_note) secrets.push(t.host_note); }));
  r2.forEach((e) => { e.hints.forEach((h) => secrets.push(h)); if (e.host_note) secrets.push(e.host_note); });
  content.tiebreakers.forEach((t) => { if (t.host_note) secrets.push(t.host_note); });
  const answers = [];
  content.categories.forEach((c) => c.tiles.forEach((t) => answers.push(t.answer)));
  const r2answers = r2.map((e) => e.answer);
  const publicMsgs = [display, ...ps].flatMap((c) => c.msgs);
  let leaks = 0;
  // (messages from before the restart were collected by the old clients; check those too)
  for (const m of [...publicMsgs, ...allOldMsgs]) {
    // hints the host has revealed may appear on the TV; remove exactly those before checking
    let s = JSON.stringify(m);
    if (m.type === 'state' && m.view.presence && m.view.r2) {  // presence = TV view
      m.view.r2.turns.forEach((t) => (t.hints || []).forEach((h) => { s = s.split(JSON.stringify(h).slice(1, -1)).join(''); }));
      ok(m.view.r2.turns.every((t) => (t.hints || []).length <= t.hintsShown), 'never more hints than revealed');
    }
    for (const sec of secrets) if (sec.length > 3 && s.includes(JSON.stringify(sec).slice(1, -1))) { leaks++; console.log('    leak:', sec); }
    if (m.type === 'state') {
      const v = m.view;
      // remove the legitimately revealed answer, then no other answer text may remain
      const rest = v.question && v.question.revealed && v.question.answer ? s.split(JSON.stringify(v.question.answer).slice(1, -1)).join('') : s;
      for (const a of answers) {
        if (a.length < 4) continue;
        if (content.contestants.some((c) => c.name === a)) continue;  // a player's name is always on screen
        if (rest.includes(JSON.stringify(a).slice(1, -1))) { leaks++; console.log('    answer leak:', a); }
      }
      for (const [k, a] of r2answers.entries()) {
        if (s.includes(a) && !(v.r2 && v.r2.turns[k].result)) { leaks++; console.log('    r2 answer leak:', a); }
      }
      if (v.tb && !v.tb.revealed && (v.tb.answer !== null || v.tb.guesses !== null)) leaks++;
    }
  }
  ok(leaks === 0, `display/phones never received secrets (${publicMsgs.length + allOldMsgs.length} messages checked)`);
  ok(publicMsgs.every((m) => m.type !== 'state' || !m.view.content), 'public views never include raw content');
  ok([...publicMsgs, ...allOldMsgs].every((m) => m.type !== 'state' || !(m.view.board && JSON.stringify(m.view.board).includes('double'))), 'no board message ever marks the double tile');
  ok(ps.every((p) => p.msgs.every((m) => !/"double":|"multiplier"|"splash"/.test(JSON.stringify(m)))), 'phones never hear about double points');

  // ---- library: shows + runs ----
  console.log('• Shows & runs library');
  const runs1 = await api('GET', '/api/host/runs');
  const firstRun = runs1.body.current;
  const dup = await api('POST', `/api/shows/${SHOW}/duplicate`.replace('/api/', '/api/host/'), { name: 'Second Board' });
  ok(dup.status === 200 && dup.body.id === 'second-board', 'duplicate show');
  const txt = await api('GET', `/api/host/shows/${dup.body.id}/content`);
  const raw = JSON.parse(txt.body.text);
  raw.categories[0].name = 'Brand New Category';
  raw.categories = raw.categories.slice(0, 4);
  const bad = await api('PUT', `/api/host/shows/${dup.body.id}/content`, { text: '{ not json' });
  ok(bad.status === 400, 'invalid JSON rejected by the editor');
  const good = await api('PUT', `/api/host/shows/${dup.body.id}/content`, { text: JSON.stringify(raw, null, 2) });
  ok(good.status === 200, 'edited content saved');
  const newRun = await api('POST', '/api/host/runs', { showId: dup.body.id, name: 'Second night' });
  ok(newRun.status === 200, 'start run on second show');
  await sleep(50);
  ok(hv().content.categories.length === 4 && hv().content.categories[0].name === 'Brand New Category', 'new run uses the new board');
  ok(hv().state.screen.name === 'title' && hv().state.scores.every((x) => x === 0), 'new run starts fresh');
  ok(hv().settings.round2_wager_floor === 500, 'minimum wager default applies to a new run');
  ok(display.state.runId === newRun.body.id, 'display switched to the new run');
  const back1 = await api('POST', `/api/host/runs/${firstRun}/resume`);
  await sleep(50);
  ok(back1.status === 200 && hv().run.id === firstRun && hv().state.screen.name === 'winner', 'resume the first run exactly');
  const rep = await api('POST', `/api/host/runs/${firstRun}/replay`, {});
  await sleep(50);
  ok(rep.status === 200 && hv().run.id !== firstRun && hv().content.categories.length === nCats && hv().state.screen.name === 'title', 'replay starts a fresh run with the same board');
  const runs2 = await api('GET', '/api/host/runs');
  ok(runs2.body.runs.length === 3, 'three runs saved');
  const del = await api('DELETE', `/api/host/runs/${rep.body.id}`);
  ok(del.status === 400, 'cannot delete the loaded run');

  // restarting after a show has ended opens a fresh game and keeps the finished one
  await api('POST', `/api/host/runs/${firstRun}/resume`);
  host.ws.close(); display.ws.close(); ps.forEach((p) => p.ws.close());
  await stopServer();
  await startServer();
  const after = await api('GET', '/api/host/runs');
  const fresh = after.body.runs.find((r) => r.id === after.body.current);
  ok(after.body.current !== firstRun && fresh && fresh.screen === 'title' && fresh.tilesPlayed === 0, 'restart after a finished show opens a new game');
  ok(after.body.runs.some((r) => r.id === firstRun && r.screen === 'winner'), 'finished run is still saved');

  // a normal restart mid-game also opens a new run at the title screen, and keeps the old one
  host = await client('host');
  await act(host, 'next');
  await act(host, 'next');
  const midRun = hv().run.id;
  host.ws.close();
  await stopServer();
  await startServer();
  const after2 = await api('GET', '/api/host/runs');
  const fresh2 = after2.body.runs.find((r) => r.id === after2.body.current);
  ok(after2.body.current !== midRun && fresh2 && fresh2.screen === 'title', 'restart mid-game opens a new run at the title screen');
  ok(after2.body.runs.some((r) => r.id === midRun && r.screen !== 'title'), 'the mid-game run is still saved to resume');
  // restarting again before anything is played replaces the empty run instead of piling them up
  await stopServer();
  await startServer();
  const after3 = await api('GET', '/api/host/runs');
  ok(after3.body.runs.length === after2.body.runs.length && after3.body.current !== after2.body.current && !after3.body.runs.some((r) => r.id === after2.body.current), 'an untouched run is replaced, not kept');
  await stopServer();
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(`\n${failures ? '✗' : '✓'} ${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

// Keep the messages received by clients that get replaced during the restart.
const allOldMsgs = [];
const origClose = WebSocket.prototype.close;
WebSocket.prototype.close = function (...a) { if (this.__c) allOldMsgs.push(...this.__c.msgs); return origClose.apply(this, a); };
const origClient = client;
// eslint-disable-next-line no-func-assign
client = async function (role) { const c = await origClient(role); if (role !== 'host') c.ws.__c = c; return c; };

main().catch(async (e) => {
  console.error('\nTEST CRASHED:', e);
  try { await stopServer(); } catch (_) { /* ignore */ }
  process.exit(1);
});
