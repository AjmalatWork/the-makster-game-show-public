/* Host control panel. Sees everything: answers, notes, hints. */
(function () {
  'use strict';
  const { esc, fmtScore } = window.Makster;
  const $ = (s, el = document) => el.querySelector(s);

  // ---------- host key (only needed when not on the laptop itself) ----------
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  };
  const urlKey = new URLSearchParams(location.search).get('key');
  if (urlKey) ls.set('makster.hostKey', urlKey);
  const KEY = urlKey || ls.get('makster.hostKey') || '';

  let V = null;               // host view
  let presence = { seats: [], displays: 0 };
  let info = null;
  let scoreStep = Number(ls.get('makster.scoreStep')) || 100;
  let peekHints = false;
  let actionSeq = 0;

  const conn = window.Makster.connect('host', {
    onOpen() { $('#conn').classList.add('on'); },
    onClose() { $('#conn').classList.remove('on'); },
    onMessage(m) {
      if (m.type === 'auth' && !m.ok) { $('#authGate').classList.remove('hidden'); return; }
      if (m.type === 'state') {
        const prevRun = V && V.run.id;
        V = m.view;
        if (m.view.presence) presence = m.view.presence;
        if (prevRun && prevRun !== V.run.id) toast(`Loaded run: ${V.run.name}`);
        render();
      } else if (m.type === 'presence') { presence = m.presence; renderScores(); renderBuzzers(); }
      else if (m.type === 'ack' && !m.ok) toast(m.error, 'err');
    }
  }, KEY ? { key: KEY } : {});

  $('#keyBtn').addEventListener('click', () => {
    const k = $('#keyInput').value.trim();
    if (k) { ls.set('makster.hostKey', k); location.search = `?key=${encodeURIComponent(k)}`; }
  });

  function act(action, payload) {
    if (!conn.send({ type: 'action', id: ++actionSeq, action, payload: payload || {} })) toast('Not connected to the server.', 'err');
  }

  async function api(method, url, body) {
    const r = await fetch(`/api/host${url}`, { method, headers: { 'content-type': 'application/json', 'x-host-key': KEY }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(j.error || (j.errors || []).join('\n') || r.statusText);
      e.data = j;
      throw e;
    }
    return j;
  }

  function toast(msg, kind) {
    const t = document.createElement('div');
    t.className = `toast ${kind || ''}`;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), kind === 'err' ? 5000 : 3000);
  }

  // In-page replacement for the browser's confirm and prompt popups. Browser security extensions can
  // block or flag pages that open native popups, so the host panel never uses them.
  // Resolves to true (confirm) or the typed text (with input), or null when cancelled.
  function ask(message, opts = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'ask';
      wrap.innerHTML = `<div class="ask-card" role="dialog" aria-modal="true"><div class="ask-msg">${esc(message)}</div>
        ${opts.input ? `<input class="ask-in" type="${opts.number ? 'number' : 'text'}" autocomplete="off">` : ''}
        <div class="row ask-btns"><button class="btn ghost" data-ask="no">Cancel</button><button class="btn ${opts.danger ? 'bad' : 'primary'}" data-ask="yes">${esc(opts.ok || 'OK')}</button></div></div>`;
      const input = wrap.querySelector('.ask-in');
      if (input) input.value = opts.value === undefined || opts.value === null ? '' : opts.value;
      const done = (v) => { wrap.remove(); window.removeEventListener('keydown', key, true); resolve(v); };
      const yes = () => done(input ? input.value : true);
      // keep the show's keyboard shortcuts away while the dialog is open (typing still works)
      const key = (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); done(null); } else if (e.key === 'Enter') { e.preventDefault(); yes(); }
      };
      window.addEventListener('keydown', key, true);
      wrap.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target === wrap || e.target.dataset.ask === 'no') done(null);
        else if (e.target.dataset.ask === 'yes') yes();
      });
      document.body.appendChild(wrap);
      (input || wrap.querySelector('[data-ask="yes"]')).focus();
      if (input) input.select();
    });
  }

  // Replace innerHTML but keep a focused input's value/caret.
  function setHtml(el, html) {
    if (el.__html === html) return;
    const a = document.activeElement;
    let keep = null;
    if (a && el.contains(a) && a.id && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) keep = { id: a.id, v: a.value, s: a.selectionStart, e: a.selectionEnd };
    el.innerHTML = html;
    el.__html = html;
    if (keep) {
      const n = document.getElementById(keep.id);
      if (n) { n.value = keep.v; n.focus(); try { n.setSelectionRange(keep.s, keep.e); } catch (e) { /* number inputs */ } }
    }
  }

  const cname = (i) => (V && V.content.contestants[i] ? V.content.contestants[i].name : `#${i + 1}`);
  const murl = (p) => (!p ? null : /^(https?:)?\/\//.test(p) || p.startsWith('/') ? p : V.mediaBase + p.split('/').map(encodeURIComponent).join('/') + (V.mediaVersions && V.mediaVersions[p] ? `?v=${V.mediaVersions[p]}` : ''));
  const btn = (act, label, cls = '', args, extra = '') => `<button class="btn ${cls}" data-act="${act}" ${args ? `data-args='${esc(JSON.stringify(args))}'` : ''} ${extra}>${label}</button>`;

  function stepIdx() {
    const s = V.state.screen;
    let i = V.steps.findIndex((x) => x.name === s.name && x.step === s.step);
    if (i < 0) i = V.steps.findIndex((x) => x.name === s.name);
    return i;
  }

  // ---------- render ----------
  function render() {
    if (!V) return;
    document.title = `Host · ${V.content.show.name}`;
    $('#showName').textContent = V.content.show.name;
    $('#runName').textContent = `${V.run.name}${V.run.status === 'finished' ? ' (finished)' : ''}`;
    $('#btnUndo').innerHTML = V.undo.count ? `↶ Undo <span class="muted">(${esc(V.undo.label)})</span>` : '↶ Undo';
    $('#btnUndo').disabled = !V.undo.count;
    $('#btnMute').textContent = V.state.mute ? '🔇 Muted' : '🔊 Sound on';
    $('#btnMute').classList.toggle('bad', V.state.mute);
    renderNav();
    renderCtx();
    renderScores();
    renderBuzzers();
    renderJoin();
  }

  function renderNav() {
    const i = stepIdx();
    const prev = V.steps[i - 1];
    const next = V.steps[i + 1];
    const q = V.state.question;
    $('#backLbl').textContent = prev ? prev.label : '—';
    $('#nextLbl').textContent = next ? next.label : 'End of show';
    $('#btnBack').disabled = !prev || !!q;
    $('#btnNext').disabled = !next || !!q;
    $('#nowLbl').textContent = q ? `Question: ${V.content.categories[q.cat].name} · ${V.content.categories[q.cat].tiles[q.row].value}${q.double ? ' · Double points' : ''}` : (V.steps[i] ? V.steps[i].label : V.state.screen.name);
    const sel = $('#jump');
    const opts = V.steps.map((s, k) => `<option value="${k}" ${k === i ? 'selected' : ''}>${k + 1}. ${esc(s.label)}</option>`).join('');
    if (sel.__opts !== opts) { sel.innerHTML = opts; sel.__opts = opts; }
    sel.value = String(i);
    sel.disabled = !!q;
  }

  function renderCtx() {
    const s = V.state;
    const ctx = $('#ctx');
    if (s.question) return setHtml(ctx, questionPanel());
    const n = s.screen.name;
    if (n === 'board') return setHtml(ctx, boardPanel());
    if (n === 'r2turn') return setHtml(ctx, r2Panel());
    if (n === 'r2intro') return setHtml(ctx, r2IntroPanel());
    if (n === 'r2final') return setHtml(ctx, fqPanel());
    if (n === 'r2reveal') return setHtml(ctx, r2RevealPanel());
    if (n === 'tiebreak') return setHtml(ctx, tbPanel());
    setHtml(ctx, infoPanel());
  }

  function buzzBlock() {
    const b = V.state.buzz;
    let html;
    if (b.by !== null) {
      const order = b.order.slice(1).map((o) => `${esc(cname(o.seat))} +${(o.ms / 1000).toFixed(2)}s`).join(' · ');
      html = `<div class="buzzstate buzzed">🔔 ${esc(cname(b.by))} ${b.manual ? '(awarded by host)' : 'buzzed first'}${order ? `<div class="order">then: ${order}</div>` : ''}</div>`;
    } else if (b.open) {
      html = '<div class="buzzstate open">Buzzers open · waiting for a buzz…</div>';
    } else {
      html = '<div class="buzzstate locked">Buzzers locked</div>';
    }
    const locked = b.lockedOut.length ? `<div class="muted" style="margin-bottom:8px">Locked out: ${b.lockedOut.map(cname).map(esc).join(', ')}</div>` : '';
    // double points: once somebody has the buzz, nobody else can get it
    const taken = !!(V.state.question && V.state.question.double && b.by !== null);
    const q0 = V.state.question;
    const multi = !!(q0 && V.content.categories[q0.cat].tiles[q0.row].parts);
    const award = V.content.contestants.map((c, i) => btn('awardBuzz', `Give buzz to ${esc(c.name)}`, 'small', { seat: i }, (taken || (b.eligible && !b.eligible.includes(i))) ? 'disabled' : '')).join('');
    return `${html}${locked}
      <div class="row stretch">${b.open ? btn('closeBuzzers', 'Close buzzers <kbd>B</kbd>', 'big') : btn('openBuzzers', 'Open buzzers <kbd>B</kbd>', 'big teal', null, (b.by !== null || V.remaining.length === 0) ? 'disabled' : '')}</div>
      <div class="row stretch" style="margin-top:10px">${btn('correct', multi ? '✓ All of it <kbd>C</kbd>' : '✓ Correct <kbd>C</kbd>', 'big good', null, b.by === null ? 'disabled' : '')}${btn('wrong', '✗ Wrong <kbd>W</kbd>', 'big bad', null, b.by === null ? 'disabled' : '')}</div>
      <details style="margin-top:10px"><summary class="muted">Phone not working? Award the buzz manually · Clear an accidental buzz</summary><div class="row" style="margin-top:8px">${award}${btn('clearBuzz', 'Clear buzz', 'small', null, (b.by === null || taken) ? 'disabled' : '')}</div></details>`;
  }

  // Ticked parts survive re-renders until the next attempt on the same question.
  const ticked = { sig: '', set: new Set() };
  function partsBlock(q, t, points, done) {
    const sig = `${q.key}:${q.attempts.length}:${V.state.buzz.by}`;
    if (ticked.sig !== sig) { ticked.sig = sig; ticked.set = new Set(); }
    const claimed = q.claimed || {};
    const per = Math.round(t.part_points * (q.double ? q.multiplier : 1));
    const won = q.attempts.reduce((n, a) => n + (a.correct ? a.delta : 0), 0);
    const left = Math.max(0, points - won);
    const by = V.state.buzz.by;
    const can = !done && by !== null;
    const rows = t.parts.map((p, i) => (claimed[i] !== undefined
      ? `<div class="part got">✓ ${esc(p)} <span class="muted">· ${esc(cname(claimed[i]))}</span></div>`
      : `<label class="part"><input type="checkbox" data-part="${i}" ${ticked.set.has(i) ? 'checked' : ''} ${can ? '' : 'disabled'}> ${esc(p)}</label>`)).join('');
    const n = ticked.set.size;
    return `<div class="parts"><div class="tiny">${t.parts.length} parts · ${per} each · ${left} left${can ? '' : ' · tick parts once someone buzzes'}</div>${rows}
      ${can ? `<div class="row" style="margin-top:8px">${btn('awardParts', n ? `Award ${n} part${n === 1 ? '' : 's'} to ${esc(cname(by))} (+${Math.min(n * per, left)})` : 'Tick the parts they got', 'good', null, n ? '' : 'disabled')}</div>` : ''}</div>`;
  }

  function questionPanel() {
    const q = V.state.question;
    const cat = V.content.categories[q.cat];
    const t = cat.tiles[q.row];
    const done = !!(q.result || q.revealed);
    const media = [];
    if (t.image) media.push(btn('showImage', q.imageShown ? '🖼 Hide image' : '🖼 Show image <kbd>M</kbd>', q.imageShown ? 'on' : 'primary'));
    if (t.audio) media.push(btn('playAudio', q.audioPlays ? '🔊 Replay audio <kbd>A</kbd>' : '🔊 Play audio <kbd>A</kbd>', q.audioPlays ? '' : 'primary'));
    if (t.video) media.push(btn('playVideo', q.videoShown ? '🎬 Replay video' : '🎬 Play video <kbd>M</kbd>', q.videoShown ? '' : 'primary'));
    if (t.audio || t.video) media.push(btn('stopMedia', '■ Stop'));
    const attempts = q.attempts.map((a) => `<span class="tag ${a.correct ? 'good' : 'bad'}">${esc(cname(a.seat))} ${a.parts ? `${a.parts.length} part${a.parts.length === 1 ? '' : 's'}` : a.correct ? '✓' : '✗'} ${a.delta > 0 ? '+' : a.delta < 0 ? '−' : '±'}${Math.abs(a.delta)}</span>`).join('');
    const points = Math.round(t.value * (q.double ? q.multiplier : 1));
    const status = q.result ? (q.result.correct ? (t.parts ? '<div class="result win">All points won</div>' : `<div class="result win">${esc(cname(q.result.seat))} got it · +${points}</div>`) : `<div class="result lose">${esc(cname(q.result.seat))} missed it · −${points} · no steal</div>`) : q.revealed ? '<div class="result lose">Answer revealed</div>' : '';
    const dblNote = q.double ? `<div class="note dblnote"><b>★ Double points tile (×${q.multiplier}).</b> Only the first player to buzz may answer. Correct +${points}, wrong −${points}. If nobody buzzes, reveal the answer: no points change.</div>` : '';
    return `<div class="ctx-title">${esc(cat.name)} · ${t.value}${q.double ? ' <span class="dbl">×' + q.multiplier + '</span>' : ''}</div>
      ${dblNote}
      ${q.splash ? `<div class="section row stretch">${btn('showQuestion', 'Show question on TV ▶ <kbd>Space</kbd>', 'primary big')}${btn('cancelQuestion', 'Cancel (tile stays open)', 'ghost small')}</div><div class="muted" style="margin-bottom:10px">The TV shows the Double Points splash. The buzzers open when you show the question.</div>` : ''}
      ${q.textHidden && !q.splash && !done ? `<div class="section row stretch">${btn('showQuestion', 'Show question on TV ▶ <kbd>Space</kbd>', 'primary big')}</div><div class="muted" style="margin-bottom:10px">Picture first: the TV shows only the picture. The buzzers open when you show the question.</div>` : ''}
      <div class="qtext">${esc(t.question)}</div>
      <div class="answer-box"><div class="tiny">Answer (host only)</div><div class="ans">${esc(t.answer)}</div>${t.answer_image ? `<div style="margin-top:6px"><img class="thumb" src="${esc(murl(t.answer_image))}"></div>` : ''}</div>
      ${t.host_note ? `<div class="note">📝 ${esc(t.host_note)}</div>` : ''}
      ${t.parts && !q.splash ? partsBlock(q, t, points, done) : ''}
      ${media.length && !q.splash ? `<div class="row" style="margin-bottom:6px">${media.join('')}${t.image ? `<img class="thumb" src="${esc(murl(t.image))}">` : ''}</div>${(t.audio || t.video) && V.settings.auto_open_buzzers_after_media ? '<div class="muted" style="font-size:13px">If the buzzers are closed, they re-open when the audio/video finishes.</div>' : ''}` : ''}
      ${q.splash ? '' : `<div class="section">${status}${done ? '' : buzzBlock()}
        ${attempts ? `<div class="attempts">${attempts}</div>` : ''}</div>
      <div class="section row stretch">
        ${q.revealed ? '' : btn('reveal', 'Reveal answer <kbd>R</kbd>', 'warn')}
        ${btn('backToBoard', 'Back to board <kbd>Esc</kbd>', done ? 'primary big' : '')}
        ${done ? '' : btn('cancelQuestion', 'Cancel (tile stays open)', 'ghost small')}
      </div>`}`;
  }

  function boardPanel() {
    const cats = V.content.categories;
    const rows = Math.max(...cats.map((c) => c.tiles.length));
    let cells = '';
    let left = 0;
    let total = 0;
    cats.forEach((c, ci) => { cells += `<div class="mhead" style="grid-column:${ci + 1};grid-row:1">${esc(c.name)}</div>`; });
    cats.forEach((c, ci) => c.tiles.forEach((t, ri) => {
      total++;
      const p = V.state.played[`${ci}-${ri}`];
      if (!p) left++;
      const ic = `${t.image ? '🖼' : ''}${t.audio ? '🔊' : ''}${t.video ? '🎬' : ''}`;
      cells += `<button class="mtile ${p ? 'played' : ''}" style="grid-column:${ci + 1};grid-row:${ri + 2}" data-tile="${ci}-${ri}" title="${esc(t.question)}">${t.double ? `<span class="dbl" title="Double points tile (only you see this)">×${V.settings.double_multiplier}</span>` : ''}${t.value}${ic ? `<span class="ic">${ic}</span>` : ''}${p ? `<span class="who">${p.by !== null && p.by !== undefined ? esc(cname(p.by)) : 'no one'}</span>` : ''}</button>`;
    }));
    return `<div class="row" style="justify-content:space-between;margin-bottom:10px"><div class="ctx-title" style="margin:0">Round 1 board · click a tile to open it on the TV</div><div class="tag">${left} of ${total} tiles left</div></div>
      <div class="mboard" style="grid-template-columns:repeat(${cats.length},1fr)">${cells}</div>
      ${cats.some((c) => c.tiles.some((t) => t.double)) ? '' : '<div class="note" style="margin-top:12px">⚠ This board has no double points tile.</div>'}
      ${left === 0 ? '<div class="note" style="margin-top:12px">Board complete! Press <b>Next</b> for the Round 1 standings.</div>' : ''}`;
  }

  const floorRow = () => `<div class="row"><label for="floorInput">Everyone may wager at least</label>
    <input id="floorInput" type="number" min="0" step="50" value="${V.settings.round2_wager_floor}" style="width:120px">
    ${btn('setFloor', 'Set minimum', 'small primary')}<span class="muted" style="font-size:13px">even with a lower (or negative) score. Now: <b>${V.settings.round2_wager_floor}</b></span></div>`;

  function r2IntroPanel() {
    const rows = V.state.r2.map((t, i) => `<tr><td><b>${esc(cname(t.seat))}</b></td><td>${fmtScore(V.state.scores[t.seat])} pts</td><td>max ${V.maxWagers[t.seat]}</td>
      <td>${t.wager === null ? '<span class="tag bad">waiting</span>' : `<span class="tag good">${t.wager} ${t.wagerBy === 'phone' ? '· from phone' : '· set by you'}</span>`}</td>
      <td><div class="row"><input id="wager${i}" type="number" min="0" max="${V.maxWagers[t.seat]}" step="50" placeholder="amount">${btn('setWagerFor', 'Set', 'small', { turn: i })}</div></td></tr>`).join('');
    const waiting = V.state.r2.filter((t) => t.wager === null).length;
    const fin = !!V.content.final;
    return `<div class="ctx-title">Round 2 · Wagers</div>
      <div style="font-size:17px;margin-bottom:12px">${fin
        ? 'Each contestant enters their wager on their own phone now. They can change it until you show the final question, which locks it. Wagers stay hidden from the TV until the wager reveal.'
        : 'Each contestant enters their wager on their own phone now, before anyone is blindfolded. Wagers stay hidden from the TV until the wager reveal at the end of the round.'}</div>
      ${fin ? `<div class="note"><b>Explain the rules while they wager.</b><br>
        Everyone types one number on their phone. The <b>closest guess wins</b> their wager; <b>everyone else loses</b> theirs.
        If two or more are equally close, they all win.</div>` : ''}
      <div class="note">${floorRow()}</div>
      <table><tr><th>Player</th><th>Score</th><th>Limit</th><th>Wager</th><th>Phone not working?</th></tr>${rows}</table>
      <div class="section">${fin
        ? `<button class="btn primary big" data-act="next" ${waiting ? 'disabled' : ''}>Show the final question ▶</button> ${waiting ? `<span class="muted">Waiting for ${waiting} wager(s). Type one in if a phone isn't working (0 is fine).</span>` : ''}`
        : `<button class="btn primary big" data-act="next">Start the first turn ▶</button> ${waiting ? `<span class="muted">${waiting} wager(s) still missing (they can still be entered during Round 2).</span>` : ''}`}</div>`;
  }

  // Round 2 as one closest-guess question for everyone's wager.
  function fqPanel() {
    const fq = V.state.fq;
    const f = V.content.final;
    if (!fq || !f) return '<div class="muted">This show has no final question.</div>';
    const unit = f.unit ? ` ${esc(f.unit)}` : '';
    const turns = V.state.r2;
    const missing = turns.filter((t) => t.wager === null);
    const head = `<div class="ctx-title">Round 2 · Final question · closest guess wins the wager</div>
      <div class="qtext">${esc(f.question)}</div>
      <div class="answer-box"><div class="tiny">Answer (host only)</div><div class="ans">${esc(Number(f.answer).toLocaleString())}${unit}</div></div>
      ${f.host_note ? `<div class="note">📝 ${esc(f.host_note)}</div>` : ''}`;
    if (!fq.shown) {
      const rows = turns.map((t) => `<tr><td><b>${esc(cname(t.seat))}</b></td><td>${t.wager === null ? '<span class="tag bad">no wager yet</span>' : `<span class="tag good">${t.wager.toLocaleString()}</span>`}</td>
        <td>${t.wager === null ? `<div class="row"><input id="wager${turns.indexOf(t)}" type="number" min="0" max="${V.maxWagers[t.seat]}" step="50" placeholder="amount">${btn('setWagerFor', 'Set', 'small', { turn: turns.indexOf(t) })}</div>` : ''}</td></tr>`).join('');
      return `${head}
        <div class="note"><b>Explain the rules now. The TV shows them, not the question.</b><br>
          Everyone types one number on their phone. The <b>closest guess wins</b> their wager; <b>everyone else loses</b> theirs.
          If two or more are equally close, they all win. Showing the question locks the wagers.</div>
        <table><tr><th>Player</th><th>Wager</th><th></th></tr>${rows}</table>
        <div class="section">${btn('fqShow', 'Show question on TV ▶ <kbd>Space</kbd>', 'primary big', null, missing.length ? 'disabled' : '')}
          ${missing.length ? `<span class="muted">Waiting for ${missing.length} wager(s). Type one in if a phone isn't working (0 is fine).</span>` : ''}</div>`;
    }
    const rows = turns.map((t) => {
      const v = fq.answers[t.seat];
      const diff = fq.revealed && v !== undefined ? Math.abs(v - Number(f.answer)) : null;
      const res = t.result ? `<span class="tag ${t.result === 'win' ? 'good' : 'bad'}">${t.result === 'win' ? 'closest · wins' : t.reason === 'no answer' ? 'no answer · loses' : 'loses'} ${signed(t.delta)}</span>` : '';
      return `<tr><td><b>${esc(cname(t.seat))}</b></td><td>${(t.wager || 0).toLocaleString()}</td>
        <td>${v === undefined ? '<span class="tag bad">no answer yet</span>' : `<span class="tag good">${Number(v).toLocaleString()}${unit}${fq.byPhone[t.seat] ? '' : ' · set by you'}</span>`}</td>
        <td>${diff === null ? '' : `off by ${Number(diff.toFixed(2)).toLocaleString()}`}</td>
        <td>${fq.revealed ? res : `<div class="row"><input id="fguess${t.seat}" type="number" step="any" placeholder="phone not working?">${btn('setFinalGuess', 'Set', 'small', { seat: t.seat })}</div>`}</td></tr>`;
    }).join('');
    const waiting = turns.filter((t) => fq.answers[t.seat] === undefined).length;
    return `${head}
      <div class="muted" style="margin-bottom:6px">${fq.revealed ? 'The TV shows the answer, every guess and who was closest. The amounts stay hidden until the wager reveal.' : 'Everyone types their answer on their phone. Nobody sees the guesses until you reveal.'}</div>
      <table><tr><th>Player</th><th>Wager</th><th>Guess</th><th></th><th></th></tr>${rows}</table>
      <div class="section row">${fq.revealed
        ? '<button class="btn primary big" data-act="next">Wager reveal ▶</button>'
        : btn('reveal', `Reveal answer &amp; closest <kbd>R</kbd>${waiting ? ` (${waiting} missing: they lose)` : ''}`, 'warn big', null, waiting === turns.length ? 'disabled' : '')}</div>`;
  }

  const signed = (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d).toLocaleString()}`;

  function r2RevealPanel() {
    const rows = V.state.r2.map((t, i) => {
      const spot = V.state.r2spot === i && !t.revealed;
      const action = t.revealed ? '<span class="tag good">revealed ✓</span>'
        : !t.result ? (V.content.final ? btn('goto', 'Final question not revealed: go to it', 'small', { name: 'r2final', step: 0 }) : btn('goto', 'Turn not finished: go to it', 'small', { name: 'r2turn', step: i }))
          : `<div class="row">${btn('r2Spot', spot ? '🥁 In the spotlight' : '🔦 Spotlight', spot ? 'small on' : 'small', { turn: i })}${btn('r2Reveal', 'Reveal wager', 'small primary', { turn: i })}</div>`;
      return `<tr><td><b>${esc(cname(t.seat))}</b></td>
        <td>${t.result ? `<span class="tag ${t.result === 'win' ? 'good' : 'bad'}">${V.content.final ? (t.result === 'win' ? 'closest' : 'not closest') : (t.result === 'win' ? 'guessed it' : 'missed')}</span>` : '—'}</td>
        <td>${t.wager === null ? '—' : t.wager.toLocaleString()}</td>
        <td>${t.result ? `${fmtScore(V.state.scores[t.seat])}${t.revealed ? ` <span class="muted">(${signed(t.delta)})</span>` : ` → <b>${fmtScore(V.state.scores[t.seat] + t.delta)}</b>`}` : fmtScore(V.state.scores[t.seat])}</td>
        <td>${action}</td></tr>`;
    }).join('');
    const left = V.state.r2.filter((t) => !t.revealed).length;
    return `<div class="ctx-title">Round 2 · Wager reveal</div>
      <div style="font-size:17px;margin-bottom:12px">Reveal in any order you like. <b>Spotlight</b> puts a player on the TV with a drum roll; <b>Reveal wager</b> shows the amount and updates their score. Only you can see this table.</div>
      <table><tr><th>Player</th><th>Result</th><th>Wager</th><th>Score</th><th></th></tr>${rows}</table>
      <div class="section">${left ? `<span class="muted">${left} wager(s) still to reveal. Final standings unlock when they are all done.</span>` : '<button class="btn primary big" data-act="next">Final standings ▶</button>'}</div>`;
  }

  function r2Panel() {
    const i = V.state.screen.step;
    const t = V.state.r2[i];
    const e = V.content.round2[i];
    const max = V.maxWagers[t.seat];
    const maxG = V.settings.round2_max_guesses;
    const hints = e.hints.map((h, k) => {
      if (k < t.hintsShown) return `<div class="hint ${k === t.hintsShown - 1 ? 'latest' : ''}"><b>${k + 1}</b>${esc(h)}</div>`;
      if (peekHints) return `<div class="hint hidden-hint"><b>${k + 1}</b>${esc(h)}</div>`;
      return '';
    }).join('');
    const hidden = e.hints.length - t.hintsShown;
    const guesses = Array.from({ length: maxG }, (_, k) => `<span class="gpill ${k < t.guesses.length ? (t.guesses[k] ? '' : 'used') : ''}">${k < t.guesses.length ? (t.guesses[k] ? '✓' : '✕') : k + 1}</span>`).join('');
    let body;
    if (t.result) {
      const after = V.steps[stepIdx() + 1];
      body = `<div class="result ${t.result}">${t.result === 'win' ? 'Won' : 'Lost'} the wager · ${signed(t.delta)} <span style="font-size:14px">(${esc(t.reason || '')})</span></div>
        <div class="muted" style="margin-top:6px">${t.revealed ? 'Already added to the score.' : 'Hidden from the TV. The score changes at the wager reveal.'}</div>
        <div class="row" style="margin-top:10px">${btn('next', `Next: ${esc(after ? after.label : '')} ▶`, 'primary big')}${btn('r2ResetTurn', 'Reset this turn', 'ghost small')}</div>`;
    } else {
      body = `<div class="section"><h3>1 · Wager</h3><div style="margin-bottom:10px">${floorRow()}</div>
          <div class="row"><input id="wagerInput" type="number" min="0" max="${max}" step="50" placeholder="0 – ${max}" style="width:160px;font-size:20px" ${t.hintsShown ? 'disabled' : ''}>
          ${btn('setWager', 'Set wager', 'primary', null, t.hintsShown ? 'disabled' : '')}
          ${btn('setWagerMax', `All in (${max})`, 'small', null, t.hintsShown ? 'disabled' : '')}
          <span>Current: <b style="color:var(--gold);font-size:20px">${t.wager === null ? '—' : t.wager}</b> <span class="muted">(max ${max})</span></span></div></div>
        <div class="section"><h3>2 · Picture &amp; hints <span class="muted">(${t.hintsShown} of ${e.hints.length} revealed)</span></h3>
          <div class="row" style="margin-bottom:8px">${btn('r2Picture', t.pictureShown ? '🖼 Hide picture' : '🖼 Show picture on TV <kbd>M</kbd>', t.pictureShown ? 'on' : 'primary', null, (e.image || e.answer_image) && !t.hintsShown ? '' : 'disabled')}<span class="muted" style="font-size:13px">Blindfold ${esc(cname(t.seat))} first. The first hint also shows the picture.</span></div>
          ${hints || '<div class="muted">No hints revealed yet.</div>'}
          <div class="row" style="margin-top:8px">${btn('r2Hint', `Next hint <kbd>H</kbd>${hidden ? ` (${hidden} left)` : ''}`, 'primary big', null, (t.wager === null || !hidden) ? 'disabled' : '')}
          <label class="muted"><input type="checkbox" id="peek" ${peekHints ? 'checked' : ''}> peek at upcoming hints</label></div></div>
        <div class="section"><h3>3 · Guesses</h3>
          <div class="row" style="margin-bottom:10px"><div class="pills">${guesses}</div><span class="muted">${maxG - t.guesses.length} left</span></div>
          <div class="row stretch">${btn('r2Correct', '✓ Correct <kbd>C</kbd>', 'big good', null, t.hintsShown ? '' : 'disabled')}${btn('r2Wrong', '✗ Wrong <kbd>W</kbd>', 'big bad', null, t.hintsShown ? '' : 'disabled')}</div>
          <div class="row" style="margin-top:8px">${btn('r2EndTurn', 'End turn (counts as a loss)', 'ghost small')}</div></div>`;
    }
    return `<div class="ctx-title">Round 2 · Turn ${i + 1} of ${V.content.round2.length}</div>
      <div class="qtext">${esc(cname(t.seat))} <span class="muted" style="font-size:16px">score ${fmtScore(V.state.scores[t.seat])}</span></div>
      <div class="answer-box"><div class="tiny">Mystery person</div><div class="ans">${esc(e.answer)}</div>${(e.image || e.answer_image) ? `<div style="margin-top:6px"><img class="thumb" src="${esc(murl(e.image || e.answer_image))}"></div>` : ''}</div>
      ${e.host_note ? `<div class="note">📝 ${esc(e.host_note)}</div>` : ''}
      <div class="muted" style="font-size:13px">Everyone watching sees the picture and the revealed hints on the TV. Only ${esc(cname(t.seat))} is blindfolded; read each hint aloud.${V.settings.round2_hint_scaling ? ' Hint scaling is ON: fewer hints = bigger payout.' : ''}</div>
      ${body}`;
  }

  function tbPanel() {
    const tb = V.state.tb;
    if (!tb) return '<div class="muted">Tiebreaker not started.</div>';
    const q = V.content.tiebreakers[tb.idx];
    const unit = q && q.unit ? ` ${esc(q.unit)}` : '';
    const rows = tb.seats.map((i) => {
      const v = tb.answers[i];
      const diff = tb.revealed && v !== undefined && q ? Math.abs(v - Number(q.answer)) : null;
      return `<tr><td><b>${esc(cname(i))}</b>${tb.winnerSeat === i ? ' 👑' : ''}</td>
        <td>${v === undefined ? '<span class="tag bad">no answer yet</span>' : `<span class="tag good">${v.toLocaleString()}${unit}</span>`}</td>
        <td>${diff === null ? '' : `off by ${Number(diff.toFixed(2)).toLocaleString()}`}</td>
        <td>${tb.revealed ? '' : `<div class="row"><input id="guess${i}" type="number" step="any" placeholder="phone not working?">${btn('setGuess', 'Set', 'small', { seat: i })}</div>`}</td></tr>`;
    }).join('');
    const waiting = tb.seats.filter((i) => tb.answers[i] === undefined).length;
    const deadHeat = tb.revealed && tb.winnerSeat === null;
    const pick = V.content.contestants.map((c, i) => btn('setWinner', `Crown ${esc(c.name)}`, V.state.winner === i ? 'good small' : 'small', { seat: i })).join('');
    return `<div class="ctx-title">Tiebreaker · closest guess wins · ${tb.seats.map(cname).map(esc).join(' & ')}</div>
      ${q ? `<div class="qtext">${esc(q.question)}</div><div class="answer-box"><div class="tiny">Answer (host only)</div><div class="ans">${esc(Number(q.answer).toLocaleString())}${unit}</div></div>${q.host_note ? `<div class="note">📝 ${esc(q.host_note)}</div>` : ''}
        <div class="muted" style="margin-bottom:6px">The tied players type their answers on their phones. Nobody else sees them until you reveal.</div><table>${rows}</table>`
        : '<div class="note">No tiebreaker questions in content.json: crown the winner manually below.</div>'}
      ${tb.winnerSeat !== null ? `<div class="result win" style="margin-top:10px">${esc(cname(tb.winnerSeat))} wins the tiebreaker! Press Next.</div>` : ''}
      ${deadHeat ? '<div class="result lose" style="margin-top:10px">Dead heat! Ask the next question.</div>' : ''}
      <div class="section row">${q && !tb.revealed ? btn('reveal', `Reveal answer &amp; closest <kbd>R</kbd>${waiting ? ` (${waiting} missing)` : ''}`, 'warn big', null, waiting === tb.seats.length ? 'disabled' : '') : ''}${btn('tbNext', `Next tiebreaker question (${tb.idx + 1}/${V.content.tiebreakers.length})`, deadHeat ? 'primary' : '', null, tb.idx + 1 >= V.content.tiebreakers.length ? 'disabled' : '')}</div>
      <div class="section"><h3>Or pick the winner manually</h3><div class="row">${pick}</div></div>`;
  }

  function infoPanel() {
    const s = V.state;
    const n = s.screen.name;
    const c = V.content;
    const next = V.steps[stepIdx() + 1];
    const tip = {
      title: 'The title screen is up.',
      join: 'The QR code is on the TV. Wait until every contestant shows <b>Ready</b>, then run <b>Test buzzers</b> (right-hand panel). Good moment to read the <b>📜 Rules</b>.',
      contestants: `Revealed ${s.screen.step + 1} of ${c.contestants.length} contestants. Next reveals the next one.`,
      categories: s.screen.step === 0 ? 'The category cards are face down. Next reveals the first one.' : `Revealed ${s.screen.step} of ${c.categories.length} categories.`,
      r1standings: 'Round 1 is over. Standings are on the TV.',


      final: V.top.length > 1 && s.winner === null ? `It's a tie between ${V.top.map(cname).map(esc).join(' & ')}. Next goes to the tiebreaker.` : 'Final standings are on the TV.',
      winner: 'Confetti time! The winner is being crowned. Hand over the prize: that’s the show!'
    }[n] || '';
    let extra = '';
    if (n === 'contestants' || n === 'categories') {
      const list = n === 'contestants' ? c.contestants.map((x) => x.name) : c.categories.map((x) => x.name);
      const upTo = n === 'contestants' ? s.screen.step : s.screen.step - 1;
      extra = `<div class="row">${list.map((x, i) => `<span class="tag ${i <= upTo ? 'good' : ''}">${esc(x)}</span>`).join('')}</div>`;
    }
    if (['final', 'winner', 'r1standings'].includes(n)) {
      const ranked = s.scores.map((sc, i) => ({ sc, i })).sort((a, b) => b.sc - a.sc);
      extra = `<table>${ranked.map((r, k) => `<tr><td>${k + 1}</td><td>${esc(cname(r.i))}</td><td style="text-align:right;font-weight:800;color:var(--gold)">${fmtScore(r.sc)}</td></tr>`).join('')}</table>`;
      if (n === 'final' || n === 'winner') {
        extra += `<div class="section"><h3>Winner</h3><div class="row">${c.contestants.map((x, i) => btn('setWinner', `Crown ${esc(x.name)}`, s.winner === i ? 'good small' : 'small', { seat: i })).join('')}</div>
          <div class="muted" style="font-size:13px;margin-top:6px">${s.winner !== null ? `Winner set: <b>${esc(cname(s.winner))}</b>` : 'If nobody is set, the top scorer is crowned (co-champions if still tied).'}</div></div>`;
      }
    }
    return `<div class="ctx-title">${esc((V.steps[stepIdx()] || {}).label || n)}</div>
      <div style="font-size:17px;margin-bottom:12px">${tip}</div>${extra}
      ${next ? `<div class="section"><button class="btn primary big" data-act="next">Next: ${esc(next.label)} ▶</button></div>` : '<div class="section"><div class="muted" style="margin-bottom:10px">End of the show. This run is saved: replay it any time from <b>Shows &amp; runs</b>.</div><button class="btn primary big" data-act="newGame">Start a new game ▶</button></div>'}`;
  }

  function renderScores() {
    if (!V) return;
    const s = V.state;
    const b = s.buzz;
    const rows = V.content.contestants.map((c, i) => {
      const on = (presence.seats[i] || 0) > 0;
      return `<div class="srow"><span class="pdot ${on ? 'on' : ''}" title="${on ? 'Phone connected' : 'Phone not connected'}"></span>
        <div class="sname ${b.by === i ? 'buzz' : ''}">${esc(c.name)}${b.by === i ? ' 🔔' : ''}${b.lockedOut.includes(i) ? ' <span class="tag bad">out</span>' : ''}</div>
        <div class="sscore ${s.scores[i] < 0 ? 'neg' : ''}" data-setscore="${i}" title="Click to type a score">${fmtScore(s.scores[i])}</div>
        <div class="sbtns">${btn('adjustScore', `−${scoreStep}`, 'small', { seat: i, delta: -scoreStep })}${btn('adjustScore', `+${scoreStep}`, 'small', { seat: i, delta: scoreStep })}</div></div>`;
    }).join('');
    setHtml($('#scores'), `<div class="row" style="justify-content:space-between"><h3 style="margin:0">Scores</h3>
      <select id="scoreStep" title="Adjustment step">${[10, 50, 100, 200, 500].map((v) => `<option ${v === scoreStep ? 'selected' : ''}>${v}</option>`).join('')}</select></div>${rows}`);
  }

  function renderBuzzers() {
    if (!V) return;
    const s = V.state;
    const b = s.buzz;
    const n = presence.seats.reduce((a, x) => a + (x > 0 ? 1 : 0), 0);
    setHtml($('#buzzers'), `<h3>Buzzers</h3>
      <div class="row" style="margin-bottom:8px"><span class="tag ${n === V.content.contestants.length ? 'good' : 'bad'}">${n}/${V.content.contestants.length} phones</span>
        <span class="tag ${presence.displays ? 'good' : 'bad'}">${presence.displays} TV display${presence.displays === 1 ? '' : 's'}</span>
        <span class="tag ${b.open ? 'good' : ''}">${b.open ? 'OPEN' : 'locked'}</span></div>
      <div class="row">${btn('buzzTest', s.buzzTest ? 'Stop buzzer test' : 'Test buzzers <kbd>T</kbd>', s.buzzTest ? 'on' : '')}${s.buzzTest ? btn('buzzTestReset', 'Reset test') : ''}</div>
      ${s.buzzTest ? `<div class="note" style="margin-top:8px">${b.by !== null ? `<b>${esc(cname(b.by))}</b> buzzed first${b.order.length > 1 ? ` (then ${b.order.slice(1).map((o) => `${esc(cname(o.seat))} +${(o.ms / 1000).toFixed(2)}s`).join(', ')})` : ''}. Press Reset to test again.` : 'Ask everyone to press their buzzer. The TV shows who was first.'}</div>` : ''}`);
  }

  function renderJoin() {
    if (!info) return;
    setHtml($('#join'), `<h3>Connect phones</h3>
      <div class="row" style="align-items:flex-start"><div class="qr">${info.buzzQr}</div>
      <div style="flex:1;min-width:140px"><div class="tiny">Phones open</div><div class="url">${esc(info.buzzUrl)}</div>
      <div class="row" style="margin-top:8px">${btn('toggleJoinQR', V && V.state.showJoinQR ? 'Hide QR on TV' : 'Show QR on TV', V && V.state.showJoinQR ? 'on small' : 'small')}</div></div></div>
      <details style="margin-top:10px"><summary class="muted">TV display &amp; host-on-tablet links</summary>
        <div class="tiny" style="margin-top:8px">TV display (this laptop)</div><div class="url">${esc(info.localDisplayUrl)}</div>
        <div class="tiny" style="margin-top:8px">TV display (another device, keep this private too)</div><div class="url">${esc(info.displayUrl)}</div>
        <div class="tiny" style="margin-top:8px">Host on a tablet (keep this private!)</div><div class="url">${esc(info.hostRemoteUrl)}</div>
        <div class="qr" style="margin-top:6px">${info.hostQr}</div>
        ${info.addresses.length > 1 ? `<div class="muted" style="font-size:12px;margin-top:6px">Other addresses: ${info.addresses.slice(1).map((a) => `${esc(a.address)} (${esc(a.name)})`).join(', ')}</div>` : ''}
      </details>`);
  }

  api('GET', '/info').then((j) => { info = j; renderJoin(); }).catch(() => {});

  document.addEventListener('change', (e) => {
    const p = e.target.closest('[data-part]');
    if (!p) return;
    const i = Number(p.dataset.part);
    if (p.checked) ticked.set.add(i); else ticked.set.delete(i);
    renderCtx();
  });

  // ---------- clicks ----------
  document.addEventListener('click', async (e) => {
    const tile = e.target.closest('[data-tile]');
    if (tile) {
      const [cat, row] = tile.dataset.tile.split('-').map(Number);
      const played = V.state.played[tile.dataset.tile];
      if (played && !(await ask('This tile was already played. Open it again anyway?', { ok: 'Open it again' }))) return;
      act('openTile', { cat, row, force: !!played });
      return;
    }
    const sc = e.target.closest('[data-setscore]');
    if (sc) {
      const i = Number(sc.dataset.setscore);
      const v = await ask(`Set ${cname(i)}'s score to:`, { input: true, number: true, value: V.state.scores[i], ok: 'Set score' });
      if (v !== null && v.trim() !== '' && Number.isFinite(Number(v))) act('setScore', { seat: i, value: Number(v) });
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const a = b.dataset.act;
    if (a === 'awardParts') { act('partial', { parts: [...ticked.set] }); return; }
    const args = b.dataset.args ? JSON.parse(b.dataset.args) : {};
    // buttons that read a number typed next to them
    const typed = { setFloor: ['floorInput', 'setWagerFloor', 'amount'], setWagerFor: [`wager${args.turn}`, 'r2Wager', 'amount'], setGuess: [`guess${args.seat}`, 'tbSet', 'value'], setFinalGuess: [`fguess${args.seat}`, 'fqSet', 'value'] }[a];
    if (typed) {
      const [id, action, field] = typed;
      const input = document.getElementById(id);
      if (!input || input.value.trim() === '') { toast('Type a number first.', 'err'); return; }
      act(action, { ...args, [field]: Number(input.value) });
      if (a !== 'setFloor') input.value = '';
      input.blur();
      return;
    }
    if (a === 'setWager' || a === 'setWagerMax') {
      const i = V.state.screen.step;
      const amount = a === 'setWagerMax' ? V.maxWagers[V.state.r2[i].seat] : Number($('#wagerInput').value);
      if ($('#wagerInput') && $('#wagerInput').value === '' && a === 'setWager') { toast('Type a wager amount first.', 'err'); return; }
      act('r2Wager', { amount });
      if ($('#wagerInput')) $('#wagerInput').value = '';
      return;
    }
    if (a === 'next') { goNext(); return; }
    if (a === 'newGame') {
      if (await ask('Start a new game of this show from the title screen? The finished run stays saved.', { ok: 'Start new game' })) {
        api('POST', '/runs', { showId: V.run.showId }).catch((err) => toast(err.message, 'err'));
      }
      return;
    }
    if (a === 'r2EndTurn' && !(await ask('End this turn? The contestant loses their wager.', { ok: 'End turn', danger: true }))) return;
    if (a === 'r2ResetTurn' && !(await ask('Reset this turn? Any score change from it is reversed.', { ok: 'Reset turn', danger: true }))) return;
    act(a, args);
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'scoreStep') { scoreStep = Number(e.target.value); ls.set('makster.scoreStep', scoreStep); renderScores(); }
    if (e.target.id === 'peek') { peekHints = e.target.checked; renderCtx(); }
    if (e.target.id === 'jump') {
      const st = V.steps[Number(e.target.value)];
      if (st) act('goto', { name: st.name, step: st.step });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName !== 'INPUT' || e.key !== 'Enter') return;
    const id = e.target.id;
    const sel = id === 'wagerInput' ? '[data-act="setWager"]' : id === 'floorInput' ? '[data-act="setFloor"]' : /^(wager|guess|fguess)\d+$/.test(id) ? `#${id} + button` : null;
    if (sel) { e.preventDefault(); $(sel).click(); }
  });

  async function goNext() {
    if (!V) return;
    const s = V.state;
    if (s.screen.name === 'board' && !s.question) {
      const total = V.content.categories.reduce((n, c) => n + c.tiles.length, 0);
      const left = total - Object.keys(s.played).length;
      if (left > 0 && !(await ask(`${left} tile${left === 1 ? '' : 's'} still unplayed. Leave the board anyway?`, { ok: 'Leave the board' }))) return;
    }
    if (s.screen.name === 'r2turn' && !s.r2[s.screen.step].result && !(await ask('This Round 2 turn is not finished. Move on anyway?', { ok: 'Move on' }))) return;
    if (s.screen.name === 'r2final' && s.fq) {
      // Space walks through the final question: show it, then (after the reveal) move on
      if (!s.fq.shown) { act('fqShow'); return; }
      if (!s.fq.revealed) { toast('Reveal the answer first (R).'); return; }
    }
    act('next');
  }

  $('#btnNext').addEventListener('click', goNext);
  $('#btnBack').addEventListener('click', () => act('back'));
  $('#btnUndo').addEventListener('click', () => act('undo'));
  $('#btnMute').addEventListener('click', () => act('toggleMute'));
  $('#runName').addEventListener('click', async () => {
    const n = await ask('Name this run (for the saved-runs list):', { input: true, value: V.run.name, ok: 'Rename' });
    if (n && n.trim()) act('renameRun', { name: n.trim() });
  });

  // ---------- keyboard shortcuts ----------
  document.addEventListener('keydown', (e) => {
    if (!V) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey && e.key !== 'z' || e.metaKey || e.altKey) return;
    if (!$('#modal').classList.contains('hidden')) { if (e.key === 'Escape') closeModal(); return; }
    const s = V.state;
    const q = s.question;
    const n = s.screen.name;
    const k = e.key.toLowerCase();
    let handled = true;
    if (e.ctrlKey && k === 'z') act('undo');
    else if (k === ' ' || k === 'arrowright' || k === 'pagedown') {
      if (q) { if (q.splash || (q.textHidden && !q.revealed && !q.result)) act('showQuestion'); else if (q.revealed || q.result) act('backToBoard'); else toast('Finish the question first (R to reveal, Esc to go back).'); }
      else goNext();
    } else if (k === 'arrowleft' || k === 'pageup') act('back');
    else if (k === 'b') act('toggleBuzzers');
    else if (k === 'c') act(n === 'r2turn' && !q ? 'r2Correct' : 'correct');
    else if (k === 'w') act(n === 'r2turn' && !q ? 'r2Wrong' : 'wrong');
    else if (k === 'r') act('reveal');
    else if (k === 'h') act('r2Hint');
    else if (k === 'a') act('playAudio');
    else if (k === 'm') {
      if (!q && n === 'r2turn') act('r2Picture');
      else if (!q) { handled = false; } else {
        const t = V.content.categories[q.cat].tiles[q.row];
        if (t.image) act('showImage'); else if (t.video) act('playVideo'); else if (t.audio) act('playAudio'); else toast('This question has no media.');
      }
    } else if (k === 'escape') { if (q) act('backToBoard'); else handled = false; }
    else if (k === 'u') act('undo');
    else if (k === 't') act('buzzTest');
    else handled = false;
    if (handled) e.preventDefault();
  });

  // ---------- modal: settings ----------
  function openModal(html) { $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden'); }
  function closeModal() { $('#modal').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
  $('#modalX').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

  const SETTINGS = [
    ['wrong_answer_penalty', 'Wrong answers subtract the tile value'],
    ['reveal_answer_on_correct', 'After a correct answer, show the answer on the TV before returning to the board'],
    ['auto_open_buzzers_on_question', 'Open buzzers as soon as I click a question tile'],
    ['auto_open_buzzers_after_media', 'Re-open buzzers automatically when question audio/video ends'],
    ['round2_hint_scaling', 'Round 2: fewer hints used = bigger payout (uses round2_hint_multipliers)']
  ];
  $('#btnRules').addEventListener('click', (e) => {
    e.currentTarget.blur();
    const rules = V.content.rules;
    openModal(`<h2 style="margin-top:0">Rules (read these to the contestants)</h2>
      <p class="muted">Only you see this. Nothing changes on the TV.</p>
      ${rules.length ? rules.map((r, i) => `<div class="rule"><b>${i + 1}. ${esc(r.title)}</b>${esc(r.text)}</div>`).join('') : '<p>No rules in content.json.</p>'}`);
  });

  $('#btnSettings').addEventListener('click', () => {
    openModal(`<h2>Settings for this run</h2>
      ${SETTINGS.map(([k, label]) => `<label class="toggle"><input type="checkbox" data-setting="${k}" ${V.settings[k] ? 'checked' : ''}> ${esc(label)}</label>`).join('')}
      <label class="toggle"><input type="checkbox" id="setQR" ${V.state.showJoinQR ? 'checked' : ''}> Show the "join" QR code on the TV</label>
      <label class="toggle"><input type="checkbox" id="setMute" ${V.state.mute ? 'checked' : ''}> Mute all sound on the TV</label>
      <p class="muted">Defaults come from <code>settings</code> in the show's content.json. Changes here apply to this run only.</p>
      <div class="section"><h3>Sound check</h3><div class="row">${['buzz', 'correct', 'wrong', 'board', 'reveal', 'win', 'lose', 'intro', 'drumroll', 'double'].map((x) => `<button class="btn small" data-sfx="${x}">${x}</button>`).join('')}</div>
      <p class="muted">Plays on the TV display.</p></div>`);
  });
  $('#modalBody').addEventListener('change', (e) => {
    const k = e.target.dataset.setting;
    if (k) act('setSetting', { key: k, value: e.target.checked });
    if (e.target.id === 'setQR') act('toggleJoinQR');
    if (e.target.id === 'setMute') act('toggleMute');
  });
  $('#modalBody').addEventListener('click', (e) => {
    const s = e.target.closest('[data-sfx]');
    if (s) act('playSfx', { name: s.dataset.sfx });
  });

  // ---------- modal: library (shows + runs + editor) ----------
  $('#btnLibrary').addEventListener('click', () => openLibrary('runs'));

  async function openLibrary(tab) {
    openModal('<div class="muted">Loading…</div>');
    try {
      if (tab === 'runs') await renderRuns(); else await renderShows();
    } catch (e) { $('#modalBody').innerHTML = `<div class="msgs e">${esc(e.message)}</div>`; }
  }
  const tabs = (on) => `<div class="tabs"><button class="btn ${on === 'runs' ? 'on' : ''}" data-lib="runs">Saved runs</button><button class="btn ${on === 'shows' ? 'on' : ''}" data-lib="shows">Shows (boards)</button></div>`;
  const when = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  async function renderRuns() {
    const { current, runs } = await api('GET', '/runs');
    $('#modalBody').innerHTML = `${tabs('runs')}
      <p class="muted">Every run (one playthrough) is saved automatically with its own copy of the board. <b>Resume</b> continues it exactly where it was left. <b>Replay</b> starts a fresh run with that same board.</p>
      <table><tr><th>Run</th><th>Show</th><th>Progress</th><th>Scores</th><th></th></tr>
      ${runs.map((r) => `<tr>
        <td><b>${esc(r.name)}</b> ${r.id === current ? '<span class="badge cur">loaded</span>' : ''} ${r.status === 'finished' ? '<span class="badge fin">finished</span>' : ''}<div class="muted" style="font-size:12px">started ${when(r.createdAt)} · saved ${when(r.updatedAt)}</div></td>
        <td>${esc(r.showName)}<div class="muted" style="font-size:12px">${esc(r.showId)}</div></td>
        <td>${r.tilesPlayed}/${r.tilesTotal} tiles<div class="muted" style="font-size:12px">${esc(r.screen)}</div></td>
        <td>${r.contestants.map((c) => `${esc(c.name)}: <b>${fmtScore(c.score)}</b>`).join('<br>')}</td>
        <td><div class="row">${r.id === current ? '' : `<button class="btn small primary" data-run="resume" data-id="${esc(r.id)}">Resume</button>`}
          <button class="btn small" data-run="replay" data-id="${esc(r.id)}">Replay</button>
          <button class="btn small" data-run="recap" data-id="${esc(r.id)}">Recap</button>
          <button class="btn small" data-run="rename" data-id="${esc(r.id)}" data-name="${esc(r.name)}">Rename</button>
          ${r.id === current ? '' : `<button class="btn small bad" data-run="delete" data-id="${esc(r.id)}">Delete</button>`}</div></td></tr>`).join('')}
      </table>`;
  }

  async function renderShows() {
    const shows = await api('GET', '/shows');
    $('#modalBody').innerHTML = `${tabs('shows')}
      <p class="muted">A show is one board: a folder in <code>shows/</code> with its own <code>content.json</code> and <code>media/</code>. Duplicate a show to make a new version with different categories and questions.</p>
      <table><tr><th>Show</th><th>Board</th><th>Status</th><th></th></tr>
      ${shows.map((s) => `<tr>
        <td><b>${esc(s.name)}</b> ${V.run.showId === s.id ? '<span class="badge cur">in use</span>' : ''}<div class="muted" style="font-size:12px">${esc(s.tagline)}</div><div class="muted" style="font-size:12px"><code>${esc(s.folder)}</code></div></td>
        <td>${s.categories.map(esc).join(', ')}<div class="muted" style="font-size:12px">${s.tiles} tiles · ${s.round2} Round 2 turns · players: ${s.contestants.map(esc).join(', ')}</div></td>
        <td>${s.errors.length ? `<span class="badge" style="background:var(--red)">${s.errors.length} error(s)</span>` : '<span class="badge fin">ready</span>'} ${s.warnings.length ? `<span class="badge">${s.warnings.length} warning(s)</span>` : ''}</td>
        <td><div class="row"><button class="btn small primary" data-show="start" data-id="${esc(s.id)}" ${s.errors.length ? 'disabled' : ''}>Start new run</button>
          <button class="btn small" data-show="edit" data-id="${esc(s.id)}">Edit content</button>
          <button class="btn small" data-show="dup" data-id="${esc(s.id)}" data-name="${esc(s.name)}">Duplicate</button></div></td></tr>`).join('')}
      </table>`;
  }

  async function openEditor(id) {
    const j = await api('GET', `/shows/${encodeURIComponent(id)}/content`);
    $('#modalBody').innerHTML = `${tabs('shows')}
      <h2 style="margin:0 0 4px">Edit content.json · ${esc(id)}</h2>
      <div class="muted" style="font-size:13px">File: <code>${esc(j.folder)}\\content.json</code> · media goes in <code>${esc(j.folder)}\\media\\</code>. You can also edit the file in any text editor.</div>
      <div class="msgs" id="edMsgs"></div>
      <textarea class="editor" id="edText" spellcheck="false"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn" data-ed="validate" data-id="${esc(id)}">Check for errors</button>
        <button class="btn primary" data-ed="save" data-id="${esc(id)}">Save</button>
        <span class="muted" style="font-size:13px">${V.run.showId === id ? 'Saving also updates the run that is loaded now (it uses this show).' : ''}</span></div>`;
    $('#edText').value = j.text;
  }

  function showMsgs(r) {
    $('#edMsgs').innerHTML = [...(r.errors || []).map((x) => `<div class="e">✗ ${esc(x)}</div>`), ...(r.warnings || []).map((x) => `<div class="w">⚠ ${esc(x)}</div>`)].join('') || '<div style="color:var(--green)">✓ No problems found.</div>';
  }

  $('#modalBody').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-lib],[data-run],[data-show],[data-ed]');
    if (!t || t.disabled) return;
    try {
      if (t.dataset.lib) return openLibrary(t.dataset.lib);
      const id = t.dataset.id;
      if (t.dataset.run === 'resume') { await api('POST', `/runs/${id}/resume`); closeModal(); }
      else if (t.dataset.run === 'replay') {
        if (!(await ask('Start a brand-new run with this exact board? (The current run stays saved.)', { ok: 'Replay' }))) return;
        await api('POST', `/runs/${id}/replay`, {}); closeModal();
      } else if (t.dataset.run === 'rename') {
        const n = await ask('Run name:', { input: true, value: t.dataset.name, ok: 'Rename' });
        if (n && n.trim()) { await api('PATCH', `/runs/${id}`, { name: n.trim() }); renderRuns(); }
      } else if (t.dataset.run === 'delete') {
        if (!(await ask('Delete this saved run permanently? This cannot be undone.', { ok: 'Delete', danger: true }))) return;
        await api('DELETE', `/runs/${id}`); renderRuns();
      } else if (t.dataset.run === 'recap') {
        const r = await api('GET', `/runs/${id}`);
        const nm = (i) => (r.contestants[i] ? r.contestants[i].name : `#${i}`);
        const line = (l) => {
          const tm = new Date(l.t).toLocaleTimeString();
          const d = (x) => (x > 0 ? `+${x}` : `${x}`);
          switch (l.type) {
            case 'tile-open': return `${tm}  Opened ${r.content.categories[l.cat] ? r.content.categories[l.cat].name : ''} ${l.value}${l.double ? ' (double points)' : ''}`;
            case 'buzz': return `${tm}  ${nm(l.seat)} buzzed${l.manual ? ' (host award)' : ''}${l.test ? ' [test]' : ''}${l.reactionMs ? ` in ${(l.reactionMs / 1000).toFixed(2)}s` : ''}`;
            case 'correct': return `${tm}  ✓ ${nm(l.seat)} correct ${d(l.delta)}`;
            case 'partial': return `${tm}  ◐ ${nm(l.seat)} ${l.parts} part(s) ${d(l.delta)}`;
            case 'wrong': return `${tm}  ✗ ${nm(l.seat)} wrong ${d(l.delta)}`;
            case 'r2-wager': return `${tm}  ${nm(l.seat)} wagered ${l.amount}`;
            case 'final-show': return `${tm}  Final question shown (wagers locked)`;
            case 'final-guess': return `${tm}  Final guess from ${nm(l.seat)}: ${l.value}`;
            case 'final-reveal': return `${tm}  Final answer ${l.answer}: closest ${(l.closest || []).map(nm).join(' & ')}`;
            case 'r2-reveal': return `${tm}  Wager revealed: ${nm(l.seat)} wagered ${l.wager} (${d(l.delta)})`;
            case 'r2-result': return `${tm}  Round 2: ${nm(l.seat)} ${l.result} ${d(l.delta)} (${l.answer}, ${l.hints} hints, ${l.guesses} guesses)`;
            case 'score-adjust': return `${tm}  Score adjust ${nm(l.seat)} ${d(l.delta)}`;
            case 'score-set': return `${tm}  Score set ${nm(l.seat)} ${l.from} → ${l.to}`;
            case 'tiebreak-win': return `${tm}  Tiebreaker won by ${nm(l.seat)}`;
            case 'winner-set': return `${tm}  Winner set: ${nm(l.seat)}`;
            case 'undo': return `${tm}  (undo ${l.action})`;
            case 'run-start': return `${tm}  Run started`;
            default: return null;
          }
        };
        const ranked = r.scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
        $('#modalBody').innerHTML = `${tabs('runs')}<h2 style="margin:0">${esc(r.name)}</h2><div class="muted">${when(r.createdAt)} · ${esc(r.status)}</div>
          <div class="section"><h3>Scores</h3><table>${ranked.map((x, k) => `<tr><td>${k + 1}</td><td>${esc(nm(x.i))}${r.winner === x.i ? ' 👑' : ''}</td><td style="text-align:right;color:var(--gold);font-weight:800">${fmtScore(x.s)}</td></tr>`).join('')}</table></div>
          <div class="section"><h3>Timeline</h3><div class="log">${r.log.map(line).filter(Boolean).map(esc).join('<br>') || 'Nothing yet.'}</div></div>
          <div class="row" style="margin-top:10px"><button class="btn" data-lib="runs">◀ Back to runs</button><button class="btn" data-run="replay" data-id="${esc(r.id)}">Replay this board</button></div>`;
      } else if (t.dataset.show === 'start') {
        const n = await ask('Name for the new run (leave blank for the date and time):', { input: true, ok: 'Start new run' });
        if (n === null) return;
        await api('POST', '/runs', { showId: id, name: n.trim() || undefined }); closeModal();
      } else if (t.dataset.show === 'edit') { await openEditor(id); }
      else if (t.dataset.show === 'dup') {
        const n = await ask('Name for the new show (it copies the content and media):', { input: true, value: `${t.dataset.name} 2`, ok: 'Duplicate' });
        if (!n || !n.trim()) return;
        const r = await api('POST', `/shows/${id}/duplicate`, { name: n.trim() });
        toast(`Created show "${n.trim()}" in shows/${r.id}`);
        await openEditor(r.id);
      } else if (t.dataset.ed === 'validate') {
        showMsgs(await api('POST', `/shows/${id}/validate`, { text: $('#edText').value }));
      } else if (t.dataset.ed === 'save') {
        try {
          const r = await api('PUT', `/shows/${id}/content`, { text: $('#edText').value });
          showMsgs(r);
          toast(r.applied ? (r.structural ? 'Saved. The loaded run now uses the new board (undo history was cleared).' : 'Saved and applied to the loaded run.') : 'Saved.');
        } catch (err) { if (err.data) showMsgs(err.data); else throw err; }
      }
    } catch (err) { toast(err.message, 'err'); }
  });
})();
