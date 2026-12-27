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
    sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9a4 4 0 010 6"/></svg>'
  };

  /* ---------- UI sounds (off by default; key shared with the games) ---------- */
  var SOUND_KEY = "bt_arcade_sound";
  var actx = null;
  function soundOn() { return store(SOUND_KEY) === "1"; }
  function blip(freq) {
    if (!soundOn()) return;
    try {
      var AC = w.AudioContext || w.webkitAudioContext; if (!AC) return;
      actx = actx || new AC();
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = "square"; o.frequency.value = freq || 660;
      g.gain.setValueAtTime(0.04, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.08);
      o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.09);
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
    var back = el("a", { "class": "gx-btn gx-ghost", href: "/pages/games/" }, ICON.back + "<span>Games hub</span>");
    back.setAttribute("aria-label", "Back to Games hub");
    var t = el("span", { "class": "gx-title" }); t.textContent = title;
    var hi = el("span", { "class": "gx-hi", "aria-live": "polite" });
    var pad = el("span", { "class": "gx-pad", hidden: "" }); pad.textContent = "Controller connected";
    var snd = el("button", { type: "button", "class": "gx-btn gx-ghost", "aria-pressed": soundOn() ? "true" : "false", "aria-label": "UI sounds" }, ICON.sound + "<span>Sound</span>");
    var fs = el("button", { type: "button", "class": "gx-btn gx-gm-btn", "aria-pressed": "false", "aria-label": "Play in game mode (fullscreen)" }, ICON.full + "<span>Game mode</span>");
    function paintHi() { var v = readHigh(slug); hi.textContent = v === null ? "" : "HI " + v; }
    paintHi();
    w.addEventListener("storage", paintHi);
    setInterval(paintHi, 3000);
    snd.addEventListener("click", function () { storeSet(SOUND_KEY, soundOn() ? "0" : "1"); snd.setAttribute("aria-pressed", soundOn() ? "true" : "false"); blip(880); });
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

  var activePrompt = null;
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
      if (finished) return; finished = true; closePrompt();
      if (typeof opts.onDone === "function") { try { opts.onDone(granted); } catch (e) {} }
    }
    function skip() { done(false); }
    try {
      w.adBreak({
        type: "reward",
        name: String(opts.reason || "reward").slice(0, 40),
        beforeReward: function (showAdFn) {
          showPrompt(label, function () { try { showAdFn(); } catch (e) { done(false); } }, skip);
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

  function init() { try { buildBar(); } catch (e) {} try { startPolling(); } catch (e) {} }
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
