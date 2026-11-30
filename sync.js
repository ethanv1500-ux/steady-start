/* Steady Start sync (installed app only).
   Signs in with an emailed 6-digit code and keeps one small record per person in
   Supabase (table app_state, locked by row-level security to its owner).
   The page saves to localStorage and fires "steady:save"; this file pushes that,
   and on open/focus pulls the record. Newest savedAt wins. */
(function () {
  "use strict";
  const CFG = window.STEADY_SYNC;
  const KEY = "steady-start-v1";
  const btn = document.getElementById("sync-btn");
  const panel = document.getElementById("sync-panel");
  if (!CFG || !CFG.url || !CFG.key || !window.supabase || !btn || !panel) return;

  const sb = window.supabase.createClient(CFG.url, CFG.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "steady-start-auth" }
  });

  let user = null, lastSync = null, pushTimer = null, busy = false;
  let step = "email", pendingEmail = "", msg = "", msgKind = "info";
  let justUpdated = !!sessionStorage.getItem("steady-synced");

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
    return n;
  }
  const local = () => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { return null; } };
  const say = (text, kind) => { msg = text; msgKind = kind || "info"; };
  const errText = e => (e && e.message) ? e.message : "No connection";

  btn.hidden = false;
  btn.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    btn.setAttribute("aria-expanded", String(!panel.hidden));
    render();
    if (!panel.hidden) { const f = panel.querySelector("input"); if (f) f.focus(); }
  });

  /* ---------- data ---------- */
  async function push(data) {
    if (!user || !data) return;
    const { error } = await sb.from("app_state").upsert({ user_id: user.id, data, updated_at: new Date().toISOString() });
    if (error) throw error;
    lastSync = new Date();
  }
  async function pull() {
    if (!user) return;
    const { data, error } = await sb.from("app_state").select("data").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    const mine = local(), theirs = data && data.data;
    const mt = (mine && mine.savedAt) || 0, tt = (theirs && theirs.savedAt) || 0;
    if (theirs && tt > mt) {
      // The other device changed last: take its copy and redraw the page with it.
      localStorage.setItem(KEY, JSON.stringify(theirs));
      sessionStorage.setItem("steady-synced", "1");
      location.reload();
      return;
    }
    if (mine && mt > tt) await push(mine);
    lastSync = new Date();
  }
  async function syncNow() {
    if (busy || !user) return;
    busy = true; render();
    try { await pull(); if (msgKind === "warn" || msgKind === "bad") say(""); }
    catch (e) { say("Couldn't sync (" + errText(e) + "). Your changes are safe on this device and will sync next time.", "warn"); }
    busy = false; render();
  }

  window.addEventListener("steady:save", e => {
    if (!user) return;
    clearTimeout(pushTimer);
    const data = e.detail;
    pushTimer = setTimeout(() => {
      push(data).then(() => { say(""); render(); })
        .catch(() => { say("You're offline. Changes will sync when you're back online.", "warn"); render(); });
    }, 1200);
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
  window.addEventListener("online", () => syncNow());

  sb.auth.onAuthStateChange((_event, session) => {
    const wasSignedIn = !!user;
    user = session ? session.user : null;
    btn.classList.toggle("on", !!user);
    btn.textContent = user ? (justUpdated ? "Updated" : "Synced") : "Sync";
    if (justUpdated) { justUpdated = false; setTimeout(() => { if (user) btn.textContent = "Synced"; }, 4000); }
    // Run Supabase calls outside this callback (calling them inside can stall the client).
    if (user && !wasSignedIn) setTimeout(syncNow, 0); else render();
  });

  /* ---------- sign-in ---------- */
  async function sendCode(email) {
    busy = true; say(""); render();
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    busy = false;
    if (error) { say("Couldn't send the code: " + errText(error), "bad"); render(); return; }
    pendingEmail = email; step = "code";
    say("Check your email for a 6-digit code. It can take a minute.");
    render();
    const f = panel.querySelector("#sync-code"); if (f) f.focus();
  }
  async function verify(code) {
    busy = true; say(""); render();
    const { error } = await sb.auth.verifyOtp({ email: pendingEmail, token: code, type: "email" });
    busy = false;
    if (error) { say("That code didn't work: " + errText(error), "bad"); render(); return; }
    step = "email"; say("Signed in. This device now syncs.", "good"); render();
  }
  async function signOut() {
    await sb.auth.signOut().catch(() => {});
    say("Signed out. Your answers stay on this device.");
    render();
  }
  async function deleteCloud() {
    if (!user) return;
    if (panel.dataset.confirmDelete !== "1") { panel.dataset.confirmDelete = "1"; say("Press “Delete synced copy” again to confirm. This removes the copy in the cloud, not the one on this device.", "warn"); render(); return; }
    panel.dataset.confirmDelete = "";
    const { error } = await sb.from("app_state").delete().eq("user_id", user.id);
    if (error) say("Couldn't delete: " + errText(error), "bad");
    else say("Deleted the synced copy. Other devices keep their own copies until you clear them.", "good");
    render();
  }

  /* ---------- panel ---------- */
  function render() {
    if (panel.hidden) return;
    const head = el("div", { class: "row", style: "justify-content:space-between" },
      el("h3", { text: "Sync between your devices" }),
      el("button", { class: "btn small", type: "button", text: "Close", onclick: () => { panel.hidden = true; btn.setAttribute("aria-expanded", "false"); } }));
    const note = msg ? el("div", { class: "notice small " + (msgKind === "info" ? "info" : msgKind) }, el("span", { text: msg })) : null;
    let body;
    if (user) {
      body = [
        el("p", null, "Signed in as ", el("b", { text: user.email || "you" }), "."),
        el("p", { class: "small muted", text: busy ? "Syncing…" : (lastSync ? "Last synced " + lastSync.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + "." : "Not synced yet.") }),
        el("p", { class: "small muted", text: "What syncs: your quiz answers, monthly amount, stock slice and scorecard. Nothing else is stored." }),
        el("div", { class: "row" },
          el("button", { class: "btn small primary", type: "button", text: "Sync now", disabled: busy, onclick: syncNow }),
          el("button", { class: "btn small", type: "button", text: "Sign out", onclick: signOut }),
          el("button", { class: "btn small", type: "button", text: "Delete synced copy", onclick: deleteCloud }))
      ];
    } else if (step === "code") {
      const code = el("input", { type: "text", id: "sync-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "10", placeholder: "123456", style: "width:140px" });
      body = [
        el("p", null, "We sent a code to ", el("b", { text: pendingEmail }), "."),
        el("form", { class: "row", onsubmit: e => { e.preventDefault(); const v = code.value.replace(/\D/g, ""); if (v.length >= 6) verify(v); else { say("Type the code from the email.", "warn"); render(); } } },
          el("label", { class: "f", for: "sync-code" }, "Code", code),
          el("button", { class: "btn primary", type: "submit", text: busy ? "Checking…" : "Sign in", disabled: busy, style: "align-self:end" }),
          el("button", { class: "btn", type: "button", text: "Use a different email", style: "align-self:end", onclick: () => { step = "email"; say(""); render(); } }))
      ];
    } else {
      const email = el("input", { type: "email", id: "sync-email", autocomplete: "email", placeholder: "you@example.com", style: "width:240px" });
      body = [
        el("p", { class: "small muted", text: "Sign in with the same email on your phone and your Mac. Your answers then stay the same on both. We email you a 6-digit code; there's no password." }),
        el("form", { class: "row", onsubmit: e => { e.preventDefault(); const v = email.value.trim(); if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) sendCode(v); else { say("Type a full email address.", "warn"); render(); } } },
          el("label", { class: "f", for: "sync-email" }, "Email", email),
          el("button", { class: "btn primary", type: "submit", text: busy ? "Sending…" : "Send code", disabled: busy, style: "align-self:end" }))
      ];
    }
    panel.replaceChildren(...[head, note, ...body].filter(Boolean));
  }

  if (sessionStorage.getItem("steady-synced")) { sessionStorage.removeItem("steady-synced"); say("Updated with changes from your other device.", "good"); }
})();
