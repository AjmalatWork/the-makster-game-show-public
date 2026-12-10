/* TV display. Receives only the public view: never answers before reveal, never host notes or hints. */
(function () {
  'use strict';
  const { esc, fmtScore } = window.Makster;
  const $ = (s, el = document) => el.querySelector(s);
  const stage = $('#stage');
  const screensEl = $('#screens');
  const scorebar = $('#scorebar');

  let S = null;            // latest public view
  let currentId = null;
  let currentKind = null;
  let currentEl = null;
  let started = false;
  let presence = null;     // which phones are connected

  // ---------- stage scaling ----------
  function fit() {
    const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.transform = `translate(-50%, -50%) scale(${s})`;
  }
  window.addEventListener('resize', fit);
  fit();

  // ---------- sound ----------
  const AC = window.AudioContext || window.webkitAudioContext ? new (window.AudioContext || window.webkitAudioContext)() : null;
  const sfxBuf = {};
  const SFX = ['buzz', 'correct', 'wrong', 'board', 'reveal', 'win', 'lose', 'intro', 'drumroll', 'select', 'open', 'hint', 'double'];
  SFX.forEach((n) => {
    fetch(`/media/sfx/${n}.wav`).then((r) => r.arrayBuffer()).then((b) => AC && AC.decodeAudioData(b)).then((buf) => { if (buf) sfxBuf[n] = buf; }).catch(() => {});
  });
  function playSfx(n) {
    if (!AC || !sfxBuf[n] || (S && S.mute)) return;
    if (AC.state === 'suspended') AC.resume();
    const src = AC.createBufferSource();
    src.buffer = sfxBuf[n];
    const g = AC.createGain();
    g.gain.value = 0.9;
    src.connect(g).connect(AC.destination);
    src.start();
  }

  // ---------- media preloading ----------
  const media = {};
  let mediaTotal = 0;
  let mediaDone = 0;
  const isAudio = (u) => /\.(mp3|wav|ogg|oga|m4a|aac|flac)(\?|$)/i.test(u);
  const isVideo = (u) => /\.(mp4|webm|mov|m4v|ogv)(\?|$)/i.test(u);
  function preload(list) {
    (list || []).forEach((u) => {
      if (media[u]) return;
      mediaTotal++;
      const done = () => { if (!media[u].__done) { media[u].__done = true; mediaDone++; updatePreload(); } };
      let el;
      if (isAudio(u)) {
        el = new Audio();
        el.preload = 'auto';
        el.addEventListener('canplaythrough', done, { once: true });
        el.addEventListener('error', done, { once: true });
        el.src = u;
        el.load();
      } else if (isVideo(u)) {
        el = document.createElement('video');
        el.preload = 'auto';
        el.playsInline = true;
        el.addEventListener('canplaythrough', done, { once: true });
        el.addEventListener('error', done, { once: true });
        el.src = u;
        el.load();
      } else {
        el = new Image();
        el.decoding = 'async';
        el.onload = done;
        el.onerror = done;
        el.src = u;
      }
      media[u] = el;
    });
    updatePreload();
  }
  function updatePreload() {
    const p = $('#preloadStatus');
    if (p) p.textContent = mediaTotal ? `Media preloaded: ${mediaDone} / ${mediaTotal}` : 'No media to preload.';
  }

  function stopAllMedia() {
    Object.values(media).forEach((el) => { if (el.pause) { try { el.pause(); } catch (e) { /* ignore */ } } });
    const ind = $('.audio-ind');
    if (ind) ind.classList.remove('on');
  }

  function playQuestionMedia(kind) {
    if (!S || !S.question) return;
    const q = S.question;
    const url = kind === 'audio' ? q.audio : q.video;
    if (!url) return;
    stopAllMedia();
    let el = media[url];
    if (!el) { preload([url]); el = media[url]; }
    if (kind === 'video') attachVideo(el);
    el.muted = !!(S && S.mute);
    el.currentTime = 0;
    const ind = $('.audio-ind');
    if (kind === 'audio' && ind) ind.classList.add('on');
    el.onended = () => {
      if (ind) ind.classList.remove('on');
      conn.send({ type: 'mediaEnded', kind });
    };
    const p = el.play();
    if (p && p.catch) p.catch(() => { if (ind) ind.classList.remove('on'); });
  }

  function attachVideo(el) {
    const box = currentEl && $('.qmedia', currentEl);
    if (!box || box.contains(el)) return;
    box.innerHTML = '';
    el.controls = false;
    box.appendChild(el);
    const body = $('.qbody', currentEl);
    body.classList.add('has-media', 'video-big');
  }

  // ---------- helpers ----------
  function photo(c, i) {
    if (c && c.photo) return c.photo;
    const colors = ['#ff5f6d', '#00c6ff', '#f7b733', '#2ee59d', '#b06ab3', '#ff9f1c'];
    const letter = esc(((c && c.name) || '?').trim().charAt(0).toUpperCase());
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${colors[i % colors.length]}"/><text x="50" y="66" font-family="Arial Black,Arial" font-size="48" fill="#fff" text-anchor="middle">${letter}</text></svg>`;
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }
  const name = (i) => (S && S.contestants[i] ? S.contestants[i].name : '');
  function ranked() {
    return S.contestants.map((c, i) => ({ ...c, i })).sort((a, b) => b.score - a.score || a.i - b.i);
  }

  const TROPHY = `<svg class="trophy" viewBox="0 0 200 200"><defs><linearGradient id="tg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".5" stop-color="#ffcc33"/><stop offset="1" stop-color="#b8860b"/></linearGradient></defs>
    <path d="M55 20h90v40c0 35-20 60-45 60S55 95 55 60z" fill="url(#tg)" stroke="#8a6508" stroke-width="4"/>
    <path d="M55 35H25c0 30 15 45 35 48M145 35h30c0 30-15 45-35 48" fill="none" stroke="url(#tg)" stroke-width="10" stroke-linecap="round"/>
    <rect x="88" y="118" width="24" height="30" fill="url(#tg)"/><rect x="60" y="148" width="80" height="18" rx="6" fill="url(#tg)" stroke="#8a6508" stroke-width="3"/>
    <rect x="48" y="166" width="104" height="20" rx="6" fill="#b8860b" stroke="#8a6508" stroke-width="3"/>
    <path d="M100 40l7 15 16 2-12 11 3 16-14-8-14 8 3-16-12-11 16-2z" fill="#fff" opacity=".85"/></svg>`;
  const CROWN = `<svg class="crown" viewBox="0 0 200 130"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset="1" stop-color="#e0a100"/></linearGradient></defs>
    <path d="M10 110L20 25l45 45 35-60 35 60 45-45 10 85z" fill="url(#cg)" stroke="#8a6508" stroke-width="5" stroke-linejoin="round"/>
    <circle cx="20" cy="25" r="10" fill="#ff3d8b"/><circle cx="100" cy="10" r="10" fill="#19e3c4"/><circle cx="180" cy="25" r="10" fill="#ff3d8b"/>
    <rect x="10" y="100" width="180" height="22" rx="6" fill="#e0a100" stroke="#8a6508" stroke-width="4"/></svg>`;

  // ---------- screen builders ----------
  const B = {};

  B.title = {
    build(el) {
      const stars = Array.from({ length: 34 }, () => `<i style="left:${Math.random() * 100}%;top:${Math.random() * 100}%;animation-delay:${(Math.random() * 2.4).toFixed(2)}s"></i>`).join('');
      const bulbs = Array.from({ length: 40 }, () => '<b></b>').join('');
      el.innerHTML = `<div class="title-stars">${stars}</div><div class="marquee top">${bulbs}</div><div class="marquee bottom">${bulbs}</div>
        <div class="title-wrap"><div class="title-pre">Welcome to</div><div class="title-main">${esc(S.show.name)}</div></div>`;
    }
  };

  B.contestants = {
    build(el) {
      el.innerHTML = `<div class="kicker rise">Tonight's players</div><div class="heading rise">Meet the Contestants</div>
        <div class="cards">${S.contestants.map((c, i) => `<div class="ccard" data-i="${i}"><div class="spot"></div><img class="photo" src="${esc(photo(c, i))}" alt=""><div class="cname">${esc(c.name)}</div><div class="cseat">Player ${i + 1}</div></div>`).join('')}</div>`;
    },
    update(el) { revealUpTo(el, '.ccard', S.screen.step); }
  };

  function revealUpTo(el, sel, step) {
    el.querySelectorAll(sel).forEach((card, i) => {
      card.classList.toggle('latest', i === step);
      if (i <= step && !card.classList.contains('revealed')) {
        card.classList.add('revealed', 'enter');
      } else if (i > step) {
        card.classList.remove('revealed', 'enter');
      }
    });
  }

  B.join = {
    build(el) {
      el.innerHTML = `<div class="kicker rise">Contestants, grab your phones</div><div class="heading rise">Join the Buzzers</div>
        <div class="join"><div class="join-qr pop"></div><div class="join-side"><div class="join-step">Scan the code with your phone camera, then tap your name.</div>
        <div class="join-url"></div><div class="join-players"></div></div></div>`;
      fetch('/api/join').then((r) => r.json()).then((j) => {
        $('.join-qr', el).innerHTML = j.qr;
        $('.join-url', el).textContent = j.buzzUrl;
      }).catch(() => {});
    },
    update(el) {
      const seats = (presence && presence.seats) || [];
      const html = S.contestants.map((c, i) => `<div class="jp ${seats[i] ? 'on' : ''}"><img src="${esc(photo(c, i))}" alt=""><div class="nm">${esc(c.name)}</div><div class="st">${seats[i] ? 'Ready ✓' : 'Waiting…'}</div></div>`).join('');
      const box = $('.join-players', el);
      if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
    }
  };

  B.categories = {
    build(el) {
      const cats = S.categories || [];
      el.innerHTML = `<div class="kicker rise">Round 1</div><div class="heading rise">Tonight's Categories</div>
        <div class="catrow" style="grid-template-columns:repeat(${cats.length},1fr)">${cats.map((c, i) => `<div class="catcard" data-i="${i}"><div class="face"></div><div class="backface">?</div></div>`).join('')}</div>`;
    },
    update(el) {
      el.querySelectorAll('.catcard .face').forEach((f, i) => { if (S.categories[i]) f.textContent = S.categories[i]; });
      revealUpTo(el, '.catcard', S.screen.step - 1);
    }
  };

  B.board = {
    build(el, prevKind) {
      el.classList.add('with-scorebar');
      const board = S.board || [];
      const rows = Math.max(...board.map((c) => c.tiles.length));
      const entering = prevKind !== 'question' && prevKind !== 'board';
      let html = '';
      board.forEach((c, ci) => { html += `<div class="bhead" style="grid-column:${ci + 1};grid-row:1;animation-delay:${ci * 0.08}s">${esc(c.name)}</div>`; });
      board.forEach((c, ci) => c.tiles.forEach((t, ri) => {
        const key = `${ci}-${ri}`;
        const just = prevKind === 'question' && S.lastPlayed === key;
        html += `<div class="tile ${t.played ? 'played' : ''} ${just ? 'just' : ''}" style="grid-column:${ci + 1};grid-row:${ri + 2};animation-delay:${(0.4 + ri * 0.09 + ci * 0.05).toFixed(2)}s">${t.played && !just ? '' : t.value}</div>`;
      }));
      el.innerHTML = `<div class="board ${entering ? 'enter' : ''}" style="grid-template-columns:repeat(${board.length},1fr);grid-template-rows:150px repeat(${rows},118px)">${html}</div>`;
    }
  };

  // Shown when the double points tile is picked, until the host shows the question.
  B.splash = {
    build(el) {
      const q = S.question;
      const title = q.multiplier === 2 ? 'Double<br>Points' : `${esc(q.multiplier)}&times;<br>Points`;
      el.innerHTML = `<div class="dbl"><div class="dbl-rays"></div><div class="dbl-title">${title}</div>
        <div class="dbl-stake rise" style="animation-delay:.7s">Win or lose ${Math.abs(q.points).toLocaleString()}</div>
        <div class="dbl-rule rise" style="animation-delay:1s">First buzz only &middot; No steals</div></div>`;
      confetti(1800);
    }
  };

  B.question = {
    build(el) {
      el.classList.add('with-scorebar');
      const q = S.question;
      el.innerHTML = `<div class="qtop"><div class="qcat">${esc(q.category)}</div><div class="qval">${q.double ? '<span class="dbl-tag">Double points</span>' : ''}${fmtScore(q.value)}</div></div>
        <div class="audio-ind"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="qbody"><div class="qtext"></div><div class="qmedia"></div></div>
        <div class="qparts"></div>
        <div class="qans-slot"></div>
        <div class="qstatus"></div>`;
    },
    update(el) {
      const q = S.question;
      const body = $('.qbody', el);
      const box = $('.qmedia', el);
      // question text (picture-first questions get it when the host shows it)
      const qt = $('.qtext', el);
      const text = q.text || '';
      if (qt.dataset.text !== text) {
        qt.dataset.text = text;
        qt.textContent = text;
        qt.classList.remove('pop');
        if (text) { void qt.offsetWidth; qt.classList.add('pop'); }
      }
      body.classList.toggle('no-text', !text);
      // image (only once the host presses "Show image")
      if (q.image && !box.querySelector('img')) {
        const img = document.createElement('img');
        img.src = q.image;
        box.innerHTML = '';
        box.appendChild(img);
        body.classList.add('has-media');
      } else if (!q.image && box.querySelector('img')) {
        box.innerHTML = '';
        body.classList.remove('has-media');
      }
      if (q.video && media[q.video] && !box.contains(media[q.video])) attachVideo(media[q.video]);
      // multi-part answers: how many there are, then each part as it is found
      const pe = $('.qparts', el);
      const pp = q.parts;
      // nothing shows until the first part is found
      const psig = pp && pp.found.length && !q.revealed ? JSON.stringify(pp) : '';
      if (pe.dataset.sig !== psig) {
        const before = pe.dataset.sig ? JSON.parse(pe.dataset.sig).found.length : 0;
        pe.dataset.sig = psig;
        pe.innerHTML = !psig ? '' : `<div class="qparts-head">${pp.found.length} of ${pp.total} found &middot; ${fmtScore(pp.left)} points left</div>
          <div class="qparts-list">${pp.found.map((x, i) => `<span class="qpart ${i >= before ? 'pop' : ''}"><b>${esc(x.text)}</b><small>${esc(name(x.seat))}</small></span>`).join('')}</div>`;
      }
      // answer
      const slot = $('.qans-slot', el);
      if (q.revealed && !slot.innerHTML) {
        slot.innerHTML = `<div class="qanswer">${q.answerImage ? `<img src="${esc(q.answerImage)}" alt="">` : ''}<div><div class="lbl">ANSWER</div><div class="txt">${esc(q.answer)}</div></div></div>`;
        if (body.classList.contains('video-big')) body.classList.remove('video-big');
      } else if (!q.revealed && slot.innerHTML) slot.innerHTML = '';
      // status
      const st = $('.qstatus', el);
      const b = S.buzz;
      let sig; let html;
      if (b.by !== null && !q.revealed && !q.result) {
        sig = 'by' + b.by;
        html = `<div class="buzzed"><img src="${esc(photo(S.contestants[b.by], b.by))}" alt=""><div><div class="sub">Buzzed in</div><div class="nm">${esc(name(b.by))}</div></div></div>`;
      } else if (q.result && q.result.correct) {
        sig = 'correct';
        html = `<div class="pill open" style="animation:none">${q.result.shared ? 'All found!' : `${esc(name(q.result.seat))} got it!`}</div>`;
      } else if (q.revealed) {
        sig = 'revealed'; html = '';
      } else if (q.result) {
        sig = 'missed' + q.result.seat; html = `<div class="pill miss">${esc(name(q.result.seat))} missed it</div>`;
      } else if (b.open) {
        sig = 'open'; html = '<div class="pill open">Buzzers open!</div>';
      } else if (b.lockedOut.length >= S.contestants.length) {
        sig = 'allmiss'; html = '<div class="pill miss">Nobody got it</div>';
      } else {
        sig = 'wait'; html = '';
      }
      if (st.dataset.sig !== sig) { st.dataset.sig = sig; st.innerHTML = html; }
      body.classList.toggle('long', text.length > 140);
      body.classList.toggle('revealed', !!q.revealed);
    }
  };

  function standingsHtml() {
    const r = ranked();
    const max = Math.max(1, ...r.map((x) => Math.abs(x.score)));
    return `<div class="standings">${r.map((c, k) => {
      const w = Math.max(18, Math.round((Math.max(0, c.score) / max) * 100));
      return `<div class="srow rise ${k === 0 && c.score === r[0].score ? 'first' : ''}" style="animation-delay:${0.2 + k * 0.15}s"><div class="bar" style="width:${w}%;animation-delay:${0.4 + k * 0.15}s"></div>
        <div class="rank">${r.findIndex((x) => x.score === c.score) + 1}</div><img src="${esc(photo(c, c.i))}" alt=""><div class="nm">${esc(c.name)}</div><div class="sc">${fmtScore(c.score)}</div></div>`;
    }).join('')}</div>`;
  }

  B.r1standings = {
    build(el) { el.innerHTML = `<div class="kicker rise">That's the board!</div><div class="heading rise">End of Round 1</div>${standingsHtml()}`; },
    update(el) { const s = $('.standings', el); const sig = JSON.stringify(S.contestants); if (el.dataset.sig && el.dataset.sig !== sig) s.outerHTML = standingsHtml(); el.dataset.sig = sig; }
  };

  B.r2intro = {
    build(el) {
      el.innerHTML = S.fq
        ? `<div class="blindfold">🎯</div><div class="kicker rise">Round 2</div><div class="heading rise">The Final Question</div>
          <div class="kicker rise" style="animation-delay:.3s;margin-top:10px">Place your wager on your phone</div>
          <div class="wagers rise" style="animation-delay:.5s"></div>`
        : `<div class="blindfold">🙈</div><div class="kicker rise">Round 2</div><div class="heading rise">Guess Who Am I</div>
          <div class="wagers rise" style="animation-delay:.5s"></div>`;
    },
    update(el) {
      const html = S.contestants.map((c, i) => {
        const mine = S.r2.turns.filter((t) => t.seat === i);
        if (!mine.length) return '';
        const done = mine.every((t) => t.wagered);
        return `<div class="jp ${done ? 'on' : ''}"><img src="${esc(photo(c, i))}" alt=""><div class="nm">${esc(c.name)}</div><div class="st">${done ? 'Wager locked ✓' : 'Wagering…'}</div></div>`;
      }).join('');
      const box = $('.wagers', el);
      if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
    }
  };

  // The audience sees the mystery person; hints appear underneath as the host reveals them.
  B.r2turn = {
    build(el) {
      el.classList.add('with-scorebar');
      const i = S.screen.step;
      const t = S.r2.turns[i];
      const c = S.contestants[t.seat];
      el.innerHTML = `<div class="r2-top rise">Round 2 · Guess Who Am I · Turn ${i + 1} of ${S.r2.turns.length}</div>
        <div class="r2"><div class="r2-player rise"><img class="photo" src="${esc(photo(c, t.seat))}" alt=""><div class="cname">${esc(c.name)}</div><div class="r2-wager"></div><div class="guesses"></div><div class="r2-status"></div></div>
        <div class="r2-main"><div class="r2-pic"></div><div class="r2-under"><div class="r2-hints"></div><div class="r2-verdict"></div></div></div></div>`;
    },
    update(el) {
      const t = S.r2.turns[S.screen.step];
      const c = S.contestants[t.seat];
      // the amount is never shown here: it is revealed at the end of the round
      $('.r2-wager', el).innerHTML = t.wagered ? 'Wager <b>🔒</b>' : 'Wager <b>…</b>';

      const g = $('.guesses', el);
      const gsig = String(t.guesses.length) + (t.result || '');
      if (g.dataset.sig !== gsig) {
        const prev = Number(g.dataset.n || 0);
        g.dataset.sig = gsig; g.dataset.n = t.guesses.length;
        g.innerHTML = Array.from({ length: S.r2.maxGuesses }, (_, k) => {
          const used = k < t.guesses.length;
          const right = used && t.guesses[k];
          return `<i class="${used && !right ? 'used' : ''} ${used && k === t.guesses.length - 1 && t.guesses.length > prev ? 'new' : ''}">${used ? (right ? '✓' : '✕') : '?'}</i>`;
        }).join('');
      }
      const left = S.r2.maxGuesses - t.guesses.length;
      $('.r2-status', el).textContent = t.result ? '' : !t.wagered ? 'Placing a wager…' : t.hintsShown === 0 ? 'Blindfold on!' : `${left} guess${left === 1 ? '' : 'es'} left`;

      const pic = $('.r2-pic', el);
      const psig = t.image || 'hidden';
      if (pic.dataset.sig !== psig) {
        pic.dataset.sig = psig;
        pic.innerHTML = t.image ? `<img src="${esc(t.image)}" alt="">` : `<div class="r2-mystery"><b>?</b><span>${esc(c.name)}, blindfold on!</span></div>`;
      }

      const hints = $('.r2-hints', el);
      const verdict = $('.r2-verdict', el);
      if (t.result) {
        $('.r2', el).classList.add('done');
        if (!verdict.innerHTML) {
          const win = t.result === 'win';
          hints.innerHTML = '';
          verdict.innerHTML = `<div class="r2-answer">${esc(t.answer)}</div>
            <div class="stamp ${win ? 'win' : 'lose'}">${win ? 'Correct!' : (t.reason === 'out of hints' ? 'Out of hints' : t.reason === 'turn ended' ? 'Time\u2019s up' : 'Out of guesses')}</div>
            `;
          if (!win) $('.r2-player', el).classList.add('lose-anim');
          else confetti(4000);
        }
        return;
      }
      $('.r2', el).classList.remove('done');
      verdict.innerHTML = '';
      $('.r2-player', el).classList.remove('lose-anim');
      // append only the new hints so earlier ones do not re-animate
      while (hints.children.length > t.hints.length) hints.lastElementChild.remove();
      for (let k = hints.children.length; k < t.hints.length; k++) {
        const d = document.createElement('div');
        d.className = 'r2-hint';
        d.innerHTML = `<b>${k + 1}</b><span>${esc(t.hints[k])}</span>`;
        hints.appendChild(d);
      }
      hints.classList.toggle('many', t.hints.length > 5);
    }
  };

  // Final question: the rules first (while the host explains), then the question, then the answer
  // with everyone's guess and who was closest. Wager amounts stay hidden until the wager reveal.
  B.r2final = {
    build(el) {
      el.innerHTML = `<div class="sd pop">Final Question</div>
        <div class="sd-q"></div><div class="tb-answer"></div><div class="wagers"></div>`;
    },
    update(el) {
      const fq = S.fq || {};
      const unit = fq.unit ? ` ${fq.unit}` : '';
      const qEl = $('.sd-q', el);
      const qSig = fq.shown ? 'q' : 'rules';
      if (qEl.dataset.sig !== qSig) {
        qEl.dataset.sig = qSig;
        qEl.innerHTML = fq.shown
          ? `<span class="pop" style="display:inline-block">${esc(fq.question)}</span>`
          : `<div class="fq-rules pop"><div>Everyone answers the same question on their phone.</div>
              <div><b>Closest guess wins</b> their wager.</div><div>Everyone else <b>loses</b> theirs.</div>
              <div class="fq-small">Equally close? You all win.</div></div>`;
      }
      const ans = $('.tb-answer', el);
      const aHtml = fq.revealed ? `<div class="qanswer"><div><div class="lbl">THE ANSWER</div><div class="txt">${esc(Number(fq.answer).toLocaleString())}${esc(unit)}</div></div></div>` : '';
      if (ans.dataset.sig !== aHtml) { ans.dataset.sig = aHtml; ans.innerHTML = aHtml; }
      const html = S.r2.turns.map((t) => {
        const i = t.seat;
        const c = S.contestants[i];
        let cls = ''; let st;
        if (fq.revealed) {
          const g = (fq.guesses || []).find((x) => x.seat === i);
          st = g && g.value !== null ? `<span class="tb-guess">${esc(Number(g.value).toLocaleString())}${esc(unit)}</span>` : 'No answer';
          if ((fq.closest || []).includes(i)) { cls = 'win'; st += '<div>Closest!</div>'; } else cls = 'lost';
        } else if (fq.shown) {
          const done = (fq.submitted || []).includes(i);
          cls = done ? 'on' : ''; st = done ? 'Locked in ✓' : 'Thinking…';
        } else {
          cls = t.wagered ? 'on' : ''; st = t.wagered ? 'Wager locked ✓' : 'Wagering…';
        }
        return `<div class="jp ${cls}"><img src="${esc(photo(c, i))}" alt=""><div class="nm">${esc(c.name)}</div><div class="st">${st}</div></div>`;
      }).join('');
      const box = $('.wagers', el);
      if (box.dataset.sig !== html) {
        const celebrate = fq.revealed && box.dataset.won !== '1';
        box.dataset.sig = html; box.innerHTML = html;
        if (celebrate) { box.dataset.won = '1'; confetti(4000); }
      }
    }
  };

  // Every wager stays face down until the host reveals it, in the host's chosen order.
  B.r2reveal = {
    build(el) {
      el.innerHTML = `<div class="kicker rise">Round 2</div><div class="heading rise">The Wager Reveal</div>
        <div class="reveals">${S.r2.turns.map((t, i) => {
          const c = S.contestants[t.seat];
          return `<div class="rv rise" style="animation-delay:${0.2 + i * 0.15}s"><div class="rv-card"><img src="${esc(photo(c, t.seat))}" alt=""><div class="nm">${esc(c.name)}</div><div class="lbl">Wager</div><div class="amt">?</div><div class="res"></div><div class="lbl">Score</div><div class="sc">${fmtScore(c.score)}</div></div></div>`;
        }).join('')}</div>`;
      el.querySelectorAll('.rv-card').forEach((card, i) => { card.dataset.score = S.contestants[S.r2.turns[i].seat].score; });
    },
    update(el) {
      const spot = S.r2.spot;
      const spotOpen = spot !== null && S.r2.turns[spot] && !S.r2.turns[spot].revealed;
      el.querySelectorAll('.rv-card').forEach((card, i) => {
        const t = S.r2.turns[i];
        const score = S.contestants[t.seat].score;
        card.classList.toggle('lit', spot === i);
        card.classList.toggle('dim', spotOpen && spot !== i);
        const was = card.dataset.revealed === '1';
        if (t.revealed && !was) {
          card.dataset.revealed = '1';
          const win = t.result === 'win';
          card.classList.add(win ? 'win' : 'lose');
          $('.amt', card).textContent = fmtScore(t.wager);
          $('.res', card).innerHTML = `<b>${S.fq ? (win ? 'Closest' : 'Not closest') : (win ? 'Correct' : 'Missed')}</b> ${t.delta >= 0 ? '+' : '−'}${Math.abs(t.delta).toLocaleString()}`;
          if (win && spot === i) confetti(2500);
        } else if (!t.revealed && was) {
          card.dataset.revealed = '';
          card.classList.remove('win', 'lose');
          $('.amt', card).textContent = '?';
          $('.res', card).innerHTML = '';
        }
        const old = Number(card.dataset.score);
        if (old !== score) { card.dataset.score = score; animateNumber($('.sc', card), old, score); }
      });
    }
  };

  // The finale screens are redrawn if the host corrects a score while they are up.
  const resultSig = () => JSON.stringify([S.winner, S.contestants.map((c) => c.score)]);

  B.final = {
    build(el) {
      el.dataset.sig = resultSig();
      const tie = S.top.length > 1 && S.winner === null;
      el.innerHTML = `<div class="kicker rise">The results are in</div><div class="heading rise">Final Standings</div>${standingsHtml()}${tie ? `<div class="tie-banner">We have a tie!</div>` : ''}`;
    },
    update(el) { if (el.dataset.sig !== resultSig()) this.build(el); }
  };

  B.tiebreak = {
    build(el) {
      el.innerHTML = `<div class="sd pop">Tiebreaker</div><div class="kicker" style="margin-top:6px">Closest guess wins</div><div class="sd-q"></div><div class="tb-answer"></div><div class="wagers"></div>`;
    },
    update(el) {
      const tb = S.tb || {};
      const unit = tb.unit ? ` ${tb.unit}` : '';
      const qEl = $('.sd-q', el);
      if (qEl.dataset.idx !== String(tb.idx)) { qEl.dataset.idx = tb.idx; qEl.innerHTML = tb.question ? `<span class="pop" style="display:inline-block">${esc(tb.question)}</span>` : 'The host will decide the winner!'; }
      const ans = $('.tb-answer', el);
      const aHtml = tb.revealed ? `<div class="qanswer"><div><div class="lbl">THE ANSWER</div><div class="txt">${esc(Number(tb.answer).toLocaleString())}${esc(unit)}</div></div></div>` : '';
      if (ans.dataset.sig !== aHtml) { ans.dataset.sig = aHtml; ans.innerHTML = aHtml; }
      const html = (tb.seats || []).map((i) => {
        const c = S.contestants[i];
        let cls = ''; let st;
        if (tb.revealed) {
          const g = (tb.guesses || []).find((x) => x.seat === i);
          st = g && g.value !== null ? `<span class="tb-guess">${esc(Number(g.value).toLocaleString())}${esc(unit)}</span>` : 'No answer';
          if (tb.winnerSeat === i) { cls = 'win'; st += '<div>Winner!</div>'; }
          else if (tb.winnerSeat !== null) cls = 'lost';
          else if ((tb.closest || []).includes(i)) { cls = 'on'; st += '<div>Dead heat!</div>'; }
        } else {
          const done = (tb.submitted || []).includes(i);
          cls = done ? 'on' : ''; st = done ? 'Locked in ✓' : 'Thinking…';
        }
        return `<div class="jp ${cls}"><img src="${esc(photo(c, i))}" alt=""><div class="nm">${esc(c.name)}</div><div class="st">${st}</div></div>`;
      }).join('');
      const box = $('.wagers', el);
      if (box.dataset.sig !== html) {
        const celebrate = tb.revealed && tb.winnerSeat !== null && box.dataset.won !== String(tb.idx);
        box.dataset.sig = html; box.innerHTML = html;
        if (celebrate) { box.dataset.won = tb.idx; confetti(4000); }
      }
    }
  };

  B.winner = {
    update(el) { if (el.dataset.sig !== resultSig()) this.build(el); },
    build(el) {
      el.dataset.sig = resultSig();
      const winners = S.winner !== null ? [S.winner] : S.top;
      const w = winners[0];
      const c = S.contestants[w];
      const multi = winners.length > 1;
      el.innerHTML = `${TROPHY}
        ${multi ? `<div class="cards" style="margin-top:20px">${winners.map((i) => `<div class="winner-photo"><img class="photo" style="width:300px;height:300px" src="${esc(photo(S.contestants[i], i))}" alt="">${CROWN}</div>`).join('')}</div>`
          : `<div class="winner-photo"><img class="photo" src="${esc(photo(c, w))}" alt="">${CROWN}</div>`}
        <div class="champ">${multi ? winners.map(name).map(esc).join(' & ') : esc(c.name)}</div>
        <div class="champ-sub">${multi ? 'Co-champions' : 'Champion'} of ${esc(S.show.name)}</div>`;
      setTimeout(() => confetti(9000), 1400);
    }
  };

  // ---------- main render ----------
  function screenId(v) {
    if (v.question) return (v.question.splash ? 'splash:' : 'q:') + v.question.key;
    const n = v.screen.name;
    if (n === 'r2turn') return `${n}:${v.screen.step}`;
    return n;
  }

  function render() {
    if (!S) return;
    const id = screenId(S);
    const kind = S.question ? (S.question.splash ? 'splash' : 'question') : S.screen.name;
    const b = B[kind];
    if (!b) return;
    if (id !== currentId) {
      const prevKind = currentKind;
      const el = document.createElement('div');
      el.className = 'screen in';
      if (currentEl) {
        const old = currentEl;
        old.classList.remove('in');
        old.classList.add('out');
        setTimeout(() => old.remove(), 500);
      }
      if (prevKind === 'question' && kind !== 'question') stopAllMedia();
      if (prevKind === 'splash') { parts = []; confettiUntil = 0; } // keep the question clear
      screensEl.appendChild(el);
      currentEl = el;
      currentId = id;
      currentKind = kind;
      b.build(el, prevKind);
    }
    if (b.update) b.update(currentEl);
    document.body.classList.toggle('beams', ['title', 'contestants', 'join', 'winner', 'r2intro', 'r2reveal', 'splash'].includes(kind));
    renderScorebar(kind);
    renderOverlays();
  }

  let chipScores = [];
  function renderScorebar(kind) {
    const show = ['board', 'question', 'r2turn'].includes(kind);
    scorebar.classList.toggle('show', show);
    if (scorebar.children.length !== S.contestants.length || scorebar.dataset.names !== S.contestants.map((c) => c.name + c.photo).join('|')) {
      scorebar.dataset.names = S.contestants.map((c) => c.name + c.photo).join('|');
      scorebar.innerHTML = S.contestants.map((c, i) => `<div class="chip"><img src="${esc(photo(c, i))}" alt=""><div><div class="nm">${esc(c.name)}</div><div class="sc">${fmtScore(c.score)}</div></div></div>`).join('');
      chipScores = S.contestants.map((c) => c.score);
    }
    const b = S.buzz;
    const inQ = kind === 'question';
    [...scorebar.children].forEach((chip, i) => {
      const sc = S.contestants[i].score;
      const scEl = $('.sc', chip);
      if (chipScores[i] !== sc) {
        animateNumber(scEl, chipScores[i], sc);
        chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump');
        chipScores[i] = sc;
      }
      scEl.classList.toggle('neg', sc < 0);
      chip.classList.toggle('buzz', inQ && b.by === i);
      chip.classList.toggle('out', inQ && (b.lockedOut.includes(i) || (b.eligible && !b.eligible.includes(i))));
    });
  }

  function animateNumber(el, from, to) {
    const t0 = performance.now();
    const dur = 700;
    function step(t) {
      const k = Math.min(1, (t - t0) / dur);
      const v = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      el.textContent = fmtScore(v);
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  let qrLoaded = false;
  function renderOverlays() {
    const t = $('#testOverlay');
    t.classList.toggle('on', !!S.buzzTest);
    if (S.buzzTest) {
      const b = S.buzz;
      const sig = `${b.by}`;
      if (t.dataset.sig !== sig) {
        t.dataset.sig = sig;
        t.innerHTML = `<div class="heading" style="margin:0">Buzzer Test</div>${b.by !== null
          ? `<div class="buzzed"><img src="${esc(photo(S.contestants[b.by], b.by))}" alt=""><div><div class="sub">Buzzed first</div><div class="nm">${esc(name(b.by))}</div></div></div>`
          : '<div class="pill open">Everyone: press your buzzer!</div>'}`;
      }
    } else t.dataset.sig = '';
    const q = $('#qrOverlay');
    const qrOn = !!S.showJoinQR && S.screen.name !== 'join';
    q.classList.toggle('on', qrOn);
    if (qrOn && !qrLoaded) {
      qrLoaded = true;
      fetch('/api/join').then((r) => r.json()).then((j) => {
        q.innerHTML = `<div class="t">Join as a contestant</div>${j.qr}<div class="u">${esc(j.buzzUrl)}</div>`;
      }).catch(() => { qrLoaded = false; });
    }
  }

  // ---------- events ----------
  function showFlash(ev) {
    const f = $('#flash');
    const n = ev.seat !== undefined && ev.seat !== null ? name(ev.seat) : '';
    const d = ev.delta ? `${ev.delta > 0 ? '+' : '−'}${Math.abs(ev.delta).toLocaleString()}` : '';
    const small = ev.label ? ev.label : [n, d].filter(Boolean).join('  ');
    f.innerHTML = `<div class="flash-card ${ev.kind}"><div class="big">${ev.kind === 'correct' ? 'Correct!' : 'Wrong!'}</div>${small ? `<div class="small">${esc(small)}</div>` : ''}</div>`;
    clearTimeout(showFlash.t);
    showFlash.t = setTimeout(() => { f.innerHTML = ''; }, 1900);
  }

  function onEvent(ev) {
    if (ev.type === 'sfx') playSfx(ev.name);
    else if (ev.type === 'flash') showFlash(ev);
    else if (ev.type === 'media') {
      if (ev.cmd === 'play') playQuestionMedia(ev.kind);
      else if (ev.cmd === 'stop') stopAllMedia();
    }
  }

  // ---------- confetti ----------
  const cv = $('#confetti');
  const cx = cv.getContext('2d');
  let parts = [];
  let confettiUntil = 0;
  let raf = null;
  function confetti(ms) {
    confettiUntil = Math.max(confettiUntil, performance.now() + ms);
    if (!raf) raf = requestAnimationFrame(tick);
  }
  const COLORS = ['#ffcc33', '#ff3d8b', '#19e3c4', '#7c4dff', '#2ee59d', '#ffffff', '#ff9f1c'];
  function tick(t) {
    if (t < confettiUntil) {
      for (let k = 0; k < 7; k++) parts.push({ x: Math.random() * 1920, y: -20, vx: (Math.random() - 0.5) * 6, vy: 4 + Math.random() * 6, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, w: 12 + Math.random() * 14, h: 8 + Math.random() * 10, c: COLORS[(Math.random() * COLORS.length) | 0] });
    }
    cx.clearRect(0, 0, 1920, 1080);
    parts = parts.filter((p) => p.y < 1120);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.06; p.r += p.vr;
      cx.save(); cx.translate(p.x, p.y); cx.rotate(p.r); cx.fillStyle = p.c; cx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2))); cx.restore();
    }
    if (parts.length || t < confettiUntil) raf = requestAnimationFrame(tick);
    else { raf = null; cx.clearRect(0, 0, 1920, 1080); }
  }

  // ---------- connection ----------
  // The key is only needed when this page is not open on the laptop itself.
  const KEY = new URLSearchParams(location.search).get('key');
  const conn = window.Makster.connect('display', {
    onOpen() { $('#conn').classList.add('hidden'); },
    onClose() { $('#conn').classList.remove('hidden'); },
    onMessage(m) {
      if (m.type === 'auth' && !m.ok) { $('#authGate').classList.remove('hidden'); return; }
      if (m.type === 'state') {
        $('#authGate').classList.add('hidden');
        const prevRun = S && S.runId;
        S = m.view;
        if (m.view.presence) presence = m.view.presence;
        if (prevRun && prevRun !== S.runId) { currentId = null; }
        preload(S.manifest);
        render();
        // keep any playing media's mute state in sync
        Object.values(media).forEach((el) => { if ('muted' in el && el.tagName !== 'IMG') el.muted = !!S.mute; });
      } else if (m.type === 'presence') { presence = m.presence; render(); }
      else if (m.type === 'event') onEvent(m.event);
    }
  }, KEY ? { key: KEY } : {});

  // ---------- start overlay / fullscreen / cursor ----------
  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  $('#startBtn').addEventListener('click', () => {
    started = true;
    if (AC) AC.resume();
    // Unlock HTML media elements for later programmatic playback.
    Object.values(media).forEach((el) => {
      if (el.tagName === 'AUDIO' || el.tagName === 'VIDEO' || el instanceof Audio) {
        const m = el.muted; el.muted = true;
        const p = el.play(); if (p && p.then) p.then(() => { el.pause(); el.currentTime = 0; el.muted = m; }).catch(() => { el.muted = m; });
      }
    });
    toggleFs();
    $('#startOverlay').classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') toggleFs();
  });
  // When the browser already allows sound (the launcher opens the TV window that way),
  // skip the start click so a reloaded display recovers on its own.
  if (AC) {
    AC.resume().catch(() => {});
    setTimeout(() => {
      if (AC.state === 'running' && !started) {
        started = true;
        $('#startOverlay').classList.add('hidden');
      }
    }, 600);
  }
  let cursorT = null;
  document.addEventListener('mousemove', () => {
    document.body.classList.add('cursor');
    clearTimeout(cursorT);
    cursorT = setTimeout(() => document.body.classList.remove('cursor'), 2000);
  });
  void started;
})();
