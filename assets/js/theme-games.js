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

  function toggleFullscreen(target, btn) {
    var fsEl = d.fullscreenElement || d.webkitFullscreenElement;
    try {
      if (fsEl) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); return; }
      if (target.classList.contains("gx-fs-fallback")) { target.classList.remove("gx-fs-fallback"); btn.setAttribute("aria-pressed", "false"); return; }
      var req = target.requestFullscreen || target.webkitRequestFullscreen;
      if (req) {
        var p = req.call(target);
        if (p && p.catch) p.catch(function () { target.classList.add("gx-fs-fallback"); btn.setAttribute("aria-pressed", "true"); });
      } else { target.classList.add("gx-fs-fallback"); btn.setAttribute("aria-pressed", "true"); }
    } catch (e) { target.classList.toggle("gx-fs-fallback"); }
  }

  function buildBar() {
    var canvas = d.getElementById("game-canvas");
    var main = d.getElementById("main-content");
    if (!canvas || !main || d.querySelector(".gx-bar")) return;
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
    var fs = el("button", { type: "button", "class": "gx-btn", "aria-pressed": "false", "aria-label": "Toggle fullscreen" }, ICON.full + "<span>Fullscreen</span>");
    function paintHi() { var v = readHigh(slug); hi.textContent = v === null ? "" : "HI " + v; }
    paintHi();
    w.addEventListener("storage", paintHi);
    setInterval(paintHi, 3000);
    snd.addEventListener("click", function () { storeSet(SOUND_KEY, soundOn() ? "0" : "1"); snd.setAttribute("aria-pressed", soundOn() ? "true" : "false"); blip(880); });
    var target = canvas.closest ? (canvas.closest(".card") || canvas.parentNode) : canvas.parentNode;
    fs.addEventListener("click", function () { toggleFullscreen(target, fs); });
    d.addEventListener("fullscreenchange", function () { fs.setAttribute("aria-pressed", d.fullscreenElement ? "true" : "false"); });
    d.addEventListener("keydown", function (e) { if (e.key === "Escape" && target.classList.contains("gx-fs-fallback")) { target.classList.remove("gx-fs-fallback"); fs.setAttribute("aria-pressed", "false"); } });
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

  /* ---------- Rewarded ads hook (H5 Games Ads Ad Placement API only) ---------- */
  // Never loads an ad script. If the site later adds Google's adsbygoogle
  // script with the Ad Placement API, window.adBreak appears and this works.
  w.BTRewards = w.BTRewards || {
    available: function () { return typeof w.adBreak === "function"; },
    request: function (reason) {
      return new Promise(function (resolve) {
        if (typeof w.adBreak !== "function") { resolve(false); return; }
        var granted = false, done = false;
        function finish(v) { if (!done) { done = true; resolve(v); } }
        try {
          w.adBreak({
            type: "reward",
            name: String(reason || "reward").slice(0, 40),
            beforeReward: function (showAdFn) { try { showAdFn(); } catch (e) { finish(false); } },
            adViewed: function () { granted = true; },
            adDismissed: function () { granted = false; },
            adBreakDone: function () { finish(granted); }
          });
        } catch (e) { finish(false); }
        setTimeout(function () { finish(granted); }, 120000);
      });
    }
  };

  function init() { try { buildBar(); } catch (e) {} try { startPolling(); } catch (e) {} }
  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", init); else init();
})();
