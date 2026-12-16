/* Stacker — PewPlay original, deep redesign: a daytime building
   site, cream sky and an orange crane whose cable carries the
   sliding row. Zero-bar HUD: mode panel top-left, big Row/Score
   scoreboard top-centre, red fullscreen + pause/sound top-right
   (also in the menu). Tap anywhere, click or Space drops; a ghost
   DROP button shows only on touch screens. Single player, no ping.
   Rules unchanged: overhanging blocks fall away, three Perfects
   regrow a block, bank the minor prize on row 8 or push on. */
(function () {
  'use strict';
  var W = 640, H = 700, COLS = 7, ROWS = 12, MINOR = 8;
  var CELL_W = 72, CELL_H = 52, X0 = (W - COLS * CELL_W) / 2, TOP_Y = 36;
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var $ = function (id) { return document.getElementById(id); };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* full-viewport canvas; the 640x700 tower world is scaled to fit
     under the HUD and centred, the site scene fills the rest */
  var view = { w: 0, h: 0, scale: 1, ox: 0, oy: 0 };
  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    view.w = window.innerWidth; view.h = window.innerHeight;
    canvas.width = Math.round(view.w * dpr);
    canvas.height = Math.round(view.h * dpr);
    view.dpr = dpr;
    var reserve = view.w <= 640 ? 235 : (view.h <= 520 ? 120 : 150);
    view.scale = Math.min(view.w / 662, (view.h - reserve) / H);
    view.ox = (view.w - W * view.scale) / 2;
    view.oy = reserve - 34 + Math.max(0, (view.h - reserve - H * view.scale) / 2);
  }
  window.addEventListener('resize', function () { resize(); if (state !== 'start') draw(); });
  resize();

  var MODES = {
    gentle:  { label: 'Gentle',  base: 2.0, inc: 0.32, saves: 1, mult: 1 },
    classic: { label: 'Classic', base: 2.7, inc: 0.45, saves: 0, mult: 1 },
    turbo:   { label: 'Turbo',   base: 3.3, inc: 0.55, saves: 0, mult: 1.5 }
  };
  /* one band per three rows: colour + pattern + symbol, so the tower
     reads without relying on colour alone */
  var BANDS = [
    { color: '#2a9d8f', dark: '#1c7268', symbol: '●' },
    { color: '#f2b134', dark: '#c47a1e', symbol: '▬' },
    { color: '#e76f51', dark: '#b34a2e', symbol: '◆' },
    { color: '#d93a22', dark: '#a02a16', symbol: '★' }
  ];
  function bandOf(row) { return BANDS[Math.min(3, Math.floor((row - 1) / 3))]; }
  function capOf(row) { return row <= 4 ? 3 : (row <= 8 ? 2 : 1); }
  function speedOf(row) { var M = MODES[mode]; return M.base + M.inc * (row - 1); }
  function rowY(row) { return TOP_Y + (ROWS - row) * CELL_H; }

  function lsGet(k, d) { try { var v = localStorage.getItem('stacker:' + k); return v === null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem('stacker:' + k, v); } catch (e) {} }

  var mode = lsGet('mode', 'classic');
  if (!MODES[mode]) mode = 'classic';
  var muted = lsGet('muted', '0') === '1';
  var best = {}, bestRow = {};
  Object.keys(MODES).forEach(function (m) {
    best[m] = parseInt(lsGet('best:' + m, '0'), 10) || 0;
    bestRow[m] = parseInt(lsGet('bestrow:' + m, '0'), 10) || 0;
  });
  var majors = parseInt(lsGet('majors', '0'), 10) || 0;
  var minors = parseInt(lsGet('minors', '0'), 10) || 0;

  var state = 'start'; // start | play | pause | choice | over
  var tower, row, width, col, dir, visPos, stepAcc, score, streak, bestStreak;
  var perfects, saves, minorPending, pendingGrow, lockT, shake;
  var falling, parts, floaters;
  var lastTs = 0, acc = 0;

  /* ---------- sound (WebAudio, from code) ---------- */
  var AC = null;
  function beep(freq, dur, type, vol, slide, delay) {
    if (muted) return;
    try {
      if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      var o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime + (delay || 0);
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) {}
  }
  var sLock = function (r) { beep(300 + r * 35, 0.12, 'triangle', 0.1, 180 + r * 20); };
  var sPerfect = function (s) { beep(880 + s * 60, 0.14, 'sine', 0.09); beep(1320 + s * 60, 0.18, 'sine', 0.08, null, 0.07); };
  var sFall = function () { beep(520, 0.35, 'sawtooth', 0.05, 110); };
  var sGrow = function () { beep(660, 0.12, 'triangle', 0.09); beep(990, 0.16, 'triangle', 0.09, null, 0.09); };
  var sPrize = function () { [784, 988, 1175, 1568].forEach(function (f, i) { beep(f, 0.22, 'triangle', 0.1, null, i * 0.11); }); };
  var sOver = function () { [392, 330, 262].forEach(function (f, i) { beep(f, 0.26, 'triangle', 0.09, null, i * 0.16); }); };

  /* ---------- helpers ---------- */
  function log(msg) { $('log').textContent = msg; }
  function banner(msg) {
    var b = $('banner'); b.textContent = msg; b.classList.remove('hidden');
    clearTimeout(banner._t); banner._t = setTimeout(function () { b.classList.add('hidden'); }, 1700);
  }
  function addScore(n, x, y, label) {
    var v = Math.round(n * MODES[mode].mult);
    score += v;
    if (x !== undefined) floaters.push({ x: x, y: y, vy: -44, t: 0, text: label || ('+' + v) });
    return v;
  }
  function burst(x, y, color, n) {
    if (reduced) n = Math.min(n, 4);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 170;
      parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, t: 0,
        life: 0.35 + Math.random() * 0.4, color: color, r: 2 + Math.random() * 3 });
    }
  }
  function syncHud() {
    $('mode-name').textContent = MODES[mode].label + (mode === 'turbo' ? ' ×1.5' : '');
    $('stat-row').textContent = Math.min(row, ROWS) + '/' + ROWS;
    $('stat-score').textContent = score;
    var pips = '';
    for (var i = 0; i < width; i++) pips += '■';
    $('stat-width').textContent = pips || '—';
    $('stat-perfect').textContent = streak > 0 ? streak + ' ★' : '0';
  }
  function syncSound() {
    $('btn-sound').setAttribute('aria-pressed', muted ? 'false' : 'true');
    $('btn-sound').setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    $('btn-sound').style.opacity = muted ? '0.45' : '1';
  }
  function syncModeButtons() {
    var btns = document.querySelectorAll('[data-mode]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-mode') === mode;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  function syncRecord() {
    var bits = [];
    if (best[mode] > 0) bits.push(MODES[mode].label + ' best ' + best[mode] + ' (row ' + bestRow[mode] + ')');
    if (minors > 0) bits.push('★ minor ×' + minors);
    if (majors > 0) bits.push('★ major ×' + majors);
    $('record').textContent = bits.length ? bits.join('  ·  ') : 'No prizes yet — row 8 is waiting.';
  }
  function saveRecords() {
    if (score > best[mode]) { best[mode] = score; lsSet('best:' + mode, String(score)); }
    var reached = tower.length;
    if (reached > bestRow[mode]) { bestRow[mode] = reached; lsSet('bestrow:' + mode, String(reached)); }
    lsSet('majors', String(majors));
    lsSet('minors', String(minors));
  }

  /* ---------- game flow ---------- */
  function newRow() {
    width = Math.min(width, capOf(row));
    if (row % 2 === 1) { col = 0; dir = 1; } else { col = COLS - width; dir = -1; }
    visPos = col; stepAcc = 0; lockT = 0;
  }
  function reset() {
    tower = []; row = 1; width = 3; score = 0; streak = 0; bestStreak = 0;
    perfects = 0; saves = MODES[mode].saves; minorPending = false; pendingGrow = false;
    falling = []; parts = []; floaters = []; shake = 0;
    newRow();
  }
  function start() {
    reset();
    state = 'play';
    $('start').classList.add('hidden');
    $('hud-mode').classList.remove('hidden');
    $('scoreboard').classList.remove('hidden');
    $('btn-drop').classList.remove('hidden');
    $('btn-pause').classList.remove('hidden');
    $('overlay').classList.add('hidden');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    log('Row 1: stop the three blocks over the middle of the platform.');
    syncHud(); draw();
  }
  function toStart() {
    state = 'start';
    $('overlay').classList.add('hidden');
    $('hud-mode').classList.add('hidden');
    $('scoreboard').classList.add('hidden');
    $('btn-drop').classList.add('hidden');
    $('btn-pause').classList.add('hidden');
    $('banner').classList.add('hidden');
    $('start').classList.remove('hidden');
    syncRecord();
  }
  function showPanel(eyebrow, name, text, stats, mainLabel, altLabel) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = name;
    $('ov-text').textContent = text;
    var dl = $('ov-stats'); dl.innerHTML = '';
    stats.forEach(function (s) {
      var dt = document.createElement('dt'); dt.textContent = s[0];
      var dd = document.createElement('dd'); dd.textContent = s[1];
      dl.appendChild(dt); dl.appendChild(dd);
    });
    $('ov-main').textContent = mainLabel;
    var alt = $('ov-alt');
    if (altLabel) { alt.textContent = altLabel; alt.classList.remove('hidden'); }
    else alt.classList.add('hidden');
    $('overlay').classList.remove('hidden');
    $('ov-main').focus();
  }
  function pause(on) {
    if (on && state === 'play') {
      state = 'pause';
      showPanel('Paused', 'Tower on hold',
        'Row ' + row + ' of ' + ROWS + ', ' + width + (width === 1 ? ' block' : ' blocks') + ' wide. The row is frozen exactly where you left it.',
        [['Score', score], ['Perfect streak', streak]], 'Resume', 'Restart');
    } else if (!on && state === 'pause') {
      state = 'play';
      $('overlay').classList.add('hidden');
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
  }
  function endGame(kind) {
    state = 'over';
    saveRecords(); syncRecord(); syncHud(); draw();
    var stats = [['Final score', score], ['Height', tower.length + '/' + ROWS + ' rows'],
      ['Perfects', perfects], ['Best (' + MODES[mode].label + ')', best[mode]]];
    if (kind === 'major') {
      sPrize();
      showPanel('★ Major prize', 'Top of the tower!',
        'Twelve rows, one single block at the summit. The machine is yours, champion.', stats, 'Stack again');
    } else if (kind === 'banked') {
      sPrize();
      showPanel('★ Minor prize banked', 'Smart stacking',
        'You took the sure prize on row ' + MINOR + ' instead of risking it all. The major prize will wait.', stats, 'Stack again');
    } else {
      sOver();
      showPanel('Game over', minorPending ? 'So close to the top' : 'The tower stands at row ' + tower.length,
        minorPending
          ? 'You pushed past the minor prize and the tower took it back. Fortune favours the bold — next time.'
          : (tower.length >= MINOR ? 'A fine climb.' : 'Every block that hangs over the edge falls away. Watch the rhythm, then drop.'),
        stats, 'Stack again');
    }
  }
  function drop() {
    if (state !== 'play' || lockT > 0) return;
    var prev = row === 1 ? { x: 2, w: 3 } : tower[row - 2];
    var left, landedW;
    if (row === 1) { left = col; landedW = width; }
    else {
      left = Math.max(col, prev.x);
      landedW = Math.min(col + width, prev.x + prev.w) - left;
    }
    var y = rowY(row);
    if (landedW <= 0) {
      /* total miss: the whole row tumbles */
      for (var i = 0; i < width; i++) spawnFalling(col + i, y, row);
      streak = 0; shake = reduced ? 0 : 10; sFall();
      if (saves > 0) {
        saves--;
        banner('Saved! One more try');
        log('Complete miss — but your save kicks in. Same row, same width, once more.');
        lockT = 0.55;
        newRowKeepWidth();
        syncHud();
        return;
      }
      log('Missed the tower completely on row ' + row + '.');
      lockT = 0.7;
      setTimeout(function () { if (state === 'falling') endGame('fell'); }, reduced ? 150 : 650);
      state = 'falling';
      syncHud();
      return;
    }
    /* overhanging blocks fall */
    var lost = 0;
    for (var j = 0; j < width; j++) {
      var c = col + j;
      if (c < left || c >= left + landedW) { spawnFalling(c, y, row); lost++; }
    }
    if (lost > 0) { sFall(); shake = reduced ? 0 : 5; }
    var perfect = lost === 0 && (width === prev.w ? col === prev.x : true);
    tower.push({ x: left, w: landedW });
    var cx = X0 + (left + landedW / 2) * CELL_W;
    addScore(landedW * 10 * row, cx, y - 6);
    if (perfect) {
      streak++; perfects++;
      if (streak > bestStreak) bestStreak = streak;
      addScore(20 * row + streak * 10, cx, y - 34, 'PERFECT ★');
      burst(cx, y + CELL_H / 2, bandOf(row).color, 16);
      sPerfect(streak);
      if (streak % 3 === 0) pendingGrow = true;
    } else {
      streak = 0;
      sLock(row);
    }
    var wasRow = row;
    if (row === ROWS) {
      var prize = minorPending ? 2500 : 2000;
      addScore(prize, W / 2, rowY(ROWS) - 30, '★ MAJOR +' + Math.round(prize * MODES[mode].mult));
      majors++;
      if (minorPending) minors++;
      minorPending = false;
      width = landedW;
      log('Row 12 locked — major prize!');
      syncHud(); draw();
      endGame('major');
      return;
    }
    row++;
    width = landedW;
    if (pendingGrow) {
      pendingGrow = false;
      if (width < capOf(row)) {
        width++;
        banner('Three Perfects — a block regrows!');
        sGrow();
      }
    }
    newRow();
    if (wasRow === MINOR && !minorPending) {
      state = 'choice';
      minorPending = true;
      sPrize();
      log('Row ' + MINOR + ' locked — minor prize reached!');
      syncHud(); draw();
      showPanel('★ Minor prize', 'Bank it or push on?',
        'You reached row ' + MINOR + '. Bank the minor prize now for +' +
          Math.round(500 * MODES[mode].mult) + ' and finish, or push on to the top: ' +
          'the major prize pays +' + Math.round(2500 * MODES[mode].mult) +
          ', but if the tower falls you lose the prize money.',
        [['Score so far', score], ['Rows left', ROWS - MINOR + ' (single block from row 9)']],
        'Bank +' + Math.round(500 * MODES[mode].mult), 'Push on!');
      return;
    }
    log('Row ' + wasRow + ' locked, ' + landedW + (landedW === 1 ? ' block' : ' blocks') + ' wide' +
      (perfect ? ' — Perfect!' : (lost ? ', ' + lost + ' fell away.' : '.')) +
      (row === 5 ? ' The machine narrows you to 2.' : '') +
      (row === 9 ? ' Single block from here — good luck.' : ''));
    syncHud();
  }
  function newRowKeepWidth() {
    if (row % 2 === 1) { col = 0; dir = 1; } else { col = COLS - width; dir = -1; }
    visPos = col; stepAcc = 0;
  }
  function spawnFalling(c, y, r) {
    falling.push({ x: X0 + c * CELL_W, y: y, vy: 30, rot: 0,
      vr: (Math.random() - 0.5) * 3.2, band: bandOf(r), alpha: 1 });
  }

  /* ---------- simulation ---------- */
  function step(dt) {
    if (lockT > 0) lockT -= dt;
    if (state === 'play' && lockT <= 0) {
      stepAcc += dt * speedOf(row);
      while (stepAcc >= 1) {
        stepAcc -= 1;
        col += dir;
        if (col <= 0) { col = 0; dir = 1; }
        if (col >= COLS - width) { col = COLS - width; dir = -1; }
      }
    }
    visPos += (col - visPos) * Math.min(1, dt * 22);
    if (Math.abs(col - visPos) < 0.001) visPos = col;
    var i;
    for (i = falling.length - 1; i >= 0; i--) {
      var f = falling[i];
      f.vy += 1500 * dt; f.y += f.vy * dt; f.rot += f.vr * dt;
      if (f.y > H + 80) falling.splice(i, 1);
    }
    for (i = parts.length - 1; i >= 0; i--) {
      var p = parts[i]; p.t += dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt;
      if (p.t > p.life) parts.splice(i, 1);
    }
    for (i = floaters.length - 1; i >= 0; i--) {
      var fl = floaters[i]; fl.t += dt; fl.y += fl.vy * dt;
      if (fl.t > 1.15) floaters.splice(i, 1);
    }
    if (shake > 0) shake = Math.max(0, shake - dt * 26);
  }

  /* ---------- drawing ---------- */
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawBlock(px, py, band, alpha, outline) {
    ctx.save();
    ctx.globalAlpha = alpha === undefined ? 1 : alpha;
    rr(px + 3, py + 3, CELL_W - 6, CELL_H - 6, 9);
    ctx.fillStyle = band.color; ctx.fill();
    rr(px + 3, py + CELL_H - 16, CELL_W - 6, 10, 5);
    ctx.fillStyle = band.dark; ctx.fill();
    rr(px + 8, py + 7, CELL_W - 16, 9, 4);
    ctx.fillStyle = 'rgba(255,255,255,.38)'; ctx.fill();
    ctx.fillStyle = 'rgba(67,48,28,.55)';
    ctx.font = '700 19px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(band.symbol, px + CELL_W / 2, py + CELL_H / 2 + 3);
    if (outline) {
      rr(px + 1.5, py + 1.5, CELL_W - 3, CELL_H - 3, 10);
      ctx.strokeStyle = '#fff7e2'; ctx.lineWidth = 3; ctx.stroke();
    }
    ctx.restore();
  }
  function drawSite(dark) {
    /* screen-space scene: cream sky, sun, clouds, sandy skyline,
       dirt ground with cones and barriers, and the orange crane
       whose trolley cable carries the sliding row */
    var w = view.w, h = view.h;
    var g = ctx.createLinearGradient(0, 0, 0, h);
    if (dark) { g.addColorStop(0, '#4a2f1c'); g.addColorStop(.62, '#7a4a22'); g.addColorStop(1, '#5d3a1a'); }
    else { g.addColorStop(0, '#fdf3da'); g.addColorStop(.55, '#fbe3b2'); g.addColorStop(1, '#f3c87e'); }
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    /* sun + clouds */
    ctx.fillStyle = dark ? '#f2b134' : '#f7b731';
    ctx.beginPath(); ctx.arc(w - 92, 118, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = dark ? 'rgba(253,243,218,.35)' : 'rgba(255,250,235,.92)';
    [[150, 84, 52], [330, 56, 38], [w - 300, 96, 44], [w * .62, 150, 34]].forEach(function (c) {
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], c[2], c[2] * .3, 0, 0, Math.PI * 2);
      ctx.ellipse(c[0] + c[2] * .5, c[1] + 5, c[2] * .62, c[2] * .24, 0, 0, Math.PI * 2);
      ctx.fill();
    });
    var groundY = view.oy + (TOP_Y + ROWS * CELL_H + 26) * view.scale;
    /* distant buildings, sandy silhouettes */
    ctx.fillStyle = dark ? 'rgba(40,24,12,.55)' : 'rgba(217,160,91,.5)';
    var bw = [70, 46, 92, 56, 78, 44, 66, 98, 52, 74, 60, 84];
    var bx = -16;
    for (var i = 0; bx < w + 40; i++) {
      var wid = bw[i % bw.length], hei = 70 + ((i * 53) % 130);
      ctx.fillRect(bx, groundY - hei, wid, hei);
      ctx.fillStyle = dark ? 'rgba(255,214,110,.5)' : 'rgba(255,248,231,.55)';
      for (var wy = groundY - hei + 12; wy < groundY - 14; wy += 22)
        for (var wx = bx + 9; wx < bx + wid - 10; wx += 18)
          if ((wx * 7 + wy * 3) % 5) ctx.fillRect(wx, wy, 8, 10);
      ctx.fillStyle = dark ? 'rgba(40,24,12,.55)' : 'rgba(217,160,91,.5)';
      bx += wid + 14;
    }
    /* dirt ground */
    ctx.fillStyle = dark ? '#4a2c12' : '#d9a05b';
    ctx.fillRect(0, groundY, w, h - groundY);
    ctx.fillStyle = dark ? '#3a2210' : '#c98d45';
    ctx.fillRect(0, groundY, w, 7);
    ctx.fillStyle = dark ? 'rgba(0,0,0,.25)' : 'rgba(120,78,30,.28)';
    for (var d = 0; d < 26; d++) {
      var dx = (d * 173) % Math.max(1, w), dy = groundY + 16 + ((d * 61) % Math.max(8, h - groundY - 22));
      ctx.beginPath(); ctx.ellipse(dx, dy, 14 + (d % 4) * 6, 3.5, 0, 0, Math.PI * 2); ctx.fill();
    }
    /* crane: mast left of the tower, jib over it, cable to the row */
    var towerL = view.ox + X0 * view.scale, towerR = view.ox + (X0 + COLS * CELL_W) * view.scale;
    var mastX = Math.max(26, towerL - 64);
    var jibY = Math.max(96, view.oy + (TOP_Y - 30) * view.scale);
    ctx.strokeStyle = '#e07b24'; ctx.lineCap = 'round';
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(mastX, groundY); ctx.lineTo(mastX, jibY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(mastX - 26, jibY); ctx.lineTo(towerR + 44, jibY); ctx.stroke();
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(mastX, jibY - 26); ctx.lineTo(towerR + 40, jibY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(mastX, jibY - 26); ctx.lineTo(mastX - 26, jibY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(mastX, jibY); ctx.lineTo(mastX, jibY - 26); ctx.stroke();
    /* mast lattice + base */
    ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(194,94,16,.75)';
    for (var ly = jibY + 26; ly < groundY - 8; ly += 34) {
      ctx.beginPath();
      ctx.moveTo(mastX - 7, ly); ctx.lineTo(mastX + 7, ly - 24);
      ctx.moveTo(mastX + 7, ly); ctx.lineTo(mastX - 7, ly - 24);
      ctx.stroke();
    }
    ctx.fillStyle = '#8a6f4d';
    ctx.fillRect(mastX - 22, groundY - 8, 44, 10);
    /* counterweight */
    ctx.fillStyle = '#6e5233';
    ctx.fillRect(mastX - 34, jibY + 2, 20, 26);
    /* trolley + cable down to the sliding row */
    if (state === 'play' || state === 'pause' || state === 'choice') {
      var cxS = view.ox + (X0 + (visPos + width / 2) * CELL_W) * view.scale;
      var cyS = view.oy + rowY(row) * view.scale;
      ctx.strokeStyle = 'rgba(67,48,28,.8)'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(cxS, jibY + 4); ctx.lineTo(cxS, cyS + 2); ctx.stroke();
      ctx.fillStyle = '#43301c';
      ctx.fillRect(cxS - 11, jibY - 4, 22, 10);
      ctx.beginPath(); ctx.arc(cxS, cyS + 5, 4.5, 0, Math.PI * 2); ctx.fill();
    }
    /* cones + barrier at the foot of the site */
    function cone(x, y, s2) {
      ctx.fillStyle = '#e76f51';
      ctx.beginPath(); ctx.moveTo(x, y - 30 * s2); ctx.lineTo(x - 13 * s2, y); ctx.lineTo(x + 13 * s2, y); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff7e2'; ctx.fillRect(x - 8 * s2, y - 17 * s2, 16 * s2, 6 * s2);
      ctx.fillStyle = '#b34a2e'; ctx.fillRect(x - 16 * s2, y - 3 * s2, 32 * s2, 4 * s2);
    }
    cone(Math.max(30, towerL - 118), groundY + 30, 1);
    cone(Math.min(w - 30, towerR + 104), groundY + 34, 1.15);
    cone(Math.min(w - 76, towerR + 158), groundY + 22, .8);
  }
  function draw() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    drawSite(dark);
    ctx.translate(view.ox, view.oy);
    ctx.scale(view.scale, view.scale);
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    /* scaffold grid + row numbers */
    ctx.strokeStyle = dark ? 'rgba(253,243,218,.18)' : 'rgba(140,96,44,.22)'; ctx.lineWidth = 1.4;
    for (var c = 0; c <= COLS; c++) {
      ctx.beginPath(); ctx.moveTo(X0 + c * CELL_W, TOP_Y); ctx.lineTo(X0 + c * CELL_W, TOP_Y + ROWS * CELL_H); ctx.stroke();
    }
    ctx.font = '700 14px system-ui, sans-serif'; ctx.textBaseline = 'middle';
    for (var r = 1; r <= ROWS; r++) {
      var y = rowY(r);
      ctx.beginPath(); ctx.moveTo(X0, y + CELL_H); ctx.lineTo(X0 + COLS * CELL_W, y + CELL_H); ctx.stroke();
      ctx.fillStyle = r === MINOR || r === ROWS ? '#c25e10' : (dark ? 'rgba(253,243,218,.6)' : 'rgba(110,82,51,.75)');
      ctx.textAlign = 'right';
      ctx.fillText(String(r), X0 - 10, y + CELL_H / 2);
    }
    /* prize lines */
    [[MINOR, '★ MINOR'], [ROWS, '★ MAJOR']].forEach(function (pz) {
      var y = rowY(pz[0]);
      ctx.save();
      ctx.strokeStyle = 'rgba(217,58,34,.8)'; ctx.lineWidth = 2.4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath(); ctx.moveTo(X0 - 4, y); ctx.lineTo(X0 + COLS * CELL_W + 4, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#c22f1a';
      ctx.font = '900 14px system-ui, sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(pz[1], X0 + COLS * CELL_W + 10, y + CELL_H / 2);
      ctx.restore();
    });
    /* concrete platform with hazard stripes */
    var py = TOP_Y + ROWS * CELL_H;
    rr(X0 - 26, py + 2, COLS * CELL_W + 52, 22, 6);
    ctx.fillStyle = '#8a6f4d'; ctx.fill();
    ctx.save();
    rr(X0 - 26, py + 2, COLS * CELL_W + 52, 22, 6); ctx.clip();
    ctx.fillStyle = '#f2b134';
    for (var k = -2; k < 18; k++) {
      ctx.beginPath();
      ctx.moveTo(X0 - 26 + k * 36, py + 24);
      ctx.lineTo(X0 - 26 + k * 36 + 18, py + 2);
      ctx.lineTo(X0 - 26 + k * 36 + 30, py + 2);
      ctx.lineTo(X0 - 26 + k * 36 + 12, py + 24);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
    /* tower */
    tower.forEach(function (t, i) {
      for (var j = 0; j < t.w; j++) drawBlock(X0 + (t.x + j) * CELL_W, rowY(i + 1), bandOf(i + 1));
    });
    /* sliding row + drop guides */
    if (state === 'play' || state === 'pause' || state === 'choice') {
      var cy = rowY(row);
      ctx.save();
      ctx.strokeStyle = dark ? 'rgba(253,243,218,.45)' : 'rgba(67,48,28,.4)'; ctx.lineWidth = 1.8; ctx.setLineDash([4, 6]);
      [visPos, visPos + width].forEach(function (gx) {
        ctx.beginPath();
        ctx.moveTo(X0 + gx * CELL_W, cy + CELL_H);
        ctx.lineTo(X0 + gx * CELL_W, Math.min(py, cy + CELL_H * 2.2));
        ctx.stroke();
      });
      ctx.restore();
      for (var j2 = 0; j2 < width; j2++) {
        drawBlock(X0 + (visPos + j2) * CELL_W, cy, bandOf(row), 1, true);
      }
      ctx.fillStyle = dark ? '#fdf3da' : '#43301c';
      ctx.font = '800 17px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(dir > 0 ? '▶' : '◀', X0 + (visPos + width / 2) * CELL_W, cy - 15);
    }
    /* falling blocks */
    falling.forEach(function (f) {
      ctx.save();
      ctx.translate(f.x + CELL_W / 2, f.y + CELL_H / 2);
      ctx.rotate(reduced ? 0 : f.rot);
      drawBlock(-CELL_W / 2, -CELL_H / 2, f.band, 0.92);
      ctx.restore();
    });
    /* particles + floaters */
    parts.forEach(function (p) {
      ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.font = '900 20px system-ui, sans-serif'; ctx.textAlign = 'center';
    floaters.forEach(function (fl) {
      ctx.globalAlpha = Math.max(0, 1 - fl.t / 1.15);
      ctx.fillStyle = '#c25e10';
      ctx.fillText(fl.text, fl.x, fl.y);
    });
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /* ---------- input ---------- */
  canvas.addEventListener('pointerdown', function (e) { if (state === 'play') { e.preventDefault(); drop(); } });
  $('btn-drop').addEventListener('pointerdown', function (e) { e.preventDefault(); drop(); });
  $('btn-play').addEventListener('click', start);
  var modeBtns = document.querySelectorAll('[data-mode]');
  for (var i = 0; i < modeBtns.length; i++) {
    modeBtns[i].addEventListener('click', function () {
      mode = this.getAttribute('data-mode');
      lsSet('mode', mode);
      syncModeButtons(); syncRecord();
    });
  }
  $('btn-pause').addEventListener('click', function (e) {
    e.currentTarget.blur();
    if (state === 'play') pause(true); else if (state === 'pause') pause(false);
  });
  $('btn-sound').addEventListener('click', function (e) {
    e.currentTarget.blur();
    muted = !muted; lsSet('muted', muted ? '1' : '0'); syncSound();
  });
  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe) it hides itself. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', function () { syncFs(); resize(); });
  document.addEventListener('webkitfullscreenchange', function () { syncFs(); resize(); });
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  $('ov-main').addEventListener('click', function () {
    if (state === 'pause') pause(false);
    else if (state === 'choice') {
      addScore(500, W / 2, rowY(MINOR) - 24, '★ MINOR +' + Math.round(500 * MODES[mode].mult));
      minors++; minorPending = false;
      endGame('banked');
    } else start();
  });
  $('ov-alt').addEventListener('click', function () {
    if (state === 'pause') start();
    else if (state === 'choice') {
      state = 'play';
      $('overlay').classList.add('hidden');
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      banner('Pushing on — major prize or nothing!');
      log('Minor prize on the line. Four rows to the top, single block from row 9.');
      syncHud(); draw();
    }
  });
  $('ov-menu').addEventListener('click', toStart);
  document.addEventListener('keydown', function (e) {
    if (e.key === ' ' || e.key === 'Enter') {
      if (state === 'play') { e.preventDefault(); if (!e.repeat) drop(); }
    } else if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; /* Esc leaves fullscreen, no pause */
      if (state === 'play') pause(true);
      else if (state === 'pause') pause(false);
    } else if (e.key === 'm' || e.key === 'M') {
      muted = !muted; lsSet('muted', muted ? '1' : '0'); syncSound();
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state === 'play') pause(true);
  });

  /* ---------- main loop ---------- */
  function frame(ts) {
    requestAnimationFrame(frame);
    if (!lastTs) lastTs = ts;
    var dt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    if (state === 'play' || state === 'falling' || state === 'over' || state === 'choice') {
      acc += dt;
      var h = 1 / 120, guard = 0;
      while (acc >= h && guard < 24) { step(h); acc -= h; guard++; }
    }
    if (state !== 'start') draw();
  }

  reset();
  $('btn-drop').classList.add('hidden');
  syncModeButtons(); syncSound(); syncRecord(); syncHud();
  requestAnimationFrame(frame);

  /* hooks for screenshots/tests */
  window.Stacker = {
    arrange: function (m) {
      if (m && MODES[m]) { mode = m; syncModeButtons(); }
      start();
      if (mode === 'gentle') {
        tower = [{ x: 2, w: 3 }, { x: 2, w: 3 }, { x: 3, w: 2 }, { x: 3, w: 2 }];
        row = 5; width = 2; score = 460; streak = 1;
      } else if (mode === 'turbo') {
        tower = [{ x: 2, w: 3 }, { x: 2, w: 3 }, { x: 2, w: 2 }, { x: 3, w: 2 },
          { x: 3, w: 2 }, { x: 3, w: 2 }, { x: 3, w: 1 }, { x: 3, w: 1 },
          { x: 3, w: 1 }, { x: 3, w: 1 }];
        row = 11; width = 1; score = 3900; streak = 2; minorPending = true;
      } else {
        tower = [{ x: 2, w: 3 }, { x: 2, w: 3 }, { x: 3, w: 2 }, { x: 3, w: 2 },
          { x: 3, w: 2 }, { x: 2, w: 2 }, { x: 3, w: 2 }];
        row = 8; width = 2; score = 1240; streak = 2;
      }
      perfects = streak;
      log(mode === 'turbo' ? 'Row 11: one block from the major prize!'
        : mode === 'gentle' ? 'Row 5: the machine narrows you to 2.'
        : 'Row 8: land it for the minor prize!');
      col = mode === 'turbo' ? 5 : 1; dir = mode === 'turbo' ? -1 : 1;
      visPos = col; stepAcc = 0; lockT = 0;
      syncHud(); draw();
    },
    state: function () {
      return { state: state, mode: mode, row: row, width: width, col: col, dir: dir,
        score: score, streak: streak, perfects: perfects, saves: saves,
        tower: tower.map(function (t) { return { x: t.x, w: t.w }; }),
        minorPending: minorPending, best: best[mode], majors: majors, minors: minors,
        speed: speedOf(Math.min(row, ROWS)) };
    },
    place: function (c) { col = c; visPos = c; stepAcc = 0; draw(); },
    drop: drop,
    start: start
  };
})();
