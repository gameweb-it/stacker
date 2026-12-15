/* Stacker — PewPlay original. Stop the sliding row dead on top of the
   tower: overhanging blocks fall away, three Perfects regrow a block,
   bank the minor prize on row 8 or push on for the major prize. */
(function () {
  'use strict';
  var W = 640, H = 800, COLS = 7, ROWS = 12, MINOR = 8;
  var CELL_W = 64, CELL_H = 52, X0 = (W - COLS * CELL_W) / 2, TOP_Y = 88;
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var $ = function (id) { return document.getElementById(id); };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var MODES = {
    gentle:  { label: 'Gentle',  base: 2.0, inc: 0.32, saves: 1, mult: 1 },
    classic: { label: 'Classic', base: 2.7, inc: 0.45, saves: 0, mult: 1 },
    turbo:   { label: 'Turbo',   base: 3.3, inc: 0.55, saves: 0, mult: 1.5 }
  };
  /* one band per three rows: colour + pattern + symbol, so the tower
     reads without relying on colour alone */
  var BANDS = [
    { color: '#2ee6c8', dark: '#12967f', symbol: '●' },
    { color: '#9b6bff', dark: '#6a3fd4', symbol: '▬' },
    { color: '#ff6b5e', dark: '#c73e33', symbol: '◆' },
    { color: '#ffb454', dark: '#c47a1e', symbol: '★' }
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
    $('play').classList.remove('hidden');
    $('overlay').classList.add('hidden');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    log('Row 1: stop the three blocks over the middle of the platform.');
    syncHud(); draw();
  }
  function toStart() {
    state = 'start';
    $('overlay').classList.add('hidden');
    $('play').classList.add('hidden');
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
    ctx.fillStyle = 'rgba(16,20,46,.55)';
    ctx.font = '700 19px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(band.symbol, px + CELL_W / 2, py + CELL_H / 2 + 3);
    if (outline) {
      rr(px + 1.5, py + 1.5, CELL_W - 3, CELL_H - 3, 10);
      ctx.strokeStyle = '#f4f7ff'; ctx.lineWidth = 2.5; ctx.stroke();
    }
    ctx.restore();
  }
  function draw() {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    var g = ctx.createLinearGradient(0, 0, 0, H);
    if (light) { g.addColorStop(0, '#232a63'); g.addColorStop(1, '#141a45'); }
    else { g.addColorStop(0, '#161c42'); g.addColorStop(1, '#0b0f2a'); }
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    /* stars */
    ctx.fillStyle = 'rgba(244,247,255,.5)';
    for (var s = 0; s < 42; s++) {
      var sx = (s * 173) % W, sy = (s * 97) % 300;
      ctx.fillRect(sx, sy, 2, 2);
    }
    /* grid + row numbers */
    ctx.strokeStyle = 'rgba(124,92,255,.16)'; ctx.lineWidth = 1;
    for (var c = 0; c <= COLS; c++) {
      ctx.beginPath(); ctx.moveTo(X0 + c * CELL_W, TOP_Y); ctx.lineTo(X0 + c * CELL_W, TOP_Y + ROWS * CELL_H); ctx.stroke();
    }
    ctx.font = '600 13px system-ui, sans-serif'; ctx.textBaseline = 'middle';
    for (var r = 1; r <= ROWS; r++) {
      var y = rowY(r);
      ctx.beginPath(); ctx.moveTo(X0, y + CELL_H); ctx.lineTo(X0 + COLS * CELL_W, y + CELL_H); ctx.stroke();
      ctx.fillStyle = r === MINOR || r === ROWS ? '#ffe45e' : 'rgba(199,206,255,.55)';
      ctx.textAlign = 'right';
      ctx.fillText(String(r), X0 - 10, y + CELL_H / 2);
    }
    /* prize lines */
    [[MINOR, '★ MINOR'], [ROWS, '★ MAJOR']].forEach(function (pz) {
      var y = rowY(pz[0]);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,228,94,.75)'; ctx.lineWidth = 2;
      ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.moveTo(X0 - 4, y); ctx.lineTo(X0 + COLS * CELL_W + 4, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffe45e';
      ctx.font = '800 13px system-ui, sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(pz[1], X0 + COLS * CELL_W + 10, y + CELL_H / 2);
      ctx.restore();
    });
    /* platform */
    var py = TOP_Y + ROWS * CELL_H;
    rr(X0 - 26, py + 2, COLS * CELL_W + 52, 22, 8);
    ctx.fillStyle = '#2a3170'; ctx.fill();
    ctx.save();
    rr(X0 - 26, py + 2, COLS * CELL_W + 52, 22, 8); ctx.clip();
    ctx.fillStyle = 'rgba(255,228,94,.85)';
    for (var k = -2; k < 16; k++) {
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
    /* sliding row + guides */
    if (state === 'play' || state === 'pause' || state === 'choice') {
      var cy = rowY(row);
      ctx.save();
      ctx.strokeStyle = 'rgba(244,247,255,.35)'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 6]);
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
      /* direction arrow */
      ctx.fillStyle = 'rgba(244,247,255,.8)';
      ctx.font = '700 16px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(dir > 0 ? '▶' : '◀', X0 + (visPos + width / 2) * CELL_W, cy - 14);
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
    ctx.font = '800 19px system-ui, sans-serif'; ctx.textAlign = 'center';
    floaters.forEach(function (fl) {
      ctx.globalAlpha = Math.max(0, 1 - fl.t / 1.15);
      ctx.fillStyle = '#ffe45e';
      ctx.fillText(fl.text, fl.x, fl.y);
    });
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /* ---------- input ---------- */
  canvas.addEventListener('pointerdown', function (e) { e.preventDefault(); drop(); });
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
  $('btn-pause').addEventListener('click', function () {
    if (state === 'play') pause(true); else if (state === 'pause') pause(false);
  });
  $('btn-sound').addEventListener('click', function () {
    muted = !muted; lsSet('muted', muted ? '1' : '0'); syncSound();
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
