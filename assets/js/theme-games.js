/* BlueTEXT.in Games theme runtime: cabinet bar, gamepad-to-keyboard bridge,
   optional UI sounds and a rewarded-ads hook. Defensive: every feature checks
   that what it needs exists and never throws. Loads no external resources. */
(function () {
  "use strict";
  var w = window, d = document;
  if (!w || !d || w.__btGamesTheme) return;
  w.__btGamesTheme = true;

  function store(k) { try { return w.localStorage ? w.localStorage.getItem(k) : null; } catch (e) { return null; } }
  function storeSet(k, v) { try { if (w.localStorage) w.localStorage.setItem(k, v); } catch (e) {} }
  function el(tag, attrs, html) {
    var n = d.createElement(tag);
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    if (html) n.innerHTML = html;
    return n;
  }
  var ICON = {
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9a4 4 0 010 6"/></svg>',
    mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>'
  };

  /* ---------- Sounds (on by default; key shared with the games) ---------- */
  var SOUND_KEY = "bt_arcade_sound";
  var actx = null;
  // Sound is on by default; the speaker button stores "0" to turn it off.
  if (store(SOUND_KEY) === null) storeSet(SOUND_KEY, "1");
  function soundOn() { return store(SOUND_KEY) === "1"; }
  var master = null, lastSfx = 0;
  function audio() {
    var AC = w.AudioContext || w.webkitAudioContext; if (!AC) return null;
    if (!actx) { actx = new AC(); master = actx.createGain(); master.gain.value = 2.2; master.connect(actx.destination); }
    if (actx.state === "suspended" && actx.resume) actx.resume();
    return actx;
  }
  function out() { audio(); return master || actx.destination; }
  // Browsers (iOS Safari above all) only start audio inside a real tap or key
  // press, so unlock it on the first one by playing a silent buffer.
  function unlock() {
    if (!soundOn()) return;
    try {
      var a = audio(); if (!a) return;
      var src = a.createBufferSource(); src.buffer = a.createBuffer(1, 1, 22050); src.connect(a.destination); src.start(0);
      if (a.state === "running") { d.removeEventListener("pointerdown", unlock, true); d.removeEventListener("touchend", unlock, true); d.removeEventListener("keydown", unlock, true); }
    } catch (e) {}
  }
  d.addEventListener("pointerdown", unlock, true); d.addEventListener("touchend", unlock, true); d.addEventListener("keydown", unlock, true);
  function tone(f, dur, type, vol, slideTo, delay) {
    var a = audio(); if (!a) return;
    var t = a.currentTime + (delay || 0), o = a.createOscillator(), g = a.createGain();
    o.type = type || "square"; o.frequency.setValueAtTime(f, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol || 0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out()); o.start(t); o.stop(t + dur + 0.02);
  }
  function thud(vol) {
    var a = audio(); if (!a) return;
    var len = Math.floor(a.sampleRate * 0.09), buf = a.createBuffer(1, len, a.sampleRate), d0 = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d0[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    var src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    f.type = "lowpass"; f.frequency.value = 900; g.gain.value = vol || 0.25;
    src.buffer = buf; src.connect(f); f.connect(g); g.connect(out()); src.start();
  }
  // Filtered noise sweep (whoosh, sparkle layers).
  function noise(dur, vol, fFrom, fTo, delay) {
    var a = audio(); if (!a) return;
    var len = Math.max(1, Math.floor(a.sampleRate * dur)), buf = a.createBuffer(1, len, a.sampleRate), c = buf.getChannelData(0);
    for (var i = 0; i < len; i++) c[i] = Math.random() * 2 - 1;
    var t = a.currentTime + (delay || 0), src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    f.type = "bandpass"; f.Q.value = 1.2; f.frequency.setValueAtTime(fFrom || 800, t); if (fTo) f.frequency.exponentialRampToValueAtTime(fTo, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol || 0.05, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.buffer = buf; src.connect(f); f.connect(g); g.connect(out()); src.start(t); src.stop(t + dur + 0.02);
  }
  // Short retro sound effects any game can call: BTGames.sfx("rotate") etc.
  var SFX = {
    move: function () { tone(330, 0.04, "square", 0.025); },
    rotate: function () { tone(520, 0.05, "triangle", 0.05, 760); },
    soft: function () { tone(220, 0.03, "square", 0.02); },
    drop: function () { thud(0.3); tone(110, 0.08, "sine", 0.08, 60); },
    lock: function () { tone(160, 0.05, "triangle", 0.05); },
    hold: function () { tone(440, 0.06, "sine", 0.05, 330); tone(660, 0.06, "sine", 0.04, 520, 0.06); },
    clear: function (n) { var base = [0, 523, 587, 659, 784][Math.min(4, n || 1)]; [0, 4, 7, 12].forEach(function (st, i) { tone(base * Math.pow(2, st / 12), 0.12, "square", 0.045, null, i * 0.06); }); },
    level: function () { [523, 659, 784, 1046].forEach(function (f, i) { tone(f, 0.12, "triangle", 0.06, null, i * 0.08); tone(f * 2, 0.08, "sine", 0.02, null, i * 0.08 + 0.02); }); noise(0.3, 0.03, 5000, 9000, 0.3); },
    start: function () { [392, 523, 659].forEach(function (f, i) { tone(f, 0.09, "square", 0.04, null, i * 0.07); }); tone(1318, 0.2, "sine", 0.025, null, 0.21); noise(0.25, 0.04, 600, 4000); },
    over: function () { [392, 330, 262, 196].forEach(function (f, i) { tone(f, 0.2, "sawtooth", 0.04, null, i * 0.16); tone(f / 2, 0.2, "sine", 0.04, null, i * 0.16); }); thud(0.18); },
    click: function () { tone(880, 0.05, "square", 0.03); },
    // Added in kit v2 (layered: a tone plus a noise or octave layer).
    combo: function (n) { n = Math.max(1, Math.min(12, n || 1)); var b = 440 * Math.pow(2, (n - 1) / 12); [0, 4, 7].forEach(function (st, i) { tone(b * Math.pow(2, st / 12), 0.09, "square", 0.035, null, i * 0.045); }); tone(b * 2, 0.18, "sine", 0.03, b * 3, 0.12); },
    star: function () { tone(1318, 0.12, "triangle", 0.05); tone(1760, 0.22, "sine", 0.045, 2093, 0.07); noise(0.12, 0.05, 6000, 9000, 0.02); },
    achievement: function () { [523, 659, 784, 1046, 1318].forEach(function (f, i) { tone(f, 0.14, "triangle", 0.05, null, i * 0.07); tone(f * 2, 0.1, "sine", 0.02, null, i * 0.07 + 0.02); }); noise(0.4, 0.04, 5000, 9000, 0.3); },
    whoosh: function () { noise(0.32, 0.09, 400, 3200); },
    coin: function () { tone(988, 0.06, "square", 0.04); tone(1319, 0.22, "square", 0.04, null, 0.06); },
    error: function () { tone(180, 0.12, "sawtooth", 0.04); tone(140, 0.16, "sawtooth", 0.04, null, 0.11); thud(0.12); },
    win: function () { [523, 659, 784].forEach(function (f, i) { tone(f, 0.12, "square", 0.04, null, i * 0.09); }); [523, 659, 784, 1046].forEach(function (f) { tone(f, 0.55, "triangle", 0.03, null, 0.3); }); noise(0.5, 0.04, 4000, 9000, 0.3); }
  };
  function sfx(name, arg) { lastSfx = Date.now(); if (!soundOn() || !SFX[name]) return; try { SFX[name](arg); } catch (e) {} }
  // Games without their own sounds still get feedback: a tick on every control
  // or board tap, and a jingle when the status line announces a win or a loss.
  // Skipped whenever the game itself just played a sound.
  function autoSounds() {
    var main = d.getElementById("main-content"); if (!main) return;
    main.addEventListener("pointerdown", function (e) {
      var t = e.target && e.target.closest && e.target.closest("button, [role=button], [role=gridcell], td, .cell, [data-cell], [data-col], [data-idx], [data-index], .card, .key, .tile, .slot");
      if (!t || t.closest(".gx-bar, [data-no-sfx]") || t.disabled) return;
      var at = Date.now();
      setTimeout(function () { if (lastSfx < at) sfx(t.matches("button, [role=button]") ? "click" : "move"); }, 40);
    }, true);
    var said = "";
    function check(node) {
      var txt = (node.textContent || "").toLowerCase(); if (txt === said) return; said = txt;
      var at = Date.now();
      setTimeout(function () {
        if (lastSfx > at) return;
        if (/\b(you win|you won|wins!|solved|complete|well done|correct|congrat)/.test(txt)) sfx("level");
        else if (/\b(game over|you lose|you lost|wrong|out of)/.test(txt)) sfx("over");
      }, 60);
    }
    var live = main.querySelectorAll("[aria-live], [role=status], [role=alert]");
    if (!live.length || !w.MutationObserver) return;
    var mo = new MutationObserver(function (list) { list.forEach(function (m) { var n = m.target.nodeType === 3 ? m.target.parentNode : m.target; n = n.closest ? (n.closest("[aria-live], [role=status], [role=alert]") || n) : n; check(n); }); });
    live.forEach(function (n) { said = (n.textContent || "").toLowerCase(); mo.observe(n, { childList: true, characterData: true, subtree: true }); });
  }
  function blip(freq) {
    lastSfx = Date.now();
    if (!soundOn()) return;
    try {
      if (!audio()) return;
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = "square"; o.frequency.value = freq || 660;
      g.gain.setValueAtTime(0.04, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.08);
      o.connect(g); g.connect(out()); o.start(); o.stop(actx.currentTime + 0.09);
    } catch (e) {}
  }

  /* ---------- Cabinet bar on game pages ---------- */
  function slugFromPath() {
    var m = (w.location && w.location.pathname || "").match(/\/pages\/games\/[^/]+\/([^/]+?)(?:\.html)?\/?$/);
    return m && m[1] !== "index" ? m[1] : null;
  }
  function readHigh(slug) {
    if (!slug) return null;
    var keys = ["bt_arcade_hi_" + slug, "bt_arcade_hi_" + slug.split("-")[0]];
    for (var i = 0; i < keys.length; i++) { var v = store(keys[i]); if (v !== null && v !== "" && !isNaN(+v)) return +v; }
    return null;
  }
  w.BTGames = w.BTGames || {};
  w.BTGames.readHigh = readHigh;
  w.BTGames.blip = blip;
  w.BTGames.sfx = sfx;
  w.BTGames.soundOn = soundOn;

  // Game mode: the game area AND its controls fill the screen. Uses the real
  // Fullscreen API where allowed (desktop, Android) and a fixed full-screen
  // layer everywhere (iPhone Safari has no element fullscreen).
  function setGameMode(target, btn, on) {
    var fsEl = d.fullscreenElement || d.webkitFullscreenElement;
    target.classList.toggle("gx-gamemode", on);
    d.documentElement.classList.toggle("gx-gm-open", on);
    if (btn) btn.setAttribute("aria-pressed", on ? "true" : "false");
    try {
      if (on && !fsEl) {
        var req = d.documentElement.requestFullscreen || d.documentElement.webkitRequestFullscreen;
        if (req) { var pr = req.call(d.documentElement, { navigationUI: "hide" }); if (pr && pr.catch) pr.catch(function () {}); }
      } else if (!on && fsEl) {
        (d.exitFullscreen || d.webkitExitFullscreen).call(d);
      }
    } catch (e) {}
    if (on) { w.scrollTo(0, 0); target.scrollTop = 0; }
    try { w.dispatchEvent(new Event("resize")); } catch (e) {}
  }

  // The game's own block: the card around the canvas, else the first card that
  // is not instructions; game mode uses its column so buttons/pads come along.
  function findGameArea(main) {
    var canvas = d.getElementById("game-canvas");
    var area = (canvas && canvas.closest && canvas.closest(".card")) || null;
    if (!area) {
      var cards = main.querySelectorAll(".card");
      for (var c = 0; c < cards.length; c++) {
        if (!/how to play|controls|instructions|scoreboard|save|about/i.test((cards[c].querySelector("h2,h3") || {}).textContent || "")) { area = cards[c]; break; }
      }
    }
    if (!area && canvas) area = canvas.parentNode;
    return area;
  }
  function gameModeRoot(area, main) {
    var col = area.parentElement;
    return (col && col !== main && col.tagName !== "MAIN") ? col : area;
  }
  function markHidden(root) {
    var hide = root.querySelectorAll("h1, .gx-intro, .gx-more, nav, [class*='howto'], a[href='../'], a[href='/pages/games/']");
    for (var i = 0; i < hide.length; i++) hide[i].classList.add("gx-hide-gm");
    var secs = root.querySelectorAll("section, .card");
    for (var j = 0; j < secs.length; j++) {
      var hd = secs[j].querySelector("h2, h3");
      if (hd && /how to play|controls|instructions|save & continue|about this game/i.test(hd.textContent)) secs[j].classList.add("gx-hide-gm");
    }
    var ps = root.querySelectorAll(":scope > p");
    for (var k = 0; k < ps.length; k++) if (ps[k].textContent.length > 120) ps[k].classList.add("gx-hide-gm");
  }

  function buildBar() {
    var main = d.getElementById("main-content");
    if (!main || d.querySelector(".gx-bar") || d.body.hasAttribute("data-custom-page")) return;
    if (/\/pages\/games\/[^/]+\/?$|\/index\.html$/.test(location.pathname) && !d.getElementById("game-canvas")) return;
    var area = findGameArea(main);
    if (!area) return;
    var slug = slugFromPath();
    var h1 = main.querySelector("h1");
    var title = h1 ? h1.textContent.trim() : (d.title || "").split("|")[0].trim();
    var bar = el("div", { "class": "gx-bar", role: "toolbar", "aria-label": "Game cabinet controls" });
    var upHref = (function () { var sg = location.pathname.split("/").filter(Boolean), g = sg.indexOf("games"); return g >= 0 && sg[g + 1] && !/\.html$/.test(sg[g + 1]) ? "/pages/games/" + sg[g + 1] + "/" : "/pages/games/"; })();
    var back = el("a", { "class": "gx-btn gx-ghost gx-back", href: upHref }, ICON.back + "<span>Back</span>");
    back.setAttribute("aria-label", "Back to more games");
    // Compact breadcrumb in the bar: Games > Category > Game.
    var t = el("nav", { "class": "gx-title gx-crumbs", "aria-label": "Breadcrumb" });
    var segs = location.pathname.split("/").filter(Boolean);
    var gi = segs.indexOf("games"), cat = gi >= 0 ? segs[gi + 1] : null;
    var crumbs = [{ label: "Games", href: "/pages/games/" }];
    if (cat && !/\.html$/.test(cat)) crumbs.push({ label: cat.charAt(0).toUpperCase() + cat.slice(1), href: "/pages/games/" + cat + "/" });
    crumbs.forEach(function (c) {
      var a = el("a", { href: c.href }); a.textContent = c.label; t.appendChild(a);
      var sep = el("span", { "class": "gx-sep", "aria-hidden": "true" }); sep.textContent = "\u203a"; t.appendChild(sep);
    });
    var cur = el("span", { "class": "gx-cur", "aria-current": "page" }); cur.textContent = title; t.appendChild(cur);
    var hi = el("span", { "class": "gx-hi", "aria-live": "polite" });
    var pad = el("span", { "class": "gx-pad", hidden: "" }); pad.textContent = "Controller connected";
    function sndFace() { return (soundOn() ? ICON.sound : ICON.mute) + "<span>" + (soundOn() ? "Sound on" : "Sound off") + "</span>"; }
    var snd = el("button", { type: "button", "class": "gx-btn gx-ghost gx-snd", "aria-pressed": soundOn() ? "true" : "false", "aria-label": "Game sounds", title: "Sound on / off" }, sndFace());
    var fs = el("button", { type: "button", "class": "gx-btn gx-gm-btn", "aria-pressed": "false", "aria-label": "Play in game mode (fullscreen)" }, ICON.full + "<span>Game mode</span>");
    function paintHi() { var v = readHigh(slug); hi.textContent = v === null ? "" : "HI " + v; }
    paintHi();
    w.addEventListener("storage", paintHi);
    setInterval(paintHi, 3000);
    snd.addEventListener("click", function () { storeSet(SOUND_KEY, soundOn() ? "0" : "1"); snd.setAttribute("aria-pressed", soundOn() ? "true" : "false"); snd.innerHTML = sndFace(); sfx("click"); });
    var target = gameModeRoot(area, main);
    markHidden(target);
    var exit = el("button", { type: "button", "class": "gx-gm-exit", "aria-label": "Exit game mode" }, ICON.back + "<span>Exit</span>");
    target.insertBefore(exit, target.firstChild);
    fs.addEventListener("click", function () { setGameMode(target, fs, !target.classList.contains("gx-gamemode")); });
    exit.addEventListener("click", function () { setGameMode(target, fs, false); });
    d.addEventListener("fullscreenchange", function () { if (!d.fullscreenElement && target.classList.contains("gx-gamemode")) setGameMode(target, fs, false); });
    d.addEventListener("keydown", function (e) { if (e.key === "Escape" && target.classList.contains("gx-gamemode") && !e.btSynthetic) setGameMode(target, fs, false); });
    w.BTGames.gameMode = function (on) { setGameMode(target, fs, on !== false); };
    bar.appendChild(back); bar.appendChild(t); bar.appendChild(hi); bar.appendChild(pad); bar.appendChild(snd); bar.appendChild(fs);
    if (h1 && h1.parentNode) h1.parentNode.insertBefore(bar, h1.nextSibling); else main.insertBefore(bar, main.firstChild);
    main.classList.add("gx-has-bar");
    if (h1) h1.classList.add("gx-h1");
    w.BTGames.padIndicator = pad;
  }

  /* ---------- Gamepad -> synthetic keyboard events ---------- */
  var MAP = [
    { key: "ArrowUp", code: "ArrowUp", kc: 38, test: function (p) { return btn(p, 12) || axis(p, 1) < -0.5; } },
    { key: "ArrowDown", code: "ArrowDown", kc: 40, test: function (p) { return btn(p, 13) || axis(p, 1) > 0.5; } },
    { key: "ArrowLeft", code: "ArrowLeft", kc: 37, test: function (p) { return btn(p, 14) || axis(p, 0) < -0.5; } },
    { key: "ArrowRight", code: "ArrowRight", kc: 39, test: function (p) { return btn(p, 15) || axis(p, 0) > 0.5; } },
    { key: " ", code: "Space", kc: 32, test: function (p) { return btn(p, 0); } },        // A
    { key: "Escape", code: "Escape", kc: 27, test: function (p) { return btn(p, 1); } },  // B
    { key: "Enter", code: "Enter", kc: 13, test: function (p) { return btn(p, 9); } }     // Start
  ];
  function btn(p, i) { var b = p.buttons && p.buttons[i]; return !!(b && (b.pressed || b.value > 0.5)); }
  function axis(p, i) { return (p.axes && +p.axes[i]) || 0; }
  var held = {}, repeatAt = {}, polling = false;
  function fire(type, m) {
    var ev;
    try { ev = new KeyboardEvent(type, { key: m.key, code: m.code, bubbles: true, cancelable: true }); }
    catch (e) { ev = d.createEvent("Event"); ev.initEvent(type, true, true); ev.key = m.key; ev.code = m.code; }
    try { Object.defineProperty(ev, "keyCode", { get: function () { return m.kc; } }); Object.defineProperty(ev, "which", { get: function () { return m.kc; } }); } catch (e) {}
    ev.btSynthetic = true;
    var t = d.activeElement && d.activeElement !== d.body ? d.activeElement : d;
    t.dispatchEvent(ev);
    // A in the hub: also activate focused links/buttons (Space does not open links).
    if (type === "keydown" && m.key === " " && t !== d && t.tagName === "A" && d.querySelector("[data-gx-hub]")) { try { t.click(); } catch (e) {} }
  }
  function release() { for (var i = 0; i < MAP.length; i++) if (held[MAP[i].key]) { held[MAP[i].key] = false; fire("keyup", MAP[i]); } }
  function poll(now) {
    if (!polling) return;
    var pads = [];
    try { pads = (navigator.getGamepads && navigator.getGamepads()) || []; } catch (e) {}
    var p = null;
    for (var i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected !== false) { p = pads[i]; break; }
    if (!p) { release(); polling = false; return; }
    if (d.visibilityState === "visible") {
      for (var j = 0; j < MAP.length; j++) {
        var m = MAP[j], on = m.test(p);
        if (on && !held[m.key]) { held[m.key] = true; repeatAt[m.key] = now + 380; fire("keydown", m); blip(520); }
        else if (on && /^Arrow/.test(m.key) && now >= repeatAt[m.key]) { repeatAt[m.key] = now + 130; fire("keydown", m); }
        else if (!on && held[m.key]) { held[m.key] = false; fire("keyup", m); }
      }
    }
    w.requestAnimationFrame(poll);
  }
  function startPolling() {
    if (polling || !w.requestAnimationFrame || !navigator.getGamepads) return;
    polling = true; w.requestAnimationFrame(poll);
  }
  function padUI(on) { var n = w.BTGames.padIndicator; if (n) { if (on) n.removeAttribute("hidden"); else n.setAttribute("hidden", ""); } }
  w.addEventListener("gamepadconnected", function () { padUI(true); startPolling(); });
  w.addEventListener("gamepaddisconnected", function () { padUI(false); });
  d.addEventListener("visibilitychange", function () { if (d.visibilityState !== "visible") release(); else startPolling(); });

  /* ---------- Rewarded ads (Google H5 Games Ads / Ad Placement API) ---------- */
  // adsbygoogle.js is loaded by the page. adBreak only offers a reward when an
  // ad is actually available (beforeReward); until the account is approved for
  // H5 Games Ads it never fires, and nothing is shown.
  w.adsbygoogle = w.adsbygoogle || [];
  if (typeof w.adBreak !== "function") w.adBreak = function (o) { w.adsbygoogle.push(o); };
  if (typeof w.adConfig !== "function") w.adConfig = function (o) { w.adsbygoogle.push(o); };
  try { w.adConfig({ preloadAdBreaks: "on", sound: "on" }); } catch (e) {}

  var activePrompt = null, adBusy = false;
  function closePrompt() {
    if (!activePrompt) return;
    var p = activePrompt; activePrompt = null;
    try { d.removeEventListener("keydown", p._key, true); } catch (e) {}
    if (p.parentNode) p.parentNode.removeChild(p);
    if (p._prev && p._prev.focus) { try { p._prev.focus(); } catch (e) {} }
  }
  function showPrompt(label, onWatch, onSkip) {
    if (activePrompt) { var prevSkip = activePrompt._skip; closePrompt(); if (prevSkip) prevSkip(); }
    var box = d.createElement("div");
    box.className = "bt-reward-prompt";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-live", "polite");
    box.setAttribute("aria-label", "Optional reward");
    var msg = d.createElement("p"); msg.className = "bt-reward-msg";
    msg.textContent = "Optional: watch a short ad to " + label + ".";
    var yes = d.createElement("button"); yes.type = "button"; yes.className = "bt-reward-yes";
    yes.textContent = "Watch an ad to " + label;
    var no = d.createElement("button"); no.type = "button"; no.className = "bt-reward-no";
    no.textContent = "No thanks";
    var row = d.createElement("div"); row.className = "bt-reward-actions";
    row.appendChild(yes); row.appendChild(no);
    box.appendChild(msg); box.appendChild(row);
    box._prev = d.activeElement;
    box._skip = onSkip;
    box._key = function (e) { if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); e.stopPropagation(); closePrompt(); onSkip(); } };
    yes.addEventListener("click", function () { closePrompt(); onWatch(); });
    no.addEventListener("click", function () { closePrompt(); onSkip(); });
    d.addEventListener("keydown", box._key, true);
    (d.body || d.documentElement).appendChild(box);
    activePrompt = box;
    try { yes.focus(); } catch (e) {}
  }

  // offer({ reason, label, onReward, onDone }) -> shows a prompt only if an ad is available.
  function offer(opts) {
    opts = opts || {};
    var label = String(opts.label || "get a reward").slice(0, 40);
    var rewarded = false, finished = false;
    function done(granted) {
      if (finished) return; finished = true; adBusy = false; closePrompt();
      if (typeof opts.onDone === "function") { try { opts.onDone(granted); } catch (e) {} }
    }
    function skip() { done(false); }
    try {
      w.adBreak({
        type: "reward",
        name: String(opts.reason || "reward").slice(0, 40),
        beforeReward: function (showAdFn) {
          showPrompt(label, function () { adBusy = true; try { showAdFn(); } catch (e) { done(false); } }, skip);
        },
        adDismissed: function () {},
        adViewed: function () {
          if (rewarded) return; rewarded = true;
          if (typeof opts.onReward === "function") { try { opts.onReward(); } catch (e) {} }
        },
        adBreakDone: function () { if (!activePrompt || activePrompt._skip !== skip) done(rewarded); }
      });
    } catch (e) { done(false); }
  }

  w.BTRewards = {
    offer: offer,
    available: function () { return typeof w.adBreak === "function"; },
    // Legacy: resolves true if an ad was watched, false otherwise.
    request: function (reason, label) {
      return new Promise(function (resolve) {
        offer({ reason: reason, label: label || "get a reward", onDone: resolve });
      });
    }
  };

  // gameOver({ slug, score, runId, onContinue }) -> one optional rewarded continue per run.
  var continueUsed = {}, runIds = {};
  w.BTGames.newRun = function (slug) { continueUsed[slug] = false; };
  w.BTGames.gameOver = function (opts) {
    opts = opts || {};
    var slug = String(opts.slug || "game");
    if (opts.runId !== undefined && runIds[slug] !== opts.runId) { runIds[slug] = opts.runId; continueUsed[slug] = false; }
    if (continueUsed[slug] || typeof opts.onContinue !== "function") return false;
    var token = {}; continueUsed[slug] = token;
    offer({
      reason: "continue-" + slug, label: "continue",
      onReward: function () { if (continueUsed[slug] === token) { continueUsed[slug] = true; opts.onContinue(); } }
    });
    return true;
  };

  /* =====================================================================
     GAME KIT v2: game feel, screens, progress, daily challenge, music.
     Every function is safe to call on any page (no game -> does nothing).
     Coordinates are viewport (client) pixels, like event.clientX.

     Feel
       BTGames.shake(intensity 0..1)      trauma screen shake of the game area (decays)
       BTGames.hitstop(ms)                freeze for ms (max 500): frozen() is true, CSS animations pause
       BTGames.frozen()                   true during hitstop or while the pause menu is open
       BTGames.burst(x, y, {color, count, speed})   particles on a fixed overlay canvas
       BTGames.burstAt(el, {x, y, color, count})    burst at el centre, or at x/y in el's own
                                          units (canvas pixels for a <canvas>)
       BTGames.pop(el)                    springy scale tween
       BTGames.floatText(el | {x, y}, text, color)  rising score text
       BTGames.flash(color)               brief full-screen colour flash
       Reduced motion: shake/burst/pop are skipped, floatText fades in place, flash is faint.
     Screens
       Title overlay on load (opt out: window.BTGamesConfig = {title:false} before this runs,
       or <body data-bt-no-title>). Play clicks #game-start if present and focuses the game.
       BTGames.pause() / BTGames.resume() / BTGames.isPaused()   pause menu (bar button,
       Escape anywhere, P on /arcade/ pages). Events on window: "bt:pause", "bt:resume".
       BTGames.finish({score, won, stars, level, label, panel, lowerIsBetter}) -> result
       Win / Game over panel. "Play again" dispatches "bt:restart" then clicks #game-reset
       or #game-start. "Next level" shows when won and a "bt:next" listener exists
       (window.addEventListener("bt:next", fn) or BTGames.onNext(fn)); dispatches "bt:next"
       with detail {level}. Window event "bt:finish" carries the result.
       BTGames.gameOver(...) still offers the rewarded continue, then routes into finish().
     Progress (localStorage)
       bt_stars_<slug>  {"<level>": bestStars}     BTGames.levelComplete(level, stars, score)
       bt_player        {xp, level, gamesPlayed, wins, games:{slug:n}, cats:{cat:1}, three}
       bt_achievements  {id: timestamp}            BTGames.achievements(), BTGames.player()
       bt_daily         {last, streak, best, total}  BTGames.daily()
       BTGames.stars(slug) -> {level: stars}, BTGames.totalStars(slug)
     Music
       BTGames.music("calm"|"arcade"|"puzzle"|"tense"|false)   procedural background music
       BTGames.musicOn(), BTGames.setMusic(bool)    pref bt_arcade_music ("0" = off)
     ===================================================================== */
  var B = w.BTGames, html = d.documentElement;
  var CFG = w.BTGamesConfig || {};
  var SLUG = slugFromPath();
  var CATEGORY = (function () { var m = (w.location && w.location.pathname || "").match(/\/pages\/games\/([^/]+)\//); return m ? m[1] : ""; })();
  function reduced() { try { return !!(w.matchMedia && w.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; } }
  function jget(k, def) { try { var v = JSON.parse(store(k)); return v == null || typeof v !== "object" ? def : v; } catch (e) { return def; } }
  function jset(k, v) { try { storeSet(k, JSON.stringify(v)); } catch (e) {} }
  function now() { return (w.performance && w.performance.now) ? w.performance.now() : Date.now(); }
  function raf(f) { return w.requestAnimationFrame ? w.requestAnimationFrame(f) : setTimeout(function () { f(now()); }, 16); }
  function emit(name, detail) { try { w.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch (e) {} }
  function txt(n, s) { n.textContent = s; return n; }
  function num(v) { return v === null || v === undefined || v === "" || !isFinite(+v) ? null : +v; }
  function fmt(n) { try { return Number(n).toLocaleString(); } catch (e) { return String(n); } }
  var gameElCache = null;
  function gameEl() {
    if (gameElCache && d.contains(gameElCache)) return gameElCache;
    var main = d.getElementById("main-content"); if (!main) return null;
    gameElCache = findGameArea(main) || main; return gameElCache;
  }
  var STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l3 6.9 7.5.7-5.7 5 1.7 7.4L12 18l-6.5 4 1.7-7.4-5.7-5 7.5-.7z"/></svg>';
  ICON.pause = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
  ICON.music = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>';
  ICON.musicOff = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/><path d="M3 3l18 18"/></svg>';

  /* ---------- Feel ---------- */
  var trauma = 0, shaking = false;
  function shake(i) {
    if (reduced()) return;
    var t = gameEl(); if (!t || !t.style) return;
    trauma = Math.min(1, trauma + Math.max(0, Math.min(1, num(i) === null ? 0.4 : +i)));
    if (shaking) return; shaking = true;
    var last = now();
    (function step() {
      var n = now(), dt = Math.min(0.05, (n - last) / 1000); last = n;
      trauma = Math.max(0, trauma - dt * 1.8);
      var s = trauma * trauma, m = 16 * s;
      if (s > 0.002) {
        t.style.translate = ((Math.random() * 2 - 1) * m).toFixed(1) + "px " + ((Math.random() * 2 - 1) * m).toFixed(1) + "px";
        raf(step);
      } else { t.style.translate = ""; shaking = false; }
    })();
  }
  var frozenUntil = 0, stopTimer = null, paused = false;
  function hitstop(ms) {
    ms = Math.max(0, Math.min(500, num(ms) === null ? 60 : +ms)); if (!ms) return;
    frozenUntil = Math.max(frozenUntil, now() + ms);
    html.classList.add("gx-hitstop");
    clearTimeout(stopTimer);
    stopTimer = setTimeout(function () { html.classList.remove("gx-hitstop"); }, Math.max(0, frozenUntil - now()));
  }
  function frozen() { return paused || now() < frozenUntil; }

  var fx = null, fxc = null, parts = [], fxRun = false, DEF_COLS = ["#22e6ff", "#ff3fb4", "#ffd23f", "#9dff3f", "#ffffff"];
  function fxSize() { if (!fx) return; var r = Math.min(2, w.devicePixelRatio || 1); fx.width = Math.round(w.innerWidth * r); fx.height = Math.round(w.innerHeight * r); fx._r = r; }
  function fxCtx() {
    if (fxc) return fxc;
    if (!d.body) return null;
    fx = el("canvas", { "class": "gx-fx", "aria-hidden": "true" });
    d.body.appendChild(fx);
    fxc = fx.getContext ? fx.getContext("2d") : null;
    fxSize(); w.addEventListener("resize", fxSize);
    return fxc;
  }
  function fxLoop() {
    var last = now();
    raf(function loop() {
      var n = now(), dt = Math.min(0.05, (n - last) / 1000), r = fx._r || 1; last = n;
      fxc.setTransform(r, 0, 0, r, 0, 0); fxc.clearRect(0, 0, fx.width, fx.height);
      for (var i = parts.length - 1; i >= 0; i--) {
        var p = parts[i]; p.life += dt;
        if (p.life >= p.max) { parts.splice(i, 1); continue; }
        p.vy += 520 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt;
        fxc.globalAlpha = Math.max(0, 1 - p.life / p.max); fxc.fillStyle = p.c;
        var s = p.size * (1 - 0.5 * p.life / p.max); fxc.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      }
      fxc.globalAlpha = 1;
      if (parts.length) raf(loop); else { fxc.clearRect(0, 0, fx.width, fx.height); fxRun = false; }
    });
  }
  function burst(x, y, o) {
    o = o || {}; if (reduced()) return;
    x = num(x); y = num(y); if (x === null || y === null) return;
    var c = fxCtx(); if (!c) return;
    var n = Math.max(1, Math.min(80, (o.count | 0) || 18)), cols = [].concat(o.color || DEF_COLS), sp = num(o.speed) || 1;
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, v = (90 + Math.random() * 260) * sp;
      parts.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 80 * sp, life: 0, max: 0.4 + Math.random() * 0.5, size: 2.5 + Math.random() * 4, c: cols[i % cols.length] });
    }
    if (parts.length > 700) parts.splice(0, parts.length - 700);
    if (!fxRun) { fxRun = true; fxLoop(); }
  }
  function pointOf(target, o) {
    if (!target) return null;
    if (target.getBoundingClientRect) {
      var r = target.getBoundingClientRect();
      if (o && num(o.x) !== null && num(o.y) !== null) {
        var sx = target.width && r.width ? r.width / target.width : 1, sy = target.height && r.height ? r.height / target.height : 1;
        if (target.tagName !== "CANVAS") { sx = 1; sy = 1; }
        return { x: r.left + o.x * sx, y: r.top + o.y * sy };
      }
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    if (num(target.x) !== null && num(target.y) !== null) return { x: +target.x, y: +target.y };
    return null;
  }
  function burstAt(target, o) { var p = pointOf(target, o); if (p) burst(p.x, p.y, o); }
  function pop(node, scale) {
    if (!node || !node.animate || reduced()) return;
    var s = num(scale) || 1.18;
    try { node.animate([{ transform: "scale(1)" }, { transform: "scale(" + s + ")", offset: 0.35 }, { transform: "scale(" + (2 - s * 0.95).toFixed(3) + ")", offset: 0.7 }, { transform: "scale(1)" }], { duration: 320, easing: "ease-out" }); } catch (e) {}
  }
  function floatText(target, text, color) {
    if (!d.body) return;
    var p = (target && target.getBoundingClientRect) ? (function () { var r = target.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top }; })() : pointOf(target);
    if (!p) return;
    var n = el("span", { "class": "gx-float", "aria-hidden": "true" });
    n.textContent = String(text == null ? "" : text).slice(0, 40);
    n.style.left = p.x + "px"; n.style.top = p.y + "px"; if (color) n.style.color = color;
    d.body.appendChild(n);
    var rm = function () { if (n.parentNode) n.parentNode.removeChild(n); };
    if (n.animate) {
      var kf = reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: "translate(-50%,-50%) scale(.7)", opacity: 0 }, { transform: "translate(-50%,-90%) scale(1.15)", opacity: 1, offset: 0.2 }, { transform: "translate(-50%,-260%) scale(1)", opacity: 0 }];
      try { var an = n.animate(kf, { duration: reduced() ? 700 : 900, easing: "ease-out", fill: "forwards" }); an.onfinish = rm; } catch (e) { setTimeout(rm, 900); }
    } else setTimeout(rm, 900);
    setTimeout(rm, 1500);
  }
  function flash(color) {
    if (!d.body) return;
    var n = el("div", { "class": "gx-flash", "aria-hidden": "true" });
    n.style.background = color || "#fff";
    d.body.appendChild(n);
    var peak = reduced() ? 0.08 : 0.32, rm = function () { if (n.parentNode) n.parentNode.removeChild(n); };
    if (n.animate) { try { n.animate([{ opacity: peak }, { opacity: 0 }], { duration: 260, easing: "ease-out", fill: "forwards" }).onfinish = rm; } catch (e) {} }
    setTimeout(rm, 400);
  }

  /* ---------- Toasts ---------- */
  var toastBox = null;
  function toast(title, sub, kind) {
    if (!d.body) return;
    if (!toastBox) { toastBox = el("div", { "class": "gx-toasts", role: "status", "aria-live": "polite" }); d.body.appendChild(toastBox); }
    var t = el("div", { "class": "gx-toast" + (kind ? " gx-toast-" + kind : "") });
    t.appendChild(txt(el("strong"), title));
    if (sub) t.appendChild(txt(el("span"), sub));
    toastBox.appendChild(t);
    while (toastBox.children.length > 3) toastBox.removeChild(toastBox.firstChild);
    setTimeout(function () { t.classList.add("is-out"); setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 400); }, 3400);
  }

  /* ---------- Music (procedural, WebAudio) ---------- */
  var MUSIC_KEY = "bt_arcade_music";
  function musicOn() { return store(MUSIC_KEY) !== "0"; }
  var CH = { M: [0, 4, 7], m: [0, 3, 7], M7: [0, 4, 7, 11], m7: [0, 3, 7, 10], D7: [0, 4, 7, 10], sus: [0, 5, 7] };
  var MOODS = {
    calm: { bpm: 70, root: 48, prog: [[0, "M7"], [9, "m7"], [5, "M7"], [7, "sus"]], lead: "sine", bass: "sine", vol: 0.9, arp: [0, 1, 2, 1, 3, 2, 1, 2] },
    arcade: { bpm: 124, root: 45, prog: [[0, "m"], [8, "M"], [3, "M"], [10, "M"]], lead: "square", bass: "triangle", vol: 0.55, arp: [0, 1, 2, 3, 2, 1, 2, 1] },
    puzzle: { bpm: 96, root: 50, prog: [[0, "m7"], [5, "D7"], [10, "M7"], [3, "M7"]], lead: "triangle", bass: "triangle", vol: 0.8, arp: [0, 2, 1, 3, 0, 2, 1, 2] },
    tense: { bpm: 108, root: 40, prog: [[0, "m"], [1, "M"], [0, "m"], [6, "m"]], lead: "sawtooth", bass: "square", vol: 0.45, arp: [0, 2, 0, 1, 0, 2, 0, 3] }
  };
  var mood = CFG.music === false ? null : (MOODS[CFG.music] ? CFG.music : ({ arcade: "arcade", puzzles: "puzzle", word: "puzzle", board: "calm", cards: "calm" }[CATEGORY] || "calm"));
  var mGain = null, mTimer = null, mNext = 0, mStep = 0, gestured = false;
  function mfreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function mnote(midi, t, dur, type, vol) {
    var o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.setValueAtTime(mfreq(midi), t);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.03, dur / 4)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(mGain); o.start(t); o.stop(t + dur + 0.05);
  }
  function mSchedule() {
    var M = MOODS[mood]; if (!M || !actx) return;
    var step = 60 / M.bpm / 2; // eighth notes, 8 per bar, one chord per bar
    while (mNext < actx.currentTime + 0.25) {
      var bar = Math.floor(mStep / 8) % M.prog.length, s = mStep % 8, ch = M.prog[bar], tones = CH[ch[1]], root = M.root + ch[0];
      if (s === 0) tones.forEach(function (st) { mnote(root + 12 + st, mNext, step * 7.6, "triangle", 0.012 * M.vol); });
      if (s === 0 || s === 4) mnote(root - 12, mNext, step * 3.2, M.bass, 0.05 * M.vol);
      if (s === 6 && M.bpm > 100) mnote(root - 12, mNext, step * 0.8, M.bass, 0.035 * M.vol);
      var ai = M.arp[s] % tones.length, oct = M.arp[s] >= tones.length ? 12 : 0;
      mnote(root + 24 + tones[ai] + oct, mNext, step * 0.9, M.lead, (s % 2 ? 0.010 : 0.016) * M.vol);
      mNext += step; mStep++;
    }
  }
  function musicWanted() { return !!(SLUG && mood && musicOn() && gestured && !paused && d.visibilityState !== "hidden"); }
  function musicStart() {
    if (!musicWanted() || mTimer) return;
    var a = audio(); if (!a) return;
    if (!mGain) { mGain = a.createGain(); mGain.gain.value = 0.0001; mGain.connect(a.destination); }
    mGain.gain.cancelScheduledValues(a.currentTime); mGain.gain.setTargetAtTime(0.9, a.currentTime, 0.6);
    mNext = a.currentTime + 0.08; mStep = 0;
    mSchedule(); mTimer = setInterval(mSchedule, 60);
  }
  function musicStop() {
    if (mTimer) { clearInterval(mTimer); mTimer = null; }
    if (mGain && actx) { try { mGain.gain.cancelScheduledValues(actx.currentTime); mGain.gain.setTargetAtTime(0.0001, actx.currentTime, 0.12); } catch (e) {} }
  }
  function musicSync() { if (musicWanted()) musicStart(); else musicStop(); }
  function music(m) {
    if (m === false || m === null) { mood = null; musicStop(); return; }
    if (MOODS[m] && m !== mood) { musicStop(); mood = m; }
    else if (m === undefined || m === true) mood = mood || "calm";
    musicSync();
  }
  function setMusic(on) { storeSet(MUSIC_KEY, on ? "1" : "0"); if (on) gestured = true; if (on && !mood) mood = "calm"; musicSync(); paintToggles(); }
  function setSound(on) { storeSet(SOUND_KEY, on ? "1" : "0"); paintToggles(); if (on) sfx("click"); }
  function onGesture() { if (gestured) return; gestured = true; musicSync(); }
  d.addEventListener("pointerdown", onGesture, true); d.addEventListener("keydown", onGesture, true);
  d.addEventListener("visibilitychange", musicSync);
  var toggleBtns = [];
  function paintToggles() {
    var bar = d.querySelector(".gx-bar .gx-snd");
    if (bar) { bar.setAttribute("aria-pressed", soundOn() ? "true" : "false"); bar.innerHTML = (soundOn() ? ICON.sound : ICON.mute) + "<span>" + (soundOn() ? "Sound on" : "Sound off") + "</span>"; }
    toggleBtns = toggleBtns.filter(function (b) { return d.contains(b); });
    toggleBtns.forEach(function (b) {
      var isM = b.getAttribute("data-gx-toggle") === "music", on = isM ? musicOn() : soundOn();
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.innerHTML = (isM ? (on ? ICON.music : ICON.musicOff) : (on ? ICON.sound : ICON.mute)) + "<span>" + (isM ? "Music " : "Sound ") + (on ? "on" : "off") + "</span>";
    });
  }
  function toggleBtn(kind, cls) {
    var b = el("button", { type: "button", "class": cls || "gx-k-btn gx-k-ghost", "data-gx-toggle": kind, "aria-label": kind === "music" ? "Background music" : "Game sounds" });
    b.addEventListener("click", function () { if (kind === "music") setMusic(!musicOn()); else setSound(!soundOn()); });
    toggleBtns.push(b); return b;
  }

  /* ---------- Daily challenge catalogue ---------- */
  // slug|Title|category|goal: s<N> = score at least N, w = win a round.
  var CATALOG = ("alien-wave-defense|Alien Wave Defense|arcade|s1000,asteroids-field|Asteroids Field|arcade|s1000,ball-run|Ball Run|arcade|s200,brick-breaker|Brick Breaker|arcade|s500,bubble-pop|Bubble Pop|arcade|s500,cue-ball-pool|Cue Ball Pool|arcade|w,helicopter-tunnel|Helicopter Tunnel|arcade|s300,maze-chomp|Maze Chomp|arcade|s500,paddle-ball|Paddle Ball|arcade|w,piano-tap|Piano Tap|arcade|s50,road-hopper|Road Hopper|arcade|s20,sky-flapper|Sky Flapper|arcade|s10,sky-shooter|Sky Shooter|arcade|s1000,snake-canvas|Snake Canvas|arcade|s100,tank-duel|Tank Duel|arcade|w,whack-a-mole|Whack A Mole|arcade|s150,jungle-dash|Jungle Dash|arcade|s500,chatty-cat|Chatty Cat|arcade|s10,arrow-duel|Arrow Duel|arcade|w,sports-day|Sports Day|arcade|w,pocket-football|Pocket Football|arcade|w,cricket-smash|Cricket Smash|arcade|w,sweet-swap|Sweet Swap|puzzles|w," +
    "backgammon-board|Backgammon|board|w,checkers-draughts|Checkers|board|w,chess-engine|Chess|board|w,connect-four|Connect Four|board|w,dominoes-chain|Dominoes|board|w,dots-and-boxes|Dots and Boxes|board|w,five-in-a-row|Five in a Row|board|w,ludo-classic|Ludo|board|w,mancala-pit|Mancala|board|w,reversi|Reversi|board|w,sea-battle|Sea Battle|board|w,sos-game|SOS|board|w,tic-tac-toe|Tic Tac Toe|board|w," +
    "baccarat-table|Baccarat|cards|w,blackjack-twenty-one|Blackjack|cards|w,freecell-classic|FreeCell|cards|w,gin-rummy|Gin Rummy|cards|w,hearts-card-game|Hearts|cards|w,memory-card-match|Memory Match|cards|w,poker-texas-holdem|Texas Hold'em|cards|w,solitaire-klondike|Solitaire|cards|w,spider-solitaire|Spider Solitaire|cards|w,wild-cards|Wild Cards|cards|w," +
    "block-fit|Block Fit|puzzles|s500,block-slide-exit|Block Slide Exit|puzzles|w,bus-jam|Bus Jam|puzzles|w,color-sort|Color Sort|puzzles|w,falling-blocks|Falling Blocks|puzzles|s1000,flock-match|Flock Match|puzzles|w,fruit-merge|Fruit Merge|puzzles|s500,garden-match-3|Garden Match 3|puzzles|w,hexa-sort|Hexa Sort|puzzles|w,jewel-blast|Jewel Blast|puzzles|w,lights-out|Lights Out|puzzles|w,maze-generator|Maze|puzzles|w,merge-garden|Merge Garden|puzzles|w,minesweeper-classic|Minesweeper|puzzles|w,nonogram-griddlers|Nonogram|puzzles|w,nut-bolt-sort|Nut and Bolt Sort|puzzles|w,parking-jam|Parking Jam|puzzles|w,pipe-connector|Pipe Connector|puzzles|w,ring-stack-sort|Ring Stack Sort|puzzles|w,room-makeover-match|Room Makeover Match|puzzles|w,rope-untangle|Rope Untangle|puzzles|w,sliding-block|Sliding Block|puzzles|w,sudoku-board|Sudoku|puzzles|w,tile-connect|Tile Connect|puzzles|w,tile-stack-solitaire|Tile Stack Solitaire|puzzles|w,tower-stacker|Tower Stacker|puzzles|s20,triple-tile-match|Triple Tile Match|puzzles|w,twenty-forty-eight|2048|puzzles|s2000," +
    "anagram-scramble|Anagram Scramble|word|w,crossword-puzzle|Crossword|word|w,geo-quiz-map|Geo Quiz|word|s5,hangman-classic|Hangman|word|w,riddle-me-this|Riddle Me This|word|s3,trivia-quiz|Trivia Quiz|word|s5,typing-speed-racer|Typing Speed Racer|word|s40,word-connect|Word Connect|word|w,word-guess|Word Guess|word|w,word-search-grid|Word Search|word|w,word-tiles|Word Tiles|word|w").split(",").map(function (r) {
      var p = r.split("|"); return { slug: p[0], title: p[1], category: p[2], type: p[3].charAt(0) === "s" ? "score" : "win", target: p[3].charAt(0) === "s" ? +p[3].slice(1) : 0 };
    });
  function dayKey(dt) { dt = dt || new Date(); return dt.getFullYear() + "-" + ("0" + (dt.getMonth() + 1)).slice(-2) + "-" + ("0" + dt.getDate()).slice(-2); }
  function yesterdayKey() { var t = new Date(); t.setDate(t.getDate() - 1); return dayKey(t); }
  function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul ? Math.imul(h, 16777619) : (h * 16777619) | 0; } return h >>> 0; }
  function daily() {
    var date = dayKey(), g = CATALOG[hash("bt-daily-" + date) % CATALOG.length], st = jget("bt_daily", {});
    var streak = (st.last === date || st.last === yesterdayKey()) ? (st.streak | 0) : 0;
    return {
      date: date, slug: g.slug, title: g.title, category: g.category, url: "/pages/games/" + g.category + "/" + g.slug + ".html",
      type: g.type, target: g.target, goal: g.type === "score" ? "Score " + fmt(g.target) + " in " + g.title : "Win a round of " + g.title,
      done: st.last === date, streak: streak, best: st.best | 0, total: st.total | 0
    };
  }
  function dailyCheck(slug, score, won) {
    var dl = daily();
    if (dl.slug !== slug || dl.done) return null;
    if (dl.type === "score" ? !(score !== null && score >= dl.target) : !won) return null;
    var st = jget("bt_daily", {}), streak = st.last === yesterdayKey() ? (st.streak | 0) + 1 : 1;
    jset("bt_daily", { last: dl.date, streak: streak, best: Math.max(st.best | 0, streak), total: (st.total | 0) + 1 });
    return daily();
  }

  /* ---------- Player, stars, achievements ---------- */
  function lvlFromXp(xp) { var l = 1; while (xp >= 50 * l * (l + 1)) l++; return l; } // L2 at 100, L3 at 300, L4 at 600...
  function xpForLevel(l) { return 50 * (l - 1) * l; }
  function player() {
    var p = jget("bt_player", {});
    p.xp = Math.max(0, p.xp | 0); p.level = lvlFromXp(p.xp); p.gamesPlayed = p.gamesPlayed | 0; p.wins = p.wins | 0;
    p.games = p.games && typeof p.games === "object" ? p.games : {}; p.cats = p.cats && typeof p.cats === "object" ? p.cats : {}; p.three = p.three | 0;
    p.levelXp = xpForLevel(p.level); p.nextXp = xpForLevel(p.level + 1);
    return p;
  }
  function savePlayer(p) { jset("bt_player", { xp: p.xp, level: p.level, gamesPlayed: p.gamesPlayed, wins: p.wins, games: p.games, cats: p.cats, three: p.three }); }
  function addXp(n) {
    var p = player(), before = p.level; p.xp += Math.max(0, Math.round(n || 0)); p.level = lvlFromXp(p.xp); savePlayer(p);
    if (p.level > before) { toast("Level up!", "You reached player level " + p.level, "level"); sfx("level"); }
    return p;
  }
  function stars(slug) { return jget("bt_stars_" + (slug || SLUG || "game"), {}); }
  function totalStars(slug) { var s = stars(slug), t = 0; for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) t += Math.max(0, Math.min(3, s[k] | 0)); return t; }
  function allStars() {
    var t = 0;
    try { for (var i = 0; i < w.localStorage.length; i++) { var k = w.localStorage.key(i); if (k && k.indexOf("bt_stars_") === 0) t += totalStars(k.slice(9)); } } catch (e) {}
    return t;
  }
  function saveStars(slug, level, n) {
    n = Math.max(0, Math.min(3, n | 0)); var s = stars(slug), k = String(level == null ? 1 : level), prev = s[k] | 0;
    if (n > prev) { s[k] = n; jset("bt_stars_" + slug, s); }
    return { prev: prev, best: Math.max(prev, n) };
  }
  var ACH = [
    ["first_game", "First steps", "Finish your first game", function (c) { return c.p.gamesPlayed >= 1; }],
    ["first_win", "Winner", "Win a game", function (c) { return c.p.wins >= 1; }],
    ["wins_10", "On a roll", "Win 10 games", function (c) { return c.p.wins >= 10; }],
    ["wins_50", "Champion", "Win 50 games", function (c) { return c.p.wins >= 50; }],
    ["played_25", "Regular", "Finish 25 games", function (c) { return c.p.gamesPlayed >= 25; }],
    ["played_100", "Arcade addict", "Finish 100 games", function (c) { return c.p.gamesPlayed >= 100; }],
    ["variety_5", "Explorer", "Play 5 different games", function (c) { return c.distinct >= 5; }],
    ["variety_20", "Collector", "Play 20 different games", function (c) { return c.distinct >= 20; }],
    ["all_cats", "All-rounder", "Play a game in every category", function (c) { return ["arcade", "board", "cards", "puzzles", "word"].every(function (k) { return c.p.cats[k]; }); }],
    ["three_star", "Perfect", "Earn 3 stars on a level", function (c) { return c.p.three >= 1; }],
    ["three_star_10", "Perfectionist", "Earn 3 stars on 10 levels", function (c) { return c.p.three >= 10; }],
    ["stars_30", "Star gazer", "Collect 30 stars", function (c) { return c.stars >= 30; }],
    ["stars_100", "Constellation", "Collect 100 stars", function (c) { return c.stars >= 100; }],
    ["new_best", "Personal best", "Beat your own high score", function (c) { return !!c.newBest; }],
    ["score_1k", "Four digits", "Score 1,000 in one game", function (c) { return c.score >= 1000; }],
    ["score_10k", "High roller", "Score 10,000 in one game", function (c) { return c.score >= 10000; }],
    ["daily_1", "Daily player", "Complete a Daily Challenge", function (c) { return c.daily.total >= 1; }],
    ["daily_3", "Streak", "Daily Challenge streak of 3 days", function (c) { return c.daily.best >= 3; }],
    ["daily_7", "Dedicated", "Daily Challenge streak of 7 days", function (c) { return c.daily.best >= 7; }],
    ["level_5", "Rising star", "Reach player level 5", function (c) { return c.p.level >= 5; }],
    ["level_10", "Veteran", "Reach player level 10", function (c) { return c.p.level >= 10; }],
    ["night_owl", "Night owl", "Finish a game between midnight and 5am", function (c) { var h = new Date().getHours(); return c.p.gamesPlayed >= 1 && h < 5; }]
  ];
  function achievements() {
    var got = jget("bt_achievements", {});
    return ACH.map(function (a) { return { id: a[0], name: a[1], desc: a[2], unlocked: !!got[a[0]], at: got[a[0]] || null }; });
  }
  function checkAch(ctx) {
    var got = jget("bt_achievements", {}), fresh = [], p = player(), st = jget("bt_daily", {});
    var c = { p: p, distinct: Object.keys(p.games).length, stars: allStars(), score: ctx && ctx.score || 0, newBest: ctx && ctx.newBest, daily: { total: st.total | 0, best: st.best | 0 } };
    ACH.forEach(function (a) { if (!got[a[0]]) { var ok = false; try { ok = a[3](c); } catch (e) {} if (ok) { got[a[0]] = Date.now(); fresh.push({ id: a[0], name: a[1], desc: a[2] }); } } });
    if (fresh.length) {
      jset("bt_achievements", got);
      fresh.forEach(function (a, i) { setTimeout(function () { toast("Achievement unlocked", a.name + ": " + a.desc, "ach"); sfx("achievement"); }, 600 + i * 900); });
    }
    return fresh;
  }
  function levelComplete(level, n, score) {
    var slug = SLUG || "game"; n = Math.max(0, Math.min(3, n | 0));
    var r = saveStars(slug, level, n);
    if (n === 3 && r.prev < 3) { var p = player(); p.three++; savePlayer(p); }
    if (n > r.prev) addXp((n - r.prev) * 10);
    if (n > 0) sfx("star");
    toast("Level " + (level == null ? 1 : level) + " complete", n + (n === 1 ? " star" : " stars") + (num(score) !== null ? " \u00b7 score " + fmt(score) : ""), "star");
    var fresh = checkAch({ score: num(score) || 0 });
    return { level: level, stars: n, best: r.best, achievements: fresh };
  }

  /* ---------- Modal helper (focus trap, keys kept from the game) ---------- */
  var openModal = null;
  function showModal(box, onEsc, kind) {
    closeModal(true);
    box._prev = d.activeElement; box._esc = onEsc; box._kind = kind;
    (d.body || html).appendChild(box); openModal = box; html.classList.add("gx-modal-open");
    var f = box.querySelector("[data-autofocus]") || box.querySelector("button, a[href]");
    if (f) { try { f.focus({ preventScroll: true }); } catch (e) { try { f.focus(); } catch (e2) {} } }
  }
  function closeModal(silent) {
    if (!openModal) return; var b = openModal; openModal = null; html.classList.remove("gx-modal-open");
    if (b.parentNode) b.parentNode.removeChild(b);
    if (!silent && b._prev && b._prev.focus && d.contains(b._prev) && b._prev !== d.body) { try { b._prev.focus({ preventScroll: true }); } catch (e) {} }
  }
  function focusables(box) { return Array.prototype.slice.call(box.querySelectorAll("button:not([disabled]), a[href]")).filter(function (n) { return !n.closest("[hidden]"); }); }
  function inField(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "")); }
  w.addEventListener("keydown", function (e) {
    if (activePrompt) return;
    if (openModal) {
      var f = focusables(openModal), i = f.indexOf(d.activeElement);
      if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); if (openModal._esc) openModal._esc(); else closeModal(); }
      else if (e.key === "Tab" && f.length) { if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); } }
      else if (e.btSynthetic && f.length && /^Arrow/.test(e.key)) { e.preventDefault(); f[(i + (/Down|Right/.test(e.key) ? 1 : -1) + f.length) % f.length].focus(); }
      else if (e.btSynthetic && (e.key === "Enter" || e.key === " ") && i >= 0) { e.preventDefault(); f[i].click(); }
      e.stopImmediatePropagation(); // the game behind the dialog does not see keys
      return;
    }
    if (!SLUG || CFG.pauseKeys === false || e.defaultPrevented || e.btSynthetic || inField(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    var gm = d.querySelector(".gx-gamemode");
    if (((e.key === "Escape" && !gm) || ((e.key === "p" || e.key === "P") && CATEGORY === "arcade")) && d.querySelector(".gx-bar")) {
      e.preventDefault(); e.stopImmediatePropagation(); pause();
    }
  }, true);
  w.addEventListener("keyup", function (e) { if (openModal) e.stopImmediatePropagation(); }, true);

  function panel(kind, label) {
    var box = el("div", { "class": "gx-screen gx-screen-" + kind, role: "dialog", "aria-modal": "true", "aria-labelledby": "gx-scr-h" });
    var p = el("div", { "class": "gx-panel" }); box.appendChild(p);
    box.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
    return { box: box, p: p };
  }
  function kbtn(label, cls, fn, aria) {
    var b = el("button", { type: "button", "class": "gx-k-btn " + (cls || "") });
    b.textContent = label; if (aria) b.setAttribute("aria-label", aria);
    b.addEventListener("click", fn); return b;
  }
  function clickGame(ids) {
    for (var i = 0; i < ids.length; i++) { var b = d.getElementById(ids[i]); if (b && !b.disabled) { try { b.click(); } catch (e) {} return true; } }
    return false;
  }
  function focusGame() {
    var c = d.getElementById("game-canvas") || gameEl(); if (!c) return;
    if (!c.hasAttribute("tabindex") && !/^(BUTTON|A|INPUT)$/.test(c.tagName)) c.setAttribute("tabindex", "-1");
    try { c.focus({ preventScroll: true }); } catch (e) {}
  }
  function quitHref() { var a = d.querySelector(".gx-bar .gx-back"); return a ? a.getAttribute("href") : "/pages/games/"; }
  function pageTitle() { var h = d.querySelector("#main-content h1"); return h ? h.textContent.trim() : (d.title || "").split("|")[0].trim(); }
  function howText() {
    var main = d.getElementById("main-content"); if (!main) return [];
    var hs = main.querySelectorAll("h2, h3"), box = null;
    for (var i = 0; i < hs.length; i++) if (/how to play|controls|instructions|rules/i.test(hs[i].textContent)) { box = hs[i].closest("section, .card, aside, details") || hs[i].parentNode; break; }
    var out = [];
    if (box) {
      Array.prototype.forEach.call(box.querySelectorAll("li, p"), function (n) { var t = n.textContent.replace(/\s+/g, " ").trim(); if (t && out.length < 8 && !n.querySelector("li")) out.push(t.slice(0, 200)); });
      if (!out.length) { var t = box.textContent.replace(/\s+/g, " ").trim(); if (t) out.push(t.slice(0, 500)); }
    }
    return out;
  }
  function introText() {
    var main = d.getElementById("main-content"), h1 = main && main.querySelector("h1"), n = h1 && h1.nextElementSibling;
    for (var i = 0; n && i < 4; i++, n = n.nextElementSibling) if (n.tagName === "P" && n.textContent.trim()) { var t = n.textContent.replace(/\s+/g, " ").trim(); return t.length > 160 ? t.slice(0, 157).replace(/\s+\S*$/, "") + "\u2026" : t; }
    return "Arrow keys, touch or a controller. Beat your best score.";
  }

  /* Title screen */
  function showTitle() {
    var P = panel("title"), p = P.p, dl = daily(), pl = player(), hi = readHigh(SLUG), ts = totalStars(SLUG);
    p.appendChild(txt(el("div", { "class": "gx-kick" }), "BlueTEXT arcade \u00b7 Player level " + pl.level));
    p.appendChild(txt(el("h2", { id: "gx-scr-h", "class": "gx-scr-title" }), pageTitle()));
    p.appendChild(txt(el("p", { "class": "gx-scr-line" }), introText()));
    var stats = el("div", { "class": "gx-stats" });
    stats.innerHTML = '<div><span>Best</span><b></b></div><div><span>Stars</span><b class="gx-stars-n"></b></div><div><span>Streak</span><b></b></div>';
    var bs = stats.querySelectorAll("b");
    bs[0].textContent = hi === null ? "\u2014" : fmt(hi); bs[1].innerHTML = STAR_SVG; bs[1].appendChild(d.createTextNode(String(ts))); bs[2].textContent = dl.streak + (dl.streak === 1 ? " day" : " days");
    p.appendChild(stats);
    var dc = el("div", { "class": "gx-daily-line" + (dl.slug === SLUG ? " is-here" : "") });
    dc.appendChild(txt(el("strong"), dl.slug === SLUG ? "Today's Daily Challenge is this game" : "Daily Challenge"));
    var goal = el(dl.slug === SLUG ? "span" : "a"); goal.textContent = (dl.done ? "Done: " : "") + dl.goal; if (dl.slug !== SLUG) goal.setAttribute("href", dl.url);
    dc.appendChild(goal); p.appendChild(dc);
    var how = el("div", { "class": "gx-how", id: "gx-how", hidden: "" }), lines = howText();
    if (lines.length) { var ul = el("ul"); lines.forEach(function (t) { ul.appendChild(txt(el("li"), t)); }); how.appendChild(ul); }
    else how.appendChild(txt(el("p"), introText()));
    var row = el("div", { "class": "gx-actions" });
    var play = kbtn("Play", "gx-k-primary gx-k-big", function () { closeModal(true); sfx("start"); gestured = true; musicSync(); clickGame(["game-start"]); setTimeout(focusGame, 30); emit("bt:play"); }, "Play " + pageTitle());
    play.setAttribute("data-autofocus", "");
    var hb = kbtn("How to play", "gx-k-ghost", function () { var open = how.hasAttribute("hidden"); if (open) how.removeAttribute("hidden"); else how.setAttribute("hidden", ""); hb.setAttribute("aria-expanded", open ? "true" : "false"); sfx("click"); });
    hb.setAttribute("aria-expanded", "false"); hb.setAttribute("aria-controls", "gx-how");
    row.appendChild(play); row.appendChild(hb); row.appendChild(toggleBtn("sound")); row.appendChild(toggleBtn("music"));
    p.appendChild(row); p.appendChild(how);
    showModal(P.box, function () { closeModal(true); setTimeout(focusGame, 30); }, "title");
    paintToggles();
  }

  /* Pause menu */
  function pause() {
    if (paused || !SLUG || openModal || !d.body) return false;
    paused = true; html.classList.add("gx-paused"); emit("bt:pause"); musicSync();
    var P = panel("pause"), p = P.p;
    p.appendChild(txt(el("h2", { id: "gx-scr-h", "class": "gx-scr-title" }), "Paused"));
    p.appendChild(txt(el("p", { "class": "gx-scr-line" }), pageTitle()));
    var col = el("div", { "class": "gx-actions gx-col" });
    var res = kbtn("Resume", "gx-k-primary gx-k-big", function () { resume(); }); res.setAttribute("data-autofocus", "");
    col.appendChild(res);
    col.appendChild(kbtn("Restart", "gx-k-ghost", function () { resume(); emit("bt:restart"); clickGame(["game-reset", "game-start"]); setTimeout(focusGame, 30); }));
    var tg = el("div", { "class": "gx-actions" }); tg.appendChild(toggleBtn("sound")); tg.appendChild(toggleBtn("music")); col.appendChild(tg);
    var q = el("a", { "class": "gx-k-btn gx-k-ghost", href: quitHref() }); q.textContent = "Quit to games"; col.appendChild(q);
    p.appendChild(col);
    showModal(P.box, resume, "pause"); paintToggles(); sfx("whoosh");
    return true;
  }
  function resume() {
    if (!paused) return false;
    paused = false; html.classList.remove("gx-paused");
    if (openModal && openModal._kind === "pause") closeModal();
    emit("bt:resume"); musicSync(); setTimeout(focusGame, 20);
    return true;
  }

  /* Next level detection: count "bt:next" listeners added after this script. */
  var nextCount = 0;
  try {
    var _add = w.addEventListener, _rem = w.removeEventListener;
    w.addEventListener = function (t, fn, o) { if (t === "bt:next" && fn) nextCount++; return _add.call(this, t, fn, o); };
    w.removeEventListener = function (t, fn, o) { if (t === "bt:next" && fn && nextCount > 0) nextCount--; return _rem.call(this, t, fn, o); };
  } catch (e) {}
  function onNext(fn) { if (typeof fn === "function") w.addEventListener("bt:next", fn); }

  /* End screen */
  var bestSeen = {}, lastFinish = -1e9;
  function prevBest(slug) { if (!(slug in bestSeen)) bestSeen[slug] = readHigh(slug); return bestSeen[slug]; }
  if (SLUG) prevBest(SLUG); // snapshot before the game writes a new high score
  function finish(o) {
    o = o || {};
    if (o.panel !== false && openModal && openModal._kind === "end") return null;
    if (now() - lastFinish < 800) return null;
    lastFinish = now();
    var slug = SLUG || String(o.slug || "game"), score = num(o.score), won = !!o.won, lower = !!o.lowerIsBetter;
    var prev = prevBest(slug), better = score !== null && (prev === null || (lower ? score < prev : score > prev));
    var newBest = better && prev !== null && (lower || score > 0);
    if (better) {
      bestSeen[slug] = score;
      var stored = readHigh(slug);
      if (!lower && (stored === null || score > stored)) storeSet("bt_arcade_hi_" + slug, String(score));
    }
    var best = bestSeen[slug];
    var st = num(o.stars);
    if (st === null) {
      var ratio = score === null || prev === null || prev === 0 ? null : (lower ? prev / Math.max(score, 1e-9) : score / prev);
      st = won ? (ratio === null || ratio >= 1 ? 3 : ratio >= 0.6 ? 2 : 1) : (ratio === null ? (score > 0 ? 1 : 0) : ratio >= 1 ? 2 : ratio >= 0.5 ? 1 : 0);
    }
    st = Math.max(0, Math.min(3, Math.round(st)));
    var level = o.level != null ? o.level : null, sv = { prev: 0 };
    if (st > 0 && (won || level !== null)) sv = saveStars(slug, level === null ? 1 : level, st);
    var p = player(), cat = CATEGORY || (CATALOG.filter(function (g) { return g.slug === slug; })[0] || {}).category;
    p.gamesPlayed++; if (won) p.wins++; p.games[slug] = (p.games[slug] | 0) + 1; if (cat) p.cats[cat] = 1;
    if (st === 3 && sv.prev < 3 && (won || level !== null)) p.three++;
    savePlayer(p);
    var dl = dailyCheck(slug, score, won);
    var xp = 10 + (won ? 20 : 0) + st * 10 + (newBest ? 15 : 0) + (score ? Math.min(30, Math.floor(Math.log(score + 1) / Math.LN10 * 6)) : 0) + (dl ? 50 : 0);
    var before = player().level; p = addXp(xp);
    var fresh = checkAch({ score: score || 0, newBest: newBest });
    var result = { slug: slug, score: score, won: won, stars: st, best: best, newBest: newBest, xp: xp, player: p, levelUp: p.level > before, achievements: fresh, daily: dl, level: level };
    emit("bt:finish", result);
    if (o.panel === false || !d.body) return result;
    try { endPanel(o, result); } catch (e) {}
    return result;
  }
  function endPanel(o, r) {
    var P = panel(r.won ? "win" : "over"), p = P.p;
    p.appendChild(txt(el("div", { "class": "gx-kick" }), r.level !== null ? "Level " + r.level : pageTitle()));
    p.appendChild(txt(el("h2", { id: "gx-scr-h", "class": "gx-scr-title" }), String(o.label || (r.won ? "You win!" : "Game over")).slice(0, 40)));
    var sr = el("div", { "class": "gx-stars", role: "img", "aria-label": r.stars + " of 3 stars" });
    for (var i = 0; i < 3; i++) { var s = el("span", { "class": "gx-star-i" + (i < r.stars ? " is-on" : "") }, STAR_SVG); s.style.animationDelay = (0.25 + i * 0.28) + "s"; sr.appendChild(s); }
    p.appendChild(sr);
    var stats = el("div", { "class": "gx-stats" });
    stats.innerHTML = '<div><span>Score</span><b></b></div><div><span>Best</span><b></b></div><div><span>XP</span><b></b></div>';
    var bs = stats.querySelectorAll("b");
    bs[0].textContent = r.score === null ? "\u2014" : fmt(r.score); bs[1].textContent = r.best === null || r.best === undefined ? "\u2014" : fmt(r.best); bs[2].textContent = "+" + r.xp;
    p.appendChild(stats);
    if (r.newBest) p.appendChild(txt(el("div", { "class": "gx-badge" }), "New best!"));
    var pl = r.player, span = Math.max(1, pl.nextXp - pl.levelXp), pct = Math.round(100 * (pl.xp - pl.levelXp) / span);
    var xb = el("div", { "class": "gx-xp" });
    xb.appendChild(txt(el("span"), "Player level " + pl.level + (r.levelUp ? " \u2191" : "")));
    var bar = el("div", { "class": "gx-xp-bar", role: "progressbar", "aria-label": "Experience to next level", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) });
    var fill = el("i"); fill.style.width = pct + "%"; bar.appendChild(fill); xb.appendChild(bar);
    p.appendChild(xb);
    if (r.daily) p.appendChild(txt(el("div", { "class": "gx-badge gx-badge-daily" }), "Daily Challenge complete \u00b7 streak " + r.daily.streak));
    if (r.achievements.length) {
      var ul = el("ul", { "class": "gx-ach-list" });
      r.achievements.forEach(function (a) { ul.appendChild(txt(el("li"), a.name + " \u2014 " + a.desc)); });
      p.appendChild(ul);
    }
    var row = el("div", { "class": "gx-actions" });
    var again = kbtn("Play again", "gx-k-primary gx-k-big", function () { closeModal(true); emit("bt:restart"); clickGame(["game-reset", "game-start"]); setTimeout(focusGame, 30); });
    again.setAttribute("data-autofocus", "");
    if (r.won && (nextCount > 0 || o.next === true || typeof o.onNext === "function")) {
      var nx = kbtn("Next level", "gx-k-primary gx-k-big", function () { closeModal(true); var lv = r.level; if (typeof o.onNext === "function") { try { o.onNext(lv); } catch (e) {} } emit("bt:next", { level: lv }); setTimeout(focusGame, 30); });
      nx.setAttribute("data-autofocus", ""); again.removeAttribute("data-autofocus"); again.className = "gx-k-btn gx-k-ghost";
      row.appendChild(nx);
    }
    row.appendChild(again);
    var hub = el("a", { "class": "gx-k-btn gx-k-ghost", href: "/pages/games/" }); hub.textContent = "Games hub"; row.appendChild(hub);
    p.appendChild(row);
    showModal(P.box, function () { closeModal(); }, "end");
    sfx("whoosh");
    if (r.won) {
      setTimeout(function () { sfx("win"); var rc = sr.getBoundingClientRect(); burst(rc.left + rc.width / 2, rc.top + rc.height / 2, { count: 40, color: ["#ffd23f", "#22e6ff", "#ff3fb4", "#9dff3f"] }); }, 120);
    }
    for (var k = 0; k < r.stars; k++) (function (k) { setTimeout(function () { sfx("star"); }, 300 + k * 280); })(k);
  }

  /* gameOver(): keep the rewarded continue, then show the end screen. */
  var legacyGameOver = B.gameOver;
  B.gameOver = function (opts) {
    opts = opts || {};
    var fin = opts.finish === false ? null : function () { finish({ score: opts.score, won: !!opts.won, level: opts.level, label: opts.label, stars: opts.stars }); };
    if (typeof opts.onContinue !== "function") { if (fin) fin(); return legacyGameOver(opts); }
    var settled = false, go = function () { if (!settled) { settled = true; if (fin) fin(); } };
    var wrapped = {}; for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) wrapped[k] = opts[k];
    wrapped.onContinue = function () { settled = true; opts.onContinue(); };
    var offered = legacyGameOver(wrapped);
    if (!offered) { go(); return false; }
    (function wait(t) { setTimeout(function () { if (settled) return; if (activePrompt || adBusy) return wait(600); go(); }, t); })(1500);
    return true;
  };

  /* Bar buttons + init */
  function kitBar() {
    var bar = d.querySelector(".gx-bar"); if (!bar || bar.querySelector(".gx-pause")) return;
    var pb = el("button", { type: "button", "class": "gx-btn gx-ghost gx-pause", "aria-label": "Pause menu", title: "Pause (Esc)" }, ICON.pause + "<span>Pause</span>");
    pb.addEventListener("click", function () { pause(); });
    var mb = toggleBtn("music", "gx-btn gx-ghost gx-mus");
    var snd = bar.querySelector(".gx-snd");
    if (snd) { bar.insertBefore(pb, snd); bar.insertBefore(mb, snd.nextSibling); } else { bar.appendChild(pb); bar.appendChild(mb); }
    paintToggles();
  }
  function kitInit() {
    if (!SLUG || !d.body || d.body.hasAttribute("data-custom-page")) return;
    kitBar();
    if (CFG.title !== false && !d.body.hasAttribute("data-bt-no-title") && d.querySelector(".gx-bar")) showTitle();
  }

  B.shake = shake; B.hitstop = hitstop; B.frozen = frozen; B.burst = burst; B.burstAt = burstAt;
  B.pop = pop; B.floatText = floatText; B.flash = flash; B.toast = toast;
  B.pause = pause; B.resume = resume; B.isPaused = function () { return paused; };
  B.finish = finish; B.onNext = onNext; B.showTitle = function () { if (SLUG && !openModal) showTitle(); };
  B.levelComplete = levelComplete; B.stars = stars; B.totalStars = totalStars; B.allStars = allStars;
  B.player = player; B.achievements = achievements; B.daily = daily; B.catalog = function () { return CATALOG.slice(); };
  B.music = music; B.musicOn = musicOn; B.setMusic = setMusic; B.setSound = setSound;
  B.slug = SLUG;

  function init() { try { buildBar(); } catch (e) {} try { startPolling(); } catch (e) {} try { if (slugFromPath()) autoSounds(); } catch (e) {} try { kitInit(); } catch (e) {} }
  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", init); else init();

  // ---------------------------------------------------------------------
  // Phones: compact intro and bring the game area into view on first play
  // ---------------------------------------------------------------------
  (function phoneFit() {
    var d = document, w = window;
    var main = d.getElementById("main-content");
    if (!main || !w.matchMedia || d.body.hasAttribute("data-custom-page")) return;
    var small = function () { return w.matchMedia("(max-width: 768px)").matches; };
    var h1 = main.querySelector("h1");
    if (!h1) return;
    // The intro paragraph: first <p> after the h1 (or the cabinet bar) in the same block.
    var intro = null, n = h1.nextElementSibling;
    for (var i = 0; n && i < 3; i++, n = n.nextElementSibling) {
      if (n.tagName === "P") { intro = n; break; }
    }
    if (intro && intro.textContent.length > 90) {
      intro.classList.add("gx-intro");
      var more = d.createElement("button");
      more.type = "button"; more.className = "gx-more"; more.textContent = "More";
      more.setAttribute("aria-expanded", "false");
      more.addEventListener("click", function () {
        var open = intro.classList.toggle("is-open");
        more.textContent = open ? "Less" : "More";
        more.setAttribute("aria-expanded", open ? "true" : "false");
      });
      intro.insertAdjacentElement("afterend", more);
    }
    // Game area: the card around the canvas, else the first card after the intro.
    var canvas = d.getElementById("game-canvas");
    var area = (canvas && canvas.closest(".card")) || null;
    if (!area) {
      var cards = main.querySelectorAll(".card");
      for (var c = 0; c < cards.length; c++) {
        if (!/how to play|controls|instructions|scoreboard/i.test((cards[c].querySelector("h2,h3") || {}).textContent || "")) { area = cards[c]; break; }
      }
    }
    if (!area) return;
    var done = false;
    main.addEventListener("click", function (e) {
      if (done || !small()) return;
      var b = e.target.closest && e.target.closest("button, .btn");
      if (!b || b.closest(".gx-bar") || b.classList.contains("gx-more")) return;
      var label = (b.id || "") + " " + (b.textContent || "");
      if (!/start|deal|new game|new round|new puzzle|play|begin|restart/i.test(label)) return;
      done = true;
      setTimeout(function () {
        var hdr = d.querySelector(".hdr");
        var off = hdr && getComputedStyle(hdr).position === "sticky" ? hdr.getBoundingClientRect().height : 0;
        var top = area.getBoundingClientRect().top + w.scrollY - off - 6;
        if (Math.abs(area.getBoundingClientRect().top - off) > 40) w.scrollTo({ top: top, behavior: "smooth" });
      }, 60);
    }, true);
  })();
})();
