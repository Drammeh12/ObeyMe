/* Bash Lucent Console. One administrator manages ObeyMe licences: add an
 * organisation, give it a licence key, suspend or reinstate it. The console sees
 * only the basic facts each ObeyMe sends; it has no way into anyone's ObeyMe. */
(() => {
  "use strict";
  const root = document.getElementById("root");

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  async function call(path, method = "GET", body) {
    const r = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(data.error || `Error ${r.status}`); e.code = data.code; e.status = r.status; throw e; }
    return data;
  }
  function toast(t) { const el = document.getElementById("toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("on"), 2600); }
  const brand = () => h("div", { class: "brand" }, h("img", { src: "/logo.png", alt: "" }), h("div", {}, "Bash Lucent Console", h("small", { text: "ObeyMe licences" })));
  const field = (label, attrs) => [h("label", { for: attrs.id, text: label }), h("input", attrs)];
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Never");
  function ago(iso) {
    if (!iso) return "Never";
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 2) return "Just now"; if (m < 60) return `${m} minutes ago`;
    const hr = Math.round(m / 60); if (hr < 48) return `${hr} hours ago`;
    return `${Math.round(hr / 24)} days ago`;
  }
  function qr(text) {
    const m = globalThis.lucentQR.matrix(text), n = m.length + 8;
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${n} ${n}`); svg.setAttribute("class", "qr"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "QR code for your authenticator app");
    let d = "";
    m.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x + 4} ${y + 4}h1v1h-1z`; }));
    const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); p.setAttribute("fill", "#000"); svg.append(p);
    return svg;
  }
  // A form whose submit button shows progress and whose errors show under it.
  function form(onsubmit, ...kids) {
    const err = h("p", { class: "error", role: "alert" });
    const f = h("form", { novalidate: true }, ...kids, err);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = f.querySelector("button[type=submit]");
      err.textContent = ""; btn.disabled = true;
      try { await onsubmit(Object.fromEntries(new FormData(f))); } catch (x) { err.textContent = x.message; } finally { btn.disabled = false; }
    });
    return f;
  }
  const page = (...kids) => { root.replaceChildren(h("div", { class: "auth" }, brand(), ...kids)); root.querySelector("input")?.focus(); };

  // ---------------------------------------------------------------- signed out
  function registerPage() {
    page(h("div", { class: "card" },
      h("h1", { text: "Register the administrator" }),
      h("p", { class: "muted small", text: "This happens once. Only the administrator email set on this server can register, with the one-time setup code from the server's log. After that, registration closes for good." }),
      form(async (v) => { await call("/api/register", "POST", v); boot(); },
        field("Administrator email", { id: "email", name: "email", type: "email", autocomplete: "username", required: true }),
        field("Setup code from the server log", { id: "code", name: "code", autocomplete: "off", required: true }),
        field("Password (at least 12 characters)", { id: "password", name: "password", type: "password", autocomplete: "new-password", minlength: "12", required: true }),
        h("button", { class: "btn primary wide", type: "submit", text: "Register" }))));
  }
  function loginPage(st) {
    page(h("div", { class: "card" },
      h("h1", { text: "Sign in" }),
      h("p", { class: "muted small", text: "For the Bash Lucent administrator only." }),
      form(async (v) => { await call("/api/login", "POST", v); boot(); },
        field("Email", { id: "email", name: "email", type: "email", autocomplete: "username", required: true }),
        field("Password", { id: "password", name: "password", type: "password", autocomplete: "current-password", required: true }),
        st.hasTwoStep ? field("Code from your authenticator app, or a recovery code", { id: "code", name: "code", inputmode: "numeric", autocomplete: "one-time-code" }) : null,
        h("button", { class: "btn primary wide", type: "submit", text: "Sign in" }))));
  }
  async function twoStepPage() {
    const s = await call("/api/2fa/start", "POST", {});
    page(h("div", { class: "card" },
      h("h1", { text: "Turn on two-step login" }),
      h("p", { class: "muted small", text: "The console needs it. Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and others), then enter the 6-digit code it shows." }),
      qr(s.uri),
      h("p", { class: "small muted" }, "Can't scan? Type this key: ", h("span", { class: "mono", text: s.secret })),
      form(async (v) => { const r = await call("/api/2fa/confirm", "POST", v); recoveryPage(r.recoveryCodes); },
        field("6-digit code", { id: "code", name: "code", inputmode: "numeric", autocomplete: "one-time-code", required: true }),
        h("button", { class: "btn primary wide", type: "submit", text: "Turn on" }))));
  }
  function recoveryPage(codes) {
    const box = h("input", { type: "checkbox", id: "saved" });
    const go = h("button", { class: "btn primary wide", disabled: true, text: "Open the console", onclick: () => boot() });
    box.addEventListener("change", () => { go.disabled = !box.checked; });
    page(h("div", { class: "card" },
      h("h1", { text: "Save your recovery codes" }),
      h("p", { class: "muted small", text: "Each one works once, if you lose your phone. They are shown only now." }),
      h("div", { class: "codes" }, codes.map((c) => h("span", { text: c }))),
      h("button", { class: "btn", text: "Download as a text file", onclick: () => {
        const a = h("a", { href: URL.createObjectURL(new Blob([`Bash Lucent Console recovery codes\n\n${codes.join("\n")}\n`], { type: "text/plain" })), download: "bash-lucent-console-recovery-codes.txt" });
        document.body.append(a); a.click(); a.remove();
      } }),
      h("label", { class: "small", for: "saved" }, box, " I have saved these codes somewhere safe"),
      go));
  }

  // ---------------------------------------------------------------- signed in
  function status(o) {
    if (o.status === "active") return { cls: "active", text: "Active" };
    if (o.effectiveAt && Date.parse(o.effectiveAt) > Date.now()) return { cls: "pending", text: `Suspends ${when(o.effectiveAt)}` };
    return { cls: "suspended", text: "Suspended" };
  }
  const where = { on_premises: "Its own servers", nigeria: "In Nigeria", outside: "Outside Nigeria", unknown: "Not known" };

  function drawer(...kids) {
    const d = h("div", { class: "drawer", role: "dialog", "aria-modal": "true", onclick: (e) => { if (e.target === d) d.remove(); } }, h("div", { class: "card" }, ...kids));
    document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { d.remove(); document.removeEventListener("keydown", esc); } });
    document.body.append(d);
    d.querySelector("input, textarea, button")?.focus();
    return d;
  }
  function showKey(org, key, fresh) {
    const d = drawer(
      h("h2", { text: fresh ? `${org.name} is added` : `New licence key for ${org.name}` }),
      h("p", { class: "small muted", text: fresh ? "Give this licence key to the organisation. It is shown only now." : "The old key has stopped working. Give this one to the organisation. It is shown only now." }),
      h("div", { class: "keybox", text: key }),
      h("p", { class: "small muted" }, "They add two variables to their ObeyMe and restart it:"),
      h("div", { class: "keybox small", text: `OBEYME_LICENCE_URL=${location.origin}\nOBEYME_LICENCE_KEY=${key}` }),
      h("div", { class: "row" },
        h("button", { class: "btn", text: "Copy key", onclick: async () => { try { await navigator.clipboard.writeText(key); toast("Copied"); } catch { toast("Copy it by hand"); } } }),
        h("button", { class: "btn primary", text: "Done", onclick: () => { d.remove(); dashboard(); } })));
  }
  function addOrg() {
    const d = drawer(h("h2", { text: "Add an organisation" }),
      h("p", { class: "small muted", text: "This makes a licence key for its ObeyMe. Nothing else is needed from them." }),
      form(async (v) => { const r = await call("/api/orgs", "POST", v); d.remove(); showKey(r.org, r.licenceKey, true); },
        field("Organisation name", { id: "name", name: "name", required: true }),
        field("Contact email", { id: "contact", name: "contact", type: "email", required: true }),
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => d.remove() }), h("button", { class: "btn primary", type: "submit", text: "Add and make key" }))));
  }
  function suspendOrg(o) {
    const d = drawer(h("h2", { text: `Suspend ${o.name}` }),
      h("p", { class: "small muted", text: "From the time below, their ObeyMe refuses AI requests and agent actions. Their people can still sign in and read every record and receipt. They see your reason." }),
      form(async (v) => { await call(`/api/orgs/${o.id}/suspend`, "POST", { reason: v.reason, graceHours: Number(v.graceHours) }); d.remove(); toast("Suspension set"); dashboard(); },
        h("label", { for: "reason", text: "Reason (they will see this)" }), h("textarea", { id: "reason", name: "reason", required: true }),
        h("label", { for: "graceHours", text: "Notice before it starts" }),
        h("select", { id: "graceHours", name: "graceHours" },
          h("option", { value: "72", text: "3 days (recommended)" }), h("option", { value: "168", text: "7 days" }),
          h("option", { value: "24", text: "1 day" }), h("option", { value: "0", text: "Straight away (at their next hourly check)" })),
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => d.remove() }), h("button", { class: "btn primary", type: "submit", text: "Suspend" }))));
  }
  async function act(o, what) {
    if (what === "reinstate") { await call(`/api/orgs/${o.id}/reinstate`, "POST", {}); toast(`${o.name} reinstated`); return dashboard(); }
    const r = await call(`/api/orgs/${o.id}/key`, "POST", {}); showKey(r.org, r.licenceKey, false);
  }
  function orgCard(o) {
    const st = status(o), f = o.facts;
    return h("article", { class: `org ${st.cls}` },
      h("div", { class: "org-top" },
        h("div", {}, h("h3", { text: o.name }), h("p", { class: "small muted", text: `${o.contact}. Key ends ${o.keyEnds}.` })),
        h("span", { class: `pill ${st.cls}`, text: st.text })),
      o.reason ? h("p", { class: "reason", text: `Reason: ${o.reason}` }) : null,
      f ? h("div", { class: "facts" },
        h("div", {}, h("b", { text: where[f.location] || "Not known" }), "Where it runs"),
        h("div", {}, h("b", { class: "num", text: String(f.people) }), "People"),
        h("div", {}, h("b", { class: "num", text: String(f.activeAgents) }), "Active agents"),
        h("div", {}, h("b", { class: "num", text: String(f.requestsToday) }), "AI requests today"),
        h("div", {}, h("b", { text: f.version || "?" }), f.demo ? "Version (demo)" : "Version"),
        h("div", {}, h("b", { text: ago(o.lastCheckinAt) }), "Last check-in"))
        : h("p", { class: "small muted", text: "Has not checked in yet. It will once they add the licence key and restart ObeyMe." }),
      h("div", { class: "actions" },
        o.status === "active" ? h("button", { class: "btn danger", text: "Suspend", onclick: () => suspendOrg(o) })
          : h("button", { class: "btn primary", text: "Reinstate", onclick: () => act(o, "reinstate").catch((e) => toast(e.message)) }),
        h("button", { class: "btn", text: "New licence key", onclick: () => act(o, "key").catch((e) => toast(e.message)) })));
  }
  async function dashboard() {
    const { orgs, events } = await call("/api/orgs");
    root.replaceChildren(
      h("header", { class: "top" }, brand(), h("button", { class: "btn", text: "Sign out", onclick: async () => { await call("/api/logout", "POST", {}); boot(); } })),
      h("main", { class: "wrap" },
        h("div", { class: "head" }, h("div", {}, h("h1", { text: "Organisations" }), h("p", { class: "muted small", text: `${orgs.length} with an ObeyMe licence` })),
          h("button", { class: "btn primary", text: "Add an organisation", onclick: addOrg })),
        h("p", { class: "note", text: "You see only what each ObeyMe sends once an hour: its name, version, where it runs and a few counts. No prompts, answers, receipts or names of people ever reach this console, and it cannot sign in to anyone's ObeyMe." }),
        orgs.length ? h("div", { class: "orgs" }, orgs.map(orgCard)) : h("div", { class: "card" }, h("p", { text: "No organisations yet. Add one to make its licence key." })),
        h("div", { class: "card log" },
          h("h2", { text: "What happened" }),
          events.length ? h("ul", { class: "events" }, events.map((e) => h("li", {}, h("time", { datetime: e.at, text: when(e.at) }), e.text))) : h("p", { class: "muted", text: "Nothing yet." }))));
  }

  async function boot() {
    try {
      const st = await call("/api/state");
      if (!st.registered) return registerPage();
      if (!st.signedIn) return loginPage(st);
      if (st.twoStepNeeded) return twoStepPage();
      return dashboard();
    } catch (e) { root.replaceChildren(h("p", { class: "boot", text: e.message })); }
  }
  boot();
})();
