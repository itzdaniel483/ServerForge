/* Demo banner v2: drop-in for every portfolio demo app (contract: ../DEMO-API.md, "Visitor status").
 * <script src="/__demo/demo-banner.js" defer></script>
 * Always visible in a demo, even when status can't be fetched, so a missing banner never implies an unrestricted app.
 * Polls GET /__demo/status serially (5s, 5s timeout, backoff on errors). Reloads at most once, and only after a
 * confirmed new generation with state "ready"; a passing deadline never reloads. All text goes in via textContent.
 * "disabled" labels are cosmetic only; the gateway enforces the real restrictions.
 */
(function () {
  "use strict";
  if (window.__demoBanner) return;
  window.__demoBanner = true;

  var POLL_MS = 5000, TIMEOUT_MS = 5000, MAX_BACKOFF_MS = 60000, RELOAD_KEY = "demoBannerReloadedFor";
  var css =
    "#demo-banner{position:fixed;left:0;right:0;top:0;z-index:2147483000;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:4px 18px;" +
    "padding:7px 16px;font:500 13px/1.4 Inter,-apple-system,'Segoe UI',Roboto,sans-serif;background:#fff8e6;color:#5a3d00;border-bottom:1px solid #f0dfa8}" +
    "#demo-banner b{font-family:'JetBrains Mono',ui-monospace,Menlo,monospace;font-weight:600}" +
    "#demo-banner a{color:inherit;text-decoration:underline}" +
    "#demo-banner[data-state=error],#demo-banner[data-state=unknown]{background:#fdecec;color:#7a1414;border-color:#f3c2c2}" +
    "#demo-banner[data-state=paused]{background:#eef0f3;color:#3b4250;border-color:#d8dce3}" +
    "html.has-demo-banner body{padding-top:var(--demo-banner-h,36px)!important}" +
    "[data-demo-disabled]{opacity:.75;cursor:not-allowed!important}" +
    "[data-demo-disabled]::after{content:'disabled in demo';margin-left:8px;padding:1px 6px;border-radius:4px;vertical-align:middle;white-space:nowrap;font:600 10px/1.5 ui-monospace,Menlo,monospace;background:#fff3d6;color:#5c3300}" +
    "@media (prefers-color-scheme:dark){#demo-banner{background:#2a2210;color:#ffd98a;border-color:#4a3b16}" +
    "#demo-banner[data-state=error],#demo-banner[data-state=unknown]{background:#2c1414;color:#ffb4b4;border-color:#5a2424}" +
    "#demo-banner[data-state=paused]{background:#1d2230;color:#c9d1e0;border-color:#323a4d}}";

  function el(tag, text) { var e = document.createElement(tag); if (text != null) e.textContent = text; return e; }
  function fmt(ms) {
    var s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var mm = (h ? String(m).padStart(2, "0") : m) + ":" + String(r).padStart(2, "0");
    return h ? h + ":" + mm : mm;
  }
  function safeUrl(u) {
    if (typeof u !== "string" || !u) return null;
    try { var p = new URL(u, location.href); return (p.protocol === "https:" || p.protocol === "http:") ? p.href : null; } catch (e) { return null; }
  }
  function store(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) { return null; } }

  // --- DOM -------------------------------------------------------------------------------------------
  var bar, msg, login, back, clockTimer = null, baseline = null, offset = 0, resetAt = NaN, failures = 0, disabled = [];
  var reloadPending = false;   // in-memory guard: works even when sessionStorage is unavailable
  function measure() { document.documentElement.style.setProperty("--demo-banner-h", bar.offsetHeight + "px"); }
  function build() {
    document.head.appendChild(el("style", css));
    bar = el("div"); bar.id = "demo-banner"; bar.setAttribute("role", "status"); bar.setAttribute("aria-live", "polite");
    msg = el("span", "Demo mode"); login = el("span"); back = el("a", "← Portfolio"); back.hidden = true;
    bar.appendChild(msg); bar.appendChild(login); bar.appendChild(back);
    document.body.appendChild(bar);
    document.documentElement.classList.add("has-demo-banner");
    measure();
    if (window.ResizeObserver) new ResizeObserver(measure).observe(bar); else window.addEventListener("resize", measure);
  }
  function setMsg(state, parts) {   // parts: array of strings / {b: string}
    bar.setAttribute("data-state", state);
    msg.textContent = "";
    parts.forEach(function (p) { msg.appendChild(typeof p === "string" ? document.createTextNode(p) : el("b", p.b)); });
  }
  function stopClock() { if (clockTimer) { clearInterval(clockTimer); clockTimer = null; } }
  function tick() {
    if (isNaN(resetAt)) { setMsg("ready", ["Demo mode · no reset scheduled"]); return; }
    var left = resetAt - (Date.now() + offset);
    setMsg("ready", left > 0 ? ["Demo mode · resets in ", { b: fmt(left) }] : ["Demo mode · resetting shortly…"]);
  }

  // --- status handling ------------------------------------------------------------------------------
  function render(s) {
    var now = Date.parse(s.serverNow); offset = isNaN(now) ? 0 : now - Date.now();
    resetAt = s.resetAt == null ? NaN : Date.parse(s.resetAt);
    login.textContent = "";
    if (typeof s.username === "string" && s.username) {
      login.appendChild(document.createTextNode("Login: ")); login.appendChild(el("b", s.username));
      if (typeof s.password === "string" && s.password) { login.appendChild(document.createTextNode(" / ")); login.appendChild(el("b", s.password)); }
    }
    var url = safeUrl(s.portfolioUrl); back.hidden = !url; if (url) back.href = url;
    disabled = Array.isArray(s.disabled) ? s.disabled : [];
    markDisabled();

    stopClock();
    if (s.state === "ready") { tick(); clockTimer = setInterval(tick, 1000); }
    else if (s.state === "resetting") setMsg("resetting", ["Demo mode · resetting, back in a moment…"]);
    else if (s.state === "paused") setMsg("paused", ["Demo mode · paused by the owner"]);
    else setMsg("error", ["Demo mode · temporarily unavailable"]);

    // Reload handshake: baseline on first good status; reload once for a different generation that is ready.
    var gen = typeof s.generation === "string" && s.generation ? s.generation : null;
    if (!gen) return;
    if (baseline === null) { baseline = gen; return; }
    if (gen !== baseline && s.state === "ready" && !reloadPending && store(RELOAD_KEY) !== gen) {
      reloadPending = true; store(RELOAD_KEY, gen);
      setMsg("ready", ["Demo has been reset · reloading…"]);
      location.reload();
    }
  }
  function renderError(code) {
    stopClock();
    if (code === "SESSION_REQUIRED" || code === "SESSION_EXPIRED") {
      setMsg("paused", [code === "SESSION_EXPIRED" ? "Demo session expired · " : "Demo mode · "]);
      var a = el("a", "Start a new demo session"); a.href = "/__demo/start"; msg.appendChild(a);
      return "stop";   // never auto-create sessions or loop
    }
    setMsg("unknown", ["Demo mode · status unavailable"]);
  }

  var inflight = false, pending = null, waiting = false;
  function poll() {
    if (inflight || reloadPending) return;
    inflight = true;
    var ctl = window.AbortController ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, TIMEOUT_MS);
    function done(ms) { clearTimeout(to); inflight = false; if (ms != null && !reloadPending) next(ms); }
    fetch("/__demo/status", { credentials: "same-origin", cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (body) { return { ok: r.ok, body: body }; });
      })
      .then(function (res) {
        if (res.ok && res.body && typeof res.body.state === "string") { failures = 0; render(res.body); return done(POLL_MS); }
        var code = res.body && res.body.error && res.body.error.code;
        if (renderError(code) === "stop") return done(null);
        failures++; done(Math.min(MAX_BACKOFF_MS, POLL_MS * Math.pow(2, failures)));
      })
      .catch(function () { renderError(null); failures++; done(Math.min(MAX_BACKOFF_MS, POLL_MS * Math.pow(2, failures))); });
  }
  function next(ms) {
    clearTimeout(pending);
    pending = setTimeout(function () { pending = null; if (document.hidden) waiting = true; else poll(); }, ms);
  }
  // Resync as soon as the tab is visible again: cancel any pending delay/backoff, but never overlap a request.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden || !(waiting || pending)) return;
    waiting = false; clearTimeout(pending); pending = null; poll();
  });

  function markDisabled() {
    if (!disabled.length) return;
    var want = disabled.map(function (l) { return String(l).trim().toLowerCase(); });
    document.querySelectorAll("button,a,[role=button],input[type=submit],input[type=button]").forEach(function (n) {
      if (n.hasAttribute("data-demo-disabled") || bar.contains(n)) return;
      if (want.indexOf((n.textContent || n.value || "").trim().toLowerCase()) === -1) return;
      n.setAttribute("data-demo-disabled", ""); n.setAttribute("aria-disabled", "true");
      n.addEventListener("click", function (e) { e.preventDefault(); e.stopImmediatePropagation(); }, true);
    });
  }

  function start() {
    build();
    setMsg("unknown", ["Demo mode · checking status…"]);
    new MutationObserver(function () { markDisabled(); }).observe(document.body, { childList: true, subtree: true });
    poll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
