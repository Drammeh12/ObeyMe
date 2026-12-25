/*
 * The ObeyMe dashboard. Plain JavaScript, no outside code, built only with DOM
 * methods and textContent (never innerHTML with data), under a strict
 * Content-Security-Policy.
 */
(() => {
  "use strict";
  const root = document.getElementById("root");
  let ENDED = false;
  let ME = null, CAN = {}, VIEW = "overview", PENDING = 0, STATE = null, JOINS = 0, LIC = null;

  // ---------- helpers ----------
  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "vars") for (const [p, x] of Object.entries(v)) n.style.setProperty(p, x);
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid instanceof Node ? kid : String(kid));
    return n;
  }
  const svgNS = "http://www.w3.org/2000/svg";
  async function api(path, opts = {}) {
    const r = await fetch(path, { method: opts.method || "GET", headers: opts.body !== undefined ? { "content-type": "application/json" } : {}, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, credentials: "same-origin" });
    let data = null; try { data = await r.json(); } catch { /* none */ }
    // Only an ended session sends people back to sign in; a wrong password just shows its message.
    if (r.status === 401 && data && data.code === "signed_out" && ME) { ME = null; ENDED = true; boot(); throw new Error("Please sign in again."); }
    if (!r.ok) { const e = new Error((data && data.error) || `Request failed (${r.status})`); e.code = data && data.code; throw e; }
    return data;
  }
  let tt;
  function toast(text, bad) { const t = document.getElementById("toast"); t.textContent = text; t.className = `toast on${bad ? " bad" : ""}`; clearTimeout(tt); tt = setTimeout(() => { t.className = "toast"; }, 3200); }
  // The chosen country's rules and words (Settings > Country rules). Nigeria until the server says otherwise.
  const R = () => (STATE && STATE.rules) || { id: "ng", country: "Nigeria", inText: "In Nigeria", outText: "Outside Nigeria", dataCentre: "a data centre in Nigeria", authority: "NITDA", authorisation: "NITDA's authorisation", identifiers: "a BVN, NIN, account or card number", currency: { symbol: "₦", name: "naira", locale: "en-NG" }, promise: "Your data is encrypted, and ObeyMe is built to follow the rules of the NDPC, NITDA and the Central Bank of Nigeria.", rules: { cloud: "NITDA National Digital Cloud Policy (2026)", payments: "the CBN's payment-data rule", privacy: "the Nigeria Data Protection Act" }, choices: [] };
  const lc = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  const out = () => lc(R().outText);
  const naira = (n) => (n === null || n === undefined ? "any amount" : `${R().currency.symbol}${Number(n).toLocaleString(R().currency.locale)}`);
  const when = (iso) => { if (!iso) return ""; const d = new Date(iso), s = (Date.now() - d) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : d.toLocaleString(); };
  const lvl = (n) => h("span", { class: `lvl l${n}`, title: LEVELS[n], text: `L${n}` });
  const LEVELS = { 1: "Level 1: open", 2: "Level 2: sensitive", 3: "Level 3: highly sensitive (personal, financial, health)", 4: "Level 4: classified" };
  const DECISION = { ALLOW: ["green", "Allowed"], RESTRICT: ["blue", "Sent with details hidden"], REQUIRE_APPROVAL: ["amber", "Waiting for a person"], DENY: ["red", "Refused"], RECORD: ["gray", "Recorded"], PENDING: ["gray", "Checking"], MASKED: ["blue", "Masked, then restored"], ESCALATE: ["amber", "Escalated"] };
  const decisionPill = (d) => { const [c, t] = DECISION[d] || ["gray", d]; return h("span", { class: `pill ${c}`, text: t }); };
  const STATUS = { active: ["green", "Active"], paused: ["amber", "Paused"], revoked: ["red", "Revoked"], pending: ["amber", "Waiting"], approved: ["blue", "Approved"], executed: ["green", "Done"], rejected: ["red", "Rejected"], failed: ["red", "Failed"], expired: ["gray", "Expired"], denied: ["red", "Refused"] };
  const statusPill = (s) => { const [c, t] = STATUS[s] || ["gray", s]; return h("span", { class: `pill ${c}`, text: t }); };
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.5 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.4-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  /** A password box with an eye button to show or hide what was typed. */
  const withEye = (inp) => {
    const btn = h("button", { type: "button", class: "eye", "aria-label": "Show password", "aria-pressed": "false" });
    btn.innerHTML = EYE;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.innerHTML = show ? EYE_OFF : EYE;
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btn.setAttribute("aria-pressed", String(show));
      inp.focus();
    });
    return h("span", { class: "pwbox" }, inp, btn);
  };
  const field = (label, input, hint) => h("label", { class: "l" }, label,
    input && input.tagName === "INPUT" && input.type === "password" ? withEye(input) : input,
    hint ? h("small", { text: hint }) : null);
  const input = (name, props = {}) => h("input", { class: "i", name, ...props });
  const select = (name, options, value) => h("select", { class: "i", name }, options.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));
  const formData = (f) => Object.fromEntries(new FormData(f).entries());
  function copyBox(label, value, note) {
    const b = h("button", { class: "btn small ghost", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(value); b.textContent = "Copied"; } catch { b.textContent = "Select and copy"; } } }, "Copy");
    return h("div", { class: "secret" }, h("b", { text: label }), h("span", { class: "mono", text: value }), h("div", { class: "btns" }, b, h("span", { class: "small muted", text: note })));
  }
  function qr(text) {
    const m = globalThis.lucentQR.matrix(text), n = m.length + 8;
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${n} ${n}`); svg.setAttribute("class", "qr"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "QR code for your authenticator app");
    const bg = document.createElementNS(svgNS, "rect"); bg.setAttribute("width", n); bg.setAttribute("height", n); bg.setAttribute("fill", "#fff"); svg.append(bg);
    let d = ""; m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
    const p = document.createElementNS(svgNS, "path"); p.setAttribute("d", d); p.setAttribute("fill", "#000"); svg.append(p);
    return svg;
  }
  function drawer(...content) {
    const close = () => { bg.remove(); document.removeEventListener("keydown", esc); };
    const esc = (e) => { if (e.key === "Escape") close(); };
    const box = h("div", { class: "drawer", role: "dialog", "aria-modal": "true" }, h("button", { class: "close", type: "button", "aria-label": "Close", onclick: close }, "×"), ...content);
    const bg = h("div", { class: "drawer-bg", onclick: (e) => { if (e.target === bg) close(); } }, box);
    document.body.append(bg); document.addEventListener("keydown", esc);
    box.querySelector("input, select, button:not(.close)")?.focus();
    return { box, close };
  }
  const brand = () => h("div", { class: "brand logo" }, h("img", { class: "wordmark", src: "/logo.png", alt: "ObeyMe" }), h("small", { text: "Sovereign AI control, by Bash Lucent" }));

  // ---------- the sovereignty statement, on every screen ----------
  function footer() {
    if (!STATE || !STATE.installation) return null;
    // Version, company and links on Overview and Settings only; every other page shows the data promise.
    if (VIEW !== "overview" && VIEW !== "settings") {
      return h("footer", { class: "sov" },
        h("p", { class: "promise", text: R().promise }),
        motto());
    }
    return h("footer", { class: "sov" },
      h("p", { class: "fam" }, h("span", { text: `ObeyMe ${STATE.version || ""}` }), h("span", { text: "A Bash Lucent product" }), h("a", { href: "#location", text: "Location" }), R().id === "ng" ? h("a", { href: "/nitda", text: "Nigeria's rules" }) : null, h("a", { href: "/trust", text: "How ObeyMe handles data" }), h("a", { href: "/about", text: "About" }), h("a", { href: "/terms", text: "Terms" }), h("a", { href: "/privacy", text: "Privacy" }), h("a", { href: "#", "data-tour": "", text: "Watch the video" })),
      motto());
  }
  // One line about the rules, with a link to the page that explains them in full.
  function rulesLine() {
    const shield = document.createElementNS(svgNS, "svg");
    shield.setAttribute("viewBox", "0 0 46 52"); shield.setAttribute("class", "rs-shield"); shield.setAttribute("aria-hidden", "true");
    const a = document.createElementNS(svgNS, "path"); a.setAttribute("d", "M23 2 43 9v15c0 13-8 22-20 26C11 46 3 37 3 24V9Z"); a.setAttribute("fill", "#2f6fe0");
    const b = document.createElementNS(svgNS, "path"); b.setAttribute("d", "m14 26 6 6 12-13"); b.setAttribute("fill", "none"); b.setAttribute("stroke", "#fff"); b.setAttribute("stroke-width", "4"); b.setAttribute("stroke-linecap", "round"); b.setAttribute("stroke-linejoin", "round");
    shield.append(a, b);
    return h("a", { class: "rules-line", href: "/about" }, shield, h("span", {}, h("b", { text: "Control for every AI agent" }), h("small", {}, "Four data levels, approvals, a kill switch and signed records, for any company. Nigeria's rules built in. ", h("span", { class: "go", text: "Read more" }))));
  }
  // ---------- signing in ----------
  // The sky behind the sign-in pages: slow orbits and a few sparks, drawn in CSS, still for people who ask for less motion.
  const sky = () => h("div", { class: "sky", "aria-hidden": "true" }, h("i", { class: "orbit o1" }), h("i", { class: "orbit o2" }), h("i", { class: "orbit o3" }),
    [1, 2, 3, 4, 5, 6, 7].map((n) => h("i", { class: `spark s${n}` })), h("i", { class: "glow g1" }), h("i", { class: "glow g2" }));
  // The idea behind ObeyMe, on every page.
  const motto = () => h("blockquote", { class: "motto" },
    h("p", { text: "The most important company of the last decade built intelligence." }),
    h("p", { class: "next", text: "The most important company of the next decade will govern intelligence." }));

  // ---------- sign in, register, join ----------
  // The front door: the idea, the rules it follows, then the form. Where ObeyMe runs is explained inside the app.
  function authPage(title, form, opts = {}) {
    const again = !!root.querySelector(".auth"); // switching tabs: no entrance animation again
    root.replaceChildren(h("div", { class: "auth" }, sky(), h("div", { class: again ? "box still" : "box" },
      brand(), motto(), rulesLine(),
      h("p", { class: "tourlink" }, h("button", { class: "btn ghost small", type: "button", "data-tour": "" }, "▶ Watch how ObeyMe works")),
      demoLine(),
      opts.tabs ? authTabs(opts.tabs) : null,
      h("div", { class: "card" }, title ? h("h2", { text: title }) : null, opts.lead ? h("p", { class: "small muted", text: opts.lead }) : null, h("div", { class: "mt" }, form)),
      authFooter())));
    root.querySelector(".card input")?.focus();
  }
  const authTabs = (active) => h("div", { class: "auth-tabs", role: "tablist" },
    [["in", "Sign in", loginPage], ["join", "Join your company", () => joinPage()]].map(([k, t, go]) => h("button", { type: "button", role: "tab", "aria-selected": active === k ? "true" : "false", class: active === k ? "on" : null, onclick: () => { history.replaceState(null, "", "/"); go(); } }, t)));
  function demoLine() {
    const f = STATE && STATE.installation;
    return f && f.demo ? h("p", { class: "demo-line", role: "note" }, h("span", { class: "dot" }), "Demo workspace: use sample data only.") : null;
  }
  function authFooter() {
    return h("footer", { class: "auth-foot" },
      h("span", { text: "© 2026 Bash Lucent" }),
      h("a", { href: "/about", text: "About" }), h("a", { href: "/nitda", text: "The rules" }), h("a", { href: "/trust", text: "Security and data" }), h("a", { href: "/terms", text: "Terms" }), h("a", { href: "/privacy", text: "Privacy" }));
  }
  function submitter(f, fn) {
    const err = h("div", { class: "err", role: "alert" }); f.append(err);
    f.addEventListener("submit", async (e) => { e.preventDefault(); err.textContent = ""; const b = f.querySelector("button[type=submit]"); b.disabled = true; try { await fn(formData(f)); } catch (x) { err.textContent = x.message; } finally { b.disabled = false; } });
    return f;
  }
  const linkBtn = (text, fn) => h("button", { class: "linklike", type: "button", onclick: fn }, text);

  // Registering the company: once per installation. The installation code stops a stranger claiming it first.
  function setupPage() {
    const hosted = !!(STATE && STATE.hosted);
    authPage(hosted ? "Create your account" : "Register your company", submitter(h("form", { class: "f" },
      hosted ? null : field("Company name", input("company", { required: true, autocomplete: "organization", placeholder: "e.g. Kola Bank" })),
      hosted ? null : field("Company email", input("companyEmail", { type: "email", required: true, placeholder: "e.g. info@kolabank.ng" }), "Your staff join with work emails at this address's domain."),
      h("div", { class: "two" }, field("Your name", input("name", { required: true, autocomplete: "name" })), field(hosted ? "Your email" : "Your work email", input("email", { type: "email", required: true, autocomplete: "email" }), "You sign in with this.")),
      field("Password", input("password", { type: "password", required: true, minlength: 12, autocomplete: "new-password" }), "At least 12 characters."),
      hosted ? null : field("Installation code", input("code", { required: true, autocomplete: "off" }), "From your IT team: it is printed in the server's log when ObeyMe first starts."),
      h("button", { class: "btn wide", type: "submit" }, hosted ? "Create account" : "Register the company"),
      hosted ? h("p", { class: "forgot" }, "Already have an account? ", linkBtn("Sign in", loginPage)) : null,
      hosted && STATE.humanCheck ? h("p", { class: "small muted", text: "Next, a 20-second face check shows you are a real person. No photo is kept." }) : null), async (d) => {
      // New accounts first show a real person is opening them (human.js): the camera check runs in this browser.
      const hv = hosted && STATE.humanCheck ? await window.HumanCheck.ensure() : {};
      const r = await api("/api/setup", { method: "POST", body: { ...d, ...hv } });
      if (r.companyKeys && r.companyKeys.length) keysPage(r.companyKeys, d.company, twoStepPage); else twoStepPage();
    }), { lead: hosted ? "Free. Once you are in, you add your company and invite your team." : "You become its owner. You can invite your colleagues after this." });
  }
  // "Register your company": one company per ObeyMe, so once it is registered this explains the way in.
  function registerPage() {
    if (STATE.setup || STATE.hosted) return setupPage();
    const c = STATE.company;
    authPage(c ? `${c.name} is registered here` : "Register your company", h("div", {},
      c ? h("p", { text: `This ObeyMe belongs to ${c.name}. Each company has its own ObeyMe, so its records stay apart from everyone else's.` })
        : h("p", { text: "This ObeyMe already has an owner. If that is you, sign in and you will be asked for your company's name and email first." }),
      h("ul", { class: "small steps" },
        h("li", { text: c ? `Work at ${c.name}? Sign in, or use "Join your company" with your invitation code or company key.` : 'Invited by the owner? Use "Join your company" with your invitation code.' }),
        h("li", { text: "Each company has its own ObeyMe. This one is already registered." })),
      h("div", { class: "btns mt" }, h("button", { class: "btn", type: "button", onclick: loginPage }, "Sign in"))));
  }
  // An owner whose ObeyMe was set up before companies existed registers it now, and gets the two company keys.
  function companySetupPage() {
    authPage(STATE.hosted ? "Add your company" : "Register your company", submitter(h("form", { class: "f" },
      field("Company name", input("name", { required: true, autocomplete: "organization", placeholder: "e.g. Kola Bank" })),
      field("Company email", input("email", { type: "email", required: true, placeholder: "e.g. info@kolabank.ng" }), "Your staff join with work emails at this address's domain."),
      h("button", { class: "btn wide", type: "submit" }, STATE.hosted ? "Add the company" : "Register the company")), async (d) => {
      const r = await api("/api/company", { method: "PUT", body: d });
      STATE = await api("/api/state");
      if (r.companyKeys) keysPage(r.companyKeys, d.name, boot); else boot();
    }), { lead: "You're in. Now add your company, so you can invite your team." });
  }
  // Company keys: shown once, to be kept safe; each lets one member of staff ask to join.
  function keysPage(keys, company, next) {
    const text = `ObeyMe company keys${company ? ` for ${company}` : ""}\nEach key works once: a member of staff uses it to ask to join, and an owner or admin accepts the request.\n\n${keys.join("\n")}\n`;
    const saved = h("input", { type: "checkbox" });
    const go = h("button", { class: "btn wide", type: "button", disabled: true, onclick: next }, "Continue");
    saved.addEventListener("change", () => { go.disabled = !saved.checked; });
    authPage("Save your company keys", h("div", {},
      h("p", { class: "small", text: "Give one to a member of staff who should join. Each key works once; when both are used, invite people instead. They will not be shown again." }),
      h("div", { class: "keys" }, keys.map((k) => copyBox("Company key", k, ""))),
      h("div", { class: "btns mt" }, h("a", { class: "btn ghost small", href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: "obeyme-company-keys.txt" }, "Download as a file")),
      h("label", { class: "check mt" }, saved, " I have saved them somewhere safe"),
      h("div", { class: "mt" }, go)));
  }

  // Company sign-in is a plain link: the server sends the browser to the company login and back.
  const ssoOn = () => !!(STATE && STATE.sso && STATE.sso.enabled);
  const ssoLink = (text) => h("a", { class: "btn wide", href: "/api/sso/start" }, text);
  const orLine = (text) => h("p", { class: "or", text });
  function loginPage() {
    if (STATE.setup) return authPage("Sign in", h("div", {}, h("p", { text: "No company is registered on this ObeyMe yet, so there is no one to sign in." }), h("button", { class: "btn wide", type: "button", onclick: setupPage }, "Register your company")), { tabs: "in" });
    const code = field("Code from your authenticator app", input("code", { inputmode: "numeric", autocomplete: "one-time-code", placeholder: "123456" }), "Lost your phone? Use one of your recovery codes.");
    const form = submitter(h("form", { class: "f" },
      field("Work email", input("email", { type: "email", required: true, autocomplete: "email" })),
      field("Password", input("password", { type: "password", required: true, autocomplete: "current-password" })), code,
      h("button", { class: ssoOn() ? "btn ghost wide" : "btn wide", type: "submit" }, "Sign in"),
      h("p", { class: "forgot" }, linkBtn("Forgot password?", forgotPage)),
      STATE.hosted ? h("p", { class: "forgot" }, "Don't have an account? ", linkBtn("Create an account", setupPage)) : null), async (d) => {
      let r;
      try { r = await api("/api/login", { method: "POST", body: d }); }
      catch (x) {
        if (x.code === "locked") return lockedPage(x.message);
        // The account's second step is a passkey: the device checks a fingerprint, face or PIN.
        if (x.code === "passkey_needed") {
          const o = await api("/api/login/passkey/options", { method: "POST", body: {} });
          const credential = await window.Passkey.get(o.options);
          r = await api("/api/login", { method: "POST", body: { ...d, credential } });
        } else throw x;
      }
      if (r.twoStepNeeded) twoStepPage(); else boot();
    });
    const pkErr = h("div", { class: "err", role: "alert" });
    const pkBtn = window.Passkey && window.Passkey.supported() ? h("button", { class: "btn ghost wide pkbtn", type: "button", onclick: async (e) => {
      pkErr.textContent = ""; e.currentTarget.disabled = true; const b = e.currentTarget;
      try {
        const o = await api("/api/login/passkey/options", { method: "POST", body: {} });
        const credential = await window.Passkey.get(o.options);
        await api("/api/login/passkey", { method: "POST", body: { credential } });
        STATE = await api("/api/state"); boot();
      } catch (x) { pkErr.textContent = x.message; b.disabled = false; }
    } }, window.Passkey.icon(), "Sign in with a passkey") : null;
    const pkNote = pkBtn ? h("p", { class: "small muted", text: "Your device asks for its fingerprint, face or PIN. On a computer it may ask you to use your phone or a security key." }) : null;
    const ended = ENDED; ENDED = false;
    authPage(STATE.company ? `Sign in to ${STATE.company.name}` : "Sign in", h("div", {},
      ssoOn() ? [ssoLink(`Sign in with ${STATE.sso.label}`), orLine("or with your ObeyMe password")] : null,
      form, pkBtn ? [orLine("or"), pkBtn, pkNote, pkErr] : null), { tabs: "in", lead: ended ? "You were signed out after a while without activity, to keep your account safe. Sign in again." : null });
  }
  // Too many wrong attempts: the form is closed, and the way back in is shown.
  function lockedPage(message) {
    authPage("Sign-in locked", h("div", {},
      h("p", { text: message }),
      h("ul", { class: "small steps" },
        h("li", { text: "Have your authenticator app and one of your recovery codes? Reset your password now." }),
        h("li", { text: "Staff without recovery codes: ask your company's owner or admin for a password reset link, or for a new invitation to join." })),
      h("div", { class: "btns mt" }, h("button", { class: "btn", type: "button", onclick: forgotPage }, "Reset your password"), h("button", { class: "btn ghost", type: "button", onclick: loginPage }, "Back"))), { tabs: "in" });
  }
  // Joining: with an invitation (link and/or 6-digit code) or a company key. One form for both.
  // An invitation link opens this page with its token filled in.
  function joinPage(inviteToken) {
    if (STATE.setup) return authPage("Join your company", h("div", {}, h("p", { text: "No company is registered on this ObeyMe yet. Ask your company's owner to register it first." }), h("button", { class: "btn wide", type: "button", onclick: setupPage }, "Register your company")), { tabs: "join" });
    const c = STATE.company;
    const invited = !!inviteToken;
    const form = submitter(h("form", { class: "f" },
      field("Work email", input("email", { type: "email", required: true, autocomplete: "email", placeholder: c && c.domain ? `you@${c.domain}` : "" }), invited ? "The email your invitation was sent to." : c && c.domain ? `Use your email at @${c.domain}.` : null),
      field(invited ? "Invitation code" : "Invitation code or company key", input("code", { required: true, autocomplete: "one-time-code", spellcheck: "false", inputmode: invited ? "numeric" : null, placeholder: invited ? "123456" : "123456 or OBEY-XXXXX-..." }),
        invited ? "The 6-digit code that came with your invitation." : "The 6-digit code from your invitation, or a company key from your owner or admin."),
      field("Your name", input("name", { required: true, autocomplete: "name" })),
      field("Choose a password", input("password", { type: "password", required: true, minlength: 12, autocomplete: "new-password" }), "At least 12 characters."),
      h("button", { class: ssoOn() ? "btn ghost wide" : "btn wide", type: "submit" }, "Join")), async (d) => {
      const code = String(d.code || "").trim();
      if (!invited && /^OBEY/i.test(code.replace(/\s/g, ""))) {
        const hv = STATE.humanCheck ? await window.HumanCheck.ensure() : {};
        const r = await api("/api/join", { method: "POST", body: { email: d.email, name: d.name, password: d.password, key: code, ...hv } });
        try { localStorage.setItem("om_join", r.requestToken); } catch {}
        return waitingPage(r.requestToken, d.email);
      }
      await api("/api/invite/accept", { method: "POST", body: { token: inviteToken || "", email: d.email, code, name: d.name, password: d.password } });
      history.replaceState(null, "", "/");
      twoStepPage();
    });
    const name = c ? c.name : "your company";
    authPage(invited ? `You're invited to ${name}` : `Join ${name}`, ssoOn()
      ? h("div", {}, ssoLink(`Join with ${STATE.sso.label}`), h("p", { class: "small muted mt", text: "Use the work email your company knows you by." }), orLine("or with your code"), form)
      : form, { tabs: "join", lead: invited ? "Enter your email and the code from your invitation, then choose a password." : "With an invitation you join straight away. With a company key, an owner or admin accepts you first." });
  }
  // Waiting for an owner or admin. Checks every few seconds, then signs the person in.
  function waitingPage(t, email) {
    const status = h("p", { class: "wait", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), "Waiting for your company to accept your request…");
    const forget = () => { try { localStorage.removeItem("om_join"); } catch {} };
    authPage("Request sent", h("div", {},
      h("p", { text: `We asked ${STATE.company ? STATE.company.name : "your company"} to let ${email || "you"} join. An owner or admin will see your request in ObeyMe. Keep this page open, or come back later on this device.` }),
      status, h("button", { class: "btn ghost small mt", type: "button", onclick: () => { forget(); loginPage(); } }, "Cancel and go back")));
    let stop = false;
    const tick = async () => {
      if (stop || !document.body.contains(status)) return;
      try {
        const r = await api("/api/join/status", { method: "POST", body: { token: t } });
        if (r.status === "accepted" && r.twoStepNeeded) { stop = true; forget(); toast("You were accepted. Welcome."); return twoStepPage(); }
        if (r.status === "accepted") { stop = true; forget(); status.textContent = "You were accepted. Sign in with your email and password."; return; }
        if (r.status === "declined" || r.status === "unknown") { stop = true; forget(); status.textContent = r.status === "declined" ? "Your request was declined. Ask your company's ObeyMe owner or admin." : "This request is not valid any more."; return; }
      } catch {}
      setTimeout(tick, 5000);
    };
    setTimeout(tick, 3000);
  }
  // Forgotten password: the authenticator and a recovery code together, or a link from an admin.
  function forgotPage() {
    authPage("Reset your password", h("div", {},
      submitter(h("form", { class: "f" },
        field("Work email", input("email", { type: "email", required: true, autocomplete: "email" })),
        field("Code from your authenticator app", input("code", { inputmode: "numeric", required: true, autocomplete: "one-time-code", placeholder: "123456" })),
        field("One of your recovery codes", input("recovery", { required: true, autocomplete: "off", placeholder: "XXXX-XXXX" }), "You saved these when you turned on two-step login."),
        field("New password", input("password", { type: "password", required: true, minlength: 12, autocomplete: "new-password" }), "At least 12 characters."),
        h("button", { class: "btn wide", type: "submit" }, "Reset password")), async (d) => { await api("/api/password/forgot", { method: "POST", body: d }); toast("Password changed. Sign in with your new password."); loginPage(); }),
      h("p", { class: "small muted mt", text: "No recovery codes, or lost your phone? Ask your ObeyMe owner or admin to send you a password reset link." }),
      h("p", { class: "forgot" }, linkBtn("Back to sign in", loginPage))), { lead: "For your safety, this needs the code from your phone and one recovery code." });
  }
  function resetPage(t) {
    authPage("Choose a new password", submitter(h("form", { class: "f" },
      field("New password", input("password", { type: "password", required: true, minlength: 12, autocomplete: "new-password" }), "At least 12 characters."),
      field("Code from your authenticator app", input("code", { inputmode: "numeric", autocomplete: "one-time-code", placeholder: "123456" }), "Needed if you have turned on two-step login. A recovery code also works."),
      h("button", { class: "btn wide", type: "submit" }, "Save new password")), async (d) => { await api("/api/password/reset", { method: "POST", body: { token: t, ...d } }); history.replaceState(null, "", "/"); toast("Password changed. Sign in with your new password."); loginPage(); }),
      { lead: "Your other sessions will be signed out." });
  }
  // After company sign-in, people who already use ObeyMe's two-step login enter their code.
  function codePage() {
    authPage("One more step", submitter(h("form", { class: "f" },
      field("6-digit code", input("code", { inputmode: "numeric", required: true, autocomplete: "one-time-code", placeholder: "123456" }), "Lost your phone? Use one of your recovery codes."),
      h("button", { class: "btn wide", type: "submit" }, "Continue"),
      h("button", { class: "btn ghost wide", type: "button", onclick: async () => { await api("/api/logout", { method: "POST", body: {} }); boot(); } }, "Cancel")), async (d) => { await api("/api/2fa/verify", { method: "POST", body: d }); boot(); }),
      { lead: "Enter the code from your authenticator app." });
  }
  async function twoStepPage() {
    const s = await api("/api/2fa/start", { method: "POST", body: {} });
    const pkErr = h("div", { class: "err", role: "alert" });
    const quick = window.Passkey && window.Passkey.supported() ? h("div", { class: "pkquick" },
      h("p", {}, h("b", { text: "Quicker: use a passkey. " }), "Your phone or laptop checks your fingerprint, face or PIN instead of a code."),
      h("button", { class: "btn wide pkbtn", type: "button", onclick: async (e) => {
        const b = e.currentTarget; pkErr.textContent = ""; b.disabled = true;
        try {
          const o = await api("/api/passkeys/options", { method: "POST", body: {} });
          const credential = await window.Passkey.create(o.options);
          await api("/api/passkeys", { method: "POST", body: { credential, name: "My first passkey" } });
          authPage("Your account is protected", h("div", {}, h("p", { text: "From now on you sign in with your fingerprint, face or device PIN. Add a second passkey on another device in Settings, so losing one phone never locks you out." }), h("button", { class: "btn wide mt", type: "button", onclick: boot }, "Continue")));
        } catch (x) { pkErr.textContent = x.message; b.disabled = false; }
      } }, window.Passkey.icon(), "Add a passkey"), pkErr,
      h("p", { class: "small muted", text: "Or set up an authenticator app:" })) : null;
    authPage("Turn on two-step login", submitter(h("form", { class: "f" }, quick,
      h("p", { text: "1. Install Google Authenticator or Microsoft Authenticator on your phone. 2. Tap + and scan this code. 3. Type the 6 digits it shows." }),
      qr(s.uri), h("p", { class: "small muted" }, "Can't scan? Type this key: ", h("span", { class: "mono", text: s.secret })),
      field("6-digit code", input("code", { inputmode: "numeric", required: true, autocomplete: "one-time-code" })),
      h("button", { class: "btn wide", type: "submit" }, "Turn it on")), async (d) => {
      const r = await api("/api/2fa/confirm", { method: "POST", body: d });
      authPage("Save your recovery codes", h("div", {}, h("div", { class: "codes" }, r.recoveryCodes.map((c) => h("span", { text: c }))), h("p", { class: "small muted mt", text: "Store them somewhere safe and offline. With your phone, one of them also resets a forgotten password. They will not be shown again." }), h("button", { class: "btn wide mt", type: "button", onclick: boot }, "I saved them, continue")),
        { lead: "Each works once if you lose your phone." });
    }), { lead: "Required for everyone, before anything else." });
  }

  // ---------- the shell ----------
  const NAV = [["overview", "Overview"], ["ask", "Ask ObeyMe"], ["agents", "Agents"], ["api", "API"], ["approvals", "Approvals"], ["providers", "AI providers"], ["tools", "Tools"], ["vault", "Vault"], ["receipts", "Receipts"], ["location", "Location"], ["readiness", "Readiness"], ["residency", "Residency report"], ["settings", "Settings"]];
  let KILL = { on: false };
  function shell(content, title, sub, extra) {
    const nav = h("nav", { class: "nav", "aria-label": "Main" }, NAV.map(([v, t]) => h("a", { href: `#${v}`, class: VIEW === v ? "on" : null, "aria-current": VIEW === v ? "page" : null }, t, v === "approvals" && PENDING ? h("span", { class: "count", text: String(PENDING) }) : null, v === "settings" && JOINS ? h("span", { class: "count", text: String(JOINS) }) : null)));
    const killBtn = CAN.manage ? h("button", { class: `kill${KILL.on ? " off" : ""}`, type: "button", onclick: toggleKill }, KILL.on ? "Allow AI again" : "Stop all AI") : null;
    // On a phone the menu scrolls sideways: keep it where the person left it.
    const before = root.querySelector(".side");
    const keepX = before ? before.scrollLeft : null;
    root.replaceChildren(h("div", { class: "shell" },
      h("aside", { class: "side" }, brand(), nav, h("div", { class: "me" }, h("b", { text: ME.name }), `${ME.role[0].toUpperCase()}${ME.role.slice(1)}`)),
      h("main", {},
        KILL.on ? h("div", { class: "killbar", role: "alert" }, h("span", { text: `All AI activity is stopped${KILL.by ? ` by ${KILL.by}` : ""}: ${KILL.reason || ""}` }), killBtn) : null,
        licenceBar(),
        JOINS && VIEW !== "settings" ? h("a", { class: "joinbar", href: "#settings" }, h("b", { text: `${JOINS} ${JOINS === 1 ? "person is" : "people are"} waiting to join.` }), " Review the request", JOINS === 1 ? "" : "s", " \u2192") : null,
        h("div", { class: "top" }, h("div", {}, h("h1", { text: title }), sub ? h("p", { text: sub }) : null), h("div", { class: "btns" }, extra || null, KILL.on ? null : killBtn)),
        content, footer())));
    const side = root.querySelector(".side");
    if (keepX !== null) side.scrollLeft = keepX;
    const on = nav.querySelector(".on");
    if (on && side.scrollWidth > side.clientWidth) {
      const l = on.getBoundingClientRect().left - side.getBoundingClientRect().left;
      if (l < 0 || l + on.offsetWidth > side.clientWidth) side.scrollLeft += l - 12;
    }
  }
  // A suspended licence (from the Bash Lucent Console): AI stops, records stay open.
  function licenceBar() {
    const st = LIC && LIC.state;
    if (!st || st.status !== "suspended") return null;
    const why = st.reason ? ` Reason: ${st.reason}.` : "";
    const again = CAN.manage ? h("button", { class: "btn small", text: "Check again", onclick: async () => { const r = await api("/api/licence/check", { method: "POST", body: {} }); LIC = r.licence; toast(LIC.suspended ? "Still suspended." : "The licence is active again."); render(); } }) : null;
    if (LIC.suspended) return h("div", { class: "killbar", role: "alert" }, h("span", { text: `This ObeyMe licence is suspended, so AI requests and agent actions are refused.${why} You can still sign in and read every record. Contact Bash Lucent.` }), again);
    return h("div", { class: "notice", role: "note" }, h("b", { text: "Licence notice. " }), `Bash Lucent will suspend this licence on ${new Date(st.effectiveAt).toLocaleString()}.${why} Contact Bash Lucent before then.`);
  }
  async function toggleKill() {
    if (KILL.on) { if (!confirm("Allow AI activity again?")) return; await api("/api/kill", { method: "POST", body: { on: false } }); toast("AI activity is allowed again."); return render(); }
    const reason = prompt("Stop ALL AI activity now? Every agent and app is refused until you allow it again.\n\nWhy are you stopping it?");
    if (!reason) return;
    try { await api("/api/kill", { method: "POST", body: { on: true, reason } }); toast("All AI activity is stopped."); render(); } catch (e) { toast(e.message, true); }
  }

  // ---------- overview ----------
  async function overview() {
    const o = await api("/api/overview");
    KILL = o.kill; PENDING = o.pending; LIC = o.licence;
    const stat = (n, l, cls) => h("div", { class: `card stat ${cls || ""}` }, h("b", { class: "num", text: String(n) }), h("span", { text: l }));
    const recent = o.recent.length ? h("div", { class: "rows" }, o.recent.map((r) => h("div", { class: "row click", onclick: () => openReceipt(r.id) }, decisionPill(r.decision), h("div", { class: "grow" }, h("div", { class: "t", text: r.reason }), h("div", { class: "m", text: `${r.agent ? r.agent + " · " : ""}${when(r.at)}` })))))
      : h("div", { class: "empty" }, h("b", { text: "Nothing has happened yet." }), "Add an AI provider, register an agent, and its requests will appear here.");
    const steps = !o.providers.length ? h("div", { class: "card mt" }, h("h2", { text: "Get started" }), h("p", { class: "sub", text: "Three steps to put your AI under control." }),
      h("ol", {}, h("li", {}, h("a", { href: "#providers", text: "Add an AI provider" }), `: a model on your own servers, in ${R().country}, or abroad, with the highest data level it may receive.`),
        h("li", {}, h("a", { href: "#agents", text: "Register an agent" }), ": name it, choose the person responsible and its data level, and copy its key."),
        h("li", {}, "Point your app at ObeyMe instead of the AI provider. Every request is then checked, routed and recorded."))) : null;
    shell(h("div", {}, steps,
      h("div", { class: "grid g4" }, stat(o.agents.active, "active agents", "good"), stat(o.pending, "waiting for approval", o.pending ? "warn" : ""), stat(o.today.allowed, "AI requests allowed today"), stat(o.today.refused, "refused today", o.today.refused ? "bad" : "")),
      h("div", { class: "grid g2 mt" },
        h("div", { class: "card" }, h("h2", { text: "Latest decisions" }), h("p", { class: "sub", text: `${o.receipts} signed receipts so far.` }), recent),
        h("div", { class: "card" }, h("h2", { text: "Protection" }), h("dl", { class: "kv" },
          h("dt", { text: "Receipts" }), h("dd", { text: "Signed, linked, cannot be edited" }),
          h("dt", { text: "Prompts kept" }), h("dd", { text: { none: "Nothing", hash: "Fingerprints only", redacted: "Copies with personal details hidden, sealed" }[o.sovereignty.logging] }),
          o.licence && o.licence.enabled ? [h("dt", { text: "Licence" }), h("dd", { text: "Checks in hourly, sending only basic facts (company name, version, where it runs, and counts of people, agents and today's requests)." })] : null,
        h("dt", { text: "Master key" }), h("dd", { text: o.sovereignty.keyFromEnv ? "Set by your operators" : "A file on this server (set OBEYME_DATA_KEY for stronger protection)" }),
          o.shield.connected ? [h("dt", { text: "Lucent Shield" }), h("dd", { text: `Reporting to ${o.shield.target}` })] : null,
          h("dt", { text: "Paused agents" }), h("dd", { text: String(o.agents.paused) }), h("dt", { text: "Revoked agents" }), h("dd", { text: String(o.agents.revoked) }))))), "Overview", "Every AI request and agent action in your organisation, checked against your rules.");
  }

  // ---------- location: where ObeyMe runs, and where each AI request may go ----------
  async function locationView() {
    const o = await api("/api/overview");
    KILL = o.kill; PENDING = o.pending; LIC = o.licence;
    const f = STATE.installation;
    const places = [["on_premises", "On your premises", "Your own servers. Any level, if you allow it.", "#34d399"], ["nigeria", R().inText, `${R().dataCentre[0].toUpperCase()}${R().dataCentre.slice(1)}. Up to Level 4 if you allow it.`, "#7aa7ff"], ["outside", R().outText, `Only Level 1, or Level 2 with ${R().authorisation}.`, "#f87171"]];
    const map = h("div", { class: "map" }, places.map(([k, t, why, c]) => {
      const ps = o.providers.filter((p) => p.location === k);
      return h("div", { vars: { "--c": c } }, h("h3", {}, h("i"), t), h("div", { class: "why", text: why }),
        ps.length ? ps.map((p) => h("div", { class: "p", vars: { "--c": c } }, h("b", {}, p.name, p.enabled ? (p.healthy ? h("span", { class: "pill green", text: "Working" }) : p.lastError ? h("span", { class: "pill red", text: "Not answering" }) : h("span", { class: "pill gray", text: "Not checked" })) : h("span", { class: "pill gray", text: "Off" })),
          h("div", { class: "small muted", text: `May receive data up to Level ${p.maxLevel}` }), h("div", { class: "levels" }, [1, 2, 3, 4].map((l) => h("span", { class: l <= p.maxLevel ? "on" : null }))))) : h("div", { class: "small muted", text: "None." }));
    }));
    const place = f.place ? f.place : f.text;
    const here = f.location === "outside"
      ? `ObeyMe runs ${out()} (${place}). Your account, agents and receipts are stored there, so it refuses data above Level ${f.maxLevel}: personal, financial and government data must be processed in ${R().country}.`
      : f.location === "unknown" ? "Where this ObeyMe runs has not been stated yet."
      : `ObeyMe runs ${f.location === "nigeria" ? `in ${R().country}` : "on your own servers"} (${place}). Your account, agents and receipts are stored here, and it may carry data up to Level ${f.maxLevel}.`;
    shell(h("div", {},
      f.demo ? h("div", { class: "demo", role: "note" }, h("b", { text: "Demonstration. " }), "Use made-up data only. Every level is allowed here so the rules can be shown.") : null,
      h("div", { class: "card" }, h("h2", { text: "Where ObeyMe runs" }), h("p", { text: here })),
      STATE.hosted && R().id === "ng" ? h("div", { class: "card mt", role: "note" }, h("h2", { text: "Planned Nigerian Infrastructure" }),
        h("p", { text: "Bash Lucent plans to host its Nigerian deployments of ObeyMe with Lineserve, a cloud infrastructure provider operating in Lagos, Nigeria, where customer data stays in Nigeria." }),
        h("p", { class: "small muted", text: "This is planned and not yet in place. This hosted ObeyMe currently runs in Johannesburg, South Africa (South Africa Central)." }),
        h("a", { href: "/trust#nigerian-infrastructure", class: "small" }, "Read more")) : null,
      h("h2", { class: "mt", text: "Where your AI requests can go" }), h("p", { class: "muted small", text: "Each AI provider may only receive data up to its level. Anything higher goes to one that may receive it, or is refused." }), map,
      o.sovereignty.outside.some((p) => p.maxLevel >= 2) ? h("p", { class: "small muted mt" }, `Level 2 data may go ${out()} with ${R().authorisation}: `, o.sovereignty.outside.filter((p) => p.maxLevel >= 2).map((p) => `${p.name} (${p.authorisationRef})`).join(", ")) : null,
      h("div", { class: "grid g2 mt" },
        h("div", { class: "card" }, h("h2", { text: "Send requests to your own server" }),
          h("p", { class: "sub", text: `Keep using this ObeyMe, and have it send your AI requests straight to a model on your own server or in ${R().dataCentre}. Nothing goes anywhere else.` }),
          CAN.manage ? h("button", { class: "btn", type: "button", onclick: () => { OWN_SERVER = true; location.hash = "#providers"; } }, "Add your own server") : h("p", { class: "small muted", text: "An owner or admin can add it." })),
        h("div", { class: "card" }, h("h2", { text: "Run ObeyMe on your own servers" }),
          h("p", { class: "sub", text: `Install your own ObeyMe on your servers or in ${R().country}, with its own AI model. Then your accounts, agents and receipts are stored there too.` }),
          h("a", { class: "btn ghost", href: "https://github.com/Drammeh12/ObeyMe/blob/main/docs/INSTALL-NIGERIA.md", target: "_blank", rel: "noopener" }, "How to install it")))),
      "Location", "Where your data is stored, and where each AI request may go.");
  }

  // ---------- agents ----------
  async function agentsView() {
    const d = await api("/api/agents");
    const list = d.agents.length ? h("div", { class: "rows" }, d.agents.map((a) => h("div", { class: "row click", onclick: () => openAgent(a.id) }, lvl(a.level),
      h("div", { class: "grow" }, h("div", { class: "t", text: a.name }), h("div", { class: "m", text: `${a.ownerName}${a.department ? ", " + a.department : ""} · key …${a.keyHint || "none"} · ${a.lastUsedAt ? "used " + when(a.lastUsedAt) : "not used yet"}` })), statusPill(a.status))))
      : h("div", { class: "empty" }, h("b", { text: "No agents yet." }), "Every AI agent or app gets its own name, responsible person, data level and key.");
    shell(list, "Agents", "Every AI agent has a name, a responsible person, a data level and its own key. Only what you allow is possible.", CAN.manage ? h("button", { class: "btn", type: "button", onclick: () => newAgent(d.people) }, "Register an agent") : null);
  }
  function newAgent(people) {
    const f = submitter(h("form", { class: "f" },
      field("Name", input("name", { required: true, placeholder: "Loan Assistant" })),
      h("div", { class: "two" }, field("Responsible person", select("ownerId", people.map((p) => [p.id, p.name]), ME.id)), field("Department", input("department", { placeholder: "Credit" }))),
      field("What it is for", input("purpose", { placeholder: "Summarises loan applications for officers" })),
      field("Data level", select("level", Object.entries(LEVELS), 1), `The highest level of data this agent works with. Level 3 and 4 never leave ${R().country}.`),
      field(`If a request contains ${R().identifiers}, or a name on your sensitive list`, select("sensitive", [["block", `Keep it in ${R().country}: use a local model or refuse`], ["mask", "Mask it: send placeholders, then put the real details back in the answer"], ["redact", "Hide those details, then allow lower-level providers"]], "block"), "Masking lets an AI abroad help without ever seeing who the customer is: [CUSTOMER_1] goes out, the real name comes back in the answer."),
      field("Vault", select("vault", VAULT, "none"), "The Vault swaps customer details for tokens, so outside services never see them. Turning tokens back into real details is for trusted systems only."),
      field("Requests per day", input("dailyLimit", { type: "number", min: 1, value: 1000 })),
      h("button", { class: "btn", type: "submit" }, "Register")), async (b) => {
      const r = await api("/api/agents", { method: "POST", body: { ...b, level: Number(b.level), dailyLimit: Number(b.dailyLimit) } });
      dr.box.replaceChildren(h("h2", { text: `${r.agent.name} is registered` }), h("p", { class: "muted mt", text: "Give this key to the app or agent. It is shown only once." }), copyBox("Agent key", r.key, "Use it as the API key."), h("div", { class: "mt" }, copyBox("API address", `${location.origin}/v1`, "Use it instead of the AI provider's address. The API page has ready code.")),
        h("div", { class: "btns mt" }, h("button", { class: "btn", type: "button", onclick: () => { dr.close(); openAgent(r.agent.id); } }, "Set what it may do"), h("button", { class: "btn ghost", type: "button", onclick: () => { dr.close(); render(); } }, "Done")));
    });
    const dr = drawer(h("h2", { text: "Register an agent" }), h("div", { class: "mt" }, f));
  }
  const VAULT = [["none", "No Vault access"], ["tokenize", "May turn customer details into tokens"], ["detokenize", "May also turn tokens back into real details"]];
  async function openAgent(id) {
    const d = await api(`/api/agents/${id}`), a = d.agent;
    const act = (path, ask) => async () => { if (ask && !confirm(ask)) return; try { await api(`/api/agents/${id}/${path}`, { method: "POST", body: {} }); toast("Done."); dr.close(); openAgent(id); render(); } catch (e) { toast(e.message, true); } };
    const canStop = CAN.manage || a.ownerId === ME.id;
    const buttons = a.status === "revoked" ? null : h("div", { class: "btns" },
      a.status === "active" && canStop ? h("button", { class: "btn ghost small", type: "button", onclick: act("pause") }, "Pause") : null,
      a.status === "paused" && CAN.manage ? h("button", { class: "btn small", type: "button", onclick: act("resume") }, "Resume") : null,
      CAN.manage ? h("button", { class: "btn ghost small", type: "button", onclick: async () => { if (!confirm("Give this agent a new key? The old key stops working at once.")) return; const r = await api(`/api/agents/${id}/rekey`, { method: "POST", body: {} }); dr.box.append(copyBox("New key", r.key, "Shown only once.")); } }, "New key") : null,
      canStop ? h("button", { class: "btn danger small", type: "button", onclick: act("revoke", `Revoke ${a.name}? Its key stops working at once, its delegations end and its waiting actions are cancelled. This cannot be undone.`) }, "Revoke") : null);
    const modes = [["allow", "Allowed alone"], ["approve", "One person approves"], ["approve2", "Two people approve"], ["deny", "Never"], ["remove", "Not given"]];
    const rows = d.tools.map((t) => {
      const g = d.grants.find((x) => x.toolId === t.id);
      const mode = select("mode", modes, g ? g.mode : "remove"), auto = input("autoLimit", { type: "number", min: 0, value: g?.autoLimit ?? "", placeholder: "no limit" }), one = input("oneLimit", { type: "number", min: 0, value: g?.oneLimit ?? "", placeholder: "no limit" });
      const save = h("button", { class: "btn small", type: "button", onclick: async () => { try { await api(`/api/agents/${id}/grants`, { method: "PUT", body: { toolId: t.id, mode: mode.value, autoLimit: auto.value, oneLimit: one.value } }); toast(`Saved ${t.name}.`); } catch (e) { toast(e.message, true); } } }, "Save");
      return h("tr", {}, h("td", {}, h("b", { text: t.name }), t.money ? h("div", { class: "small muted", text: "moves money" }) : null), h("td", {}, CAN.manage && a.status !== "revoked" ? mode : (modes.find((m) => m[0] === (g ? g.mode : "remove")) || [])[1]),
        h("td", {}, t.money ? (CAN.manage && a.status !== "revoked" ? h("div", { class: "f" }, field("Alone up to ₦", auto), field("One approver up to ₦", one)) : g ? `alone up to ${naira(g.autoLimit)}, one approver up to ${naira(g.oneLimit)}` : "") : ""), h("td", {}, CAN.manage && a.status !== "revoked" ? save : null));
    });
    const dr = drawer(h("div", { class: "btns" }, lvl(a.level), statusPill(a.status)), h("h2", { class: "mt", text: a.name }), h("p", { class: "muted", text: a.purpose || "" }),
      h("dl", { class: "kv mt" }, h("dt", { text: "Responsible person" }), h("dd", { text: a.ownerName }), h("dt", { text: "Department" }), h("dd", { text: a.department || "None" }), h("dt", { text: "Data level" }), h("dd", { text: LEVELS[a.level] }),
        h("dt", { text: "Sensitive details" }), h("dd", { text: a.sensitive === "mask" ? "Masked with placeholders, put back in the answer" : a.sensitive === "redact" ? "Hidden before going to lower-level providers" : `Kept in ${R().country}: local model or refused` }), h("dt", { text: "Key" }), h("dd", { text: a.keyHint ? `…${a.keyHint}` : "None" }),
        h("dt", { text: "Vault" }), h("dd", {}, CAN.manage && a.status !== "revoked" ? (() => {
          const v = select("vault", VAULT, a.vault || "none");
          v.addEventListener("change", async () => { try { await api(`/api/agents/${id}`, { method: "PATCH", body: { vault: v.value } }); toast("Vault access saved."); } catch (e) { toast(e.message, true); } });
          return v;
        })() : (VAULT.find((x) => x[0] === (a.vault || "none")) || [])[1]),
        h("dt", { text: "Requests per day" }), h("dd", { text: String(a.dailyLimit) }), h("dt", { text: "Last used" }), h("dd", { text: a.lastUsedAt ? when(a.lastUsedAt) : "Never" })),
      h("div", { class: "mt" }, buttons),
      h("div", { class: "card mt" }, h("h2", { text: "What it may do" }), h("p", { class: "sub", text: "Each tool: allowed alone, with approval, or never. For money, set how much it may move alone and with one approver; above that, two people must approve." }),
        d.tools.length ? h("div", { class: "scroll" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", { text: "Tool" }), h("th", { text: "Permission" }), h("th", { text: "Limits" }), h("th"))), h("tbody", {}, rows)))
          : h("p", { class: "muted" }, "No tools yet. ", h("a", { href: "#tools", onclick: () => dr.close(), text: "Add a tool" }), " first.")),
      d.delegations.length ? h("div", { class: "card mt" }, h("h2", { text: "Delegations" }), h("div", { class: "rows" }, d.delegations.map((x) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t", text: `${x.from} → ${x.to}` }), h("div", { class: "m", text: `${x.purpose} · ${x.tools.map((t) => t.tool + ": " + t.mode).join(", ")}` })), x.active ? h("span", { class: "pill green", text: "Active" }) : h("span", { class: "pill gray", text: x.revokedAt ? "Revoked" : "Expired" }))))) : null,
      d.usage.length ? h("div", { class: "card mt" }, h("h2", { text: "Use, last days" }), h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", { text: "Day" }), h("th", { text: "Requests" }), h("th", { text: "Tokens" }))), h("tbody", {}, d.usage.map((u) => h("tr", {}, h("td", { text: u.day }), h("td", { class: "num", text: String(u.requests) }), h("td", { class: "num", text: String(u.tokens) })))))) : null,
      h("p", { class: "mt" }, h("a", { href: "#receipts", onclick: () => { RECEIPT_AGENT = a.id; dr.close(); }, text: "See this agent's receipts" })));
  }

  // ---------- approvals ----------
  async function approvalsView() {
    const [p, all] = await Promise.all([api("/api/actions?status=pending"), api("/api/actions")]);
    PENDING = p.actions.length;
    const card = (x) => h("div", { class: "row click", onclick: () => openAction(x.id) }, statusPill(x.status), h("div", { class: "grow" }, h("div", { class: "t", text: `${x.agent} wants to use ${x.tool}${x.amount !== null ? ` for ${naira(x.amount)}` : ""}` }), h("div", { class: "m", text: `${x.status === "pending" ? `${x.approvals.length} of ${x.needed} approvals · responsible: ${x.owner} · ` : ""}${when(x.createdAt)}` })));
    shell(h("div", {}, p.actions.length ? h("div", { class: "rows" }, p.actions.map(card)) : h("div", { class: "empty" }, h("b", { text: "Nothing is waiting." }), "Actions that need a person appear here, with what the agent wants to do."),
      h("h2", { class: "mt", text: "Recent actions" }), h("div", { class: "rows mt" }, all.actions.filter((x) => x.status !== "pending").slice(0, 30).map(card))), "Approvals", "Agent actions waiting for a person. The person responsible for an agent cannot approve its actions, and bigger amounts need two people.");
  }
  async function openAction(id) {
    const { action: x } = await api(`/api/actions/${id}`);
    const decide = (ok) => async () => { const note = ok ? "" : prompt("Why are you rejecting it? (optional)") ?? ""; try { const r = await api(`/api/actions/${id}/${ok ? "approve" : "reject"}`, { method: "POST", body: { note } }); toast(r.action.status === "pending" ? "Approved. One more person must approve." : `Action ${STATUS[r.action.status]?.[1].toLowerCase() || r.action.status}.`); dr.close(); render(); } catch (e) { toast(e.message, true); } };
    const dr = drawer(statusPill(x.status), h("h2", { class: "mt", text: `${x.agent} → ${x.tool}` }),
      h("dl", { class: "kv mt" }, h("dt", { text: "Amount" }), h("dd", { text: x.amount !== null ? naira(x.amount) : "None" }), h("dt", { text: "Responsible person" }), h("dd", { text: x.owner }), h("dt", { text: "Approvals" }), h("dd", { text: x.approvals.length ? x.approvals.map((a) => a.name).join(", ") : "None yet" }),
        h("dt", { text: "Needs" }), h("dd", { text: x.needed ? `${x.needed} ${x.needed === 1 ? "person" : "different people"}` : "Nobody" }), h("dt", { text: "Asked" }), h("dd", { text: new Date(x.createdAt).toLocaleString() }), x.delegation ? [h("dt", { text: "Delegation" }), h("dd", { class: "mono", text: x.delegation })] : null, x.reason ? [h("dt", { text: "Note" }), h("dd", { text: x.reason })] : null),
      x.input !== undefined ? h("div", { class: "mt" }, h("h3", { text: "What the agent sent" }), h("pre", { class: "json", text: JSON.stringify(x.input, null, 2) })) : null,
      x.result !== undefined ? h("div", { class: "mt" }, h("h3", { text: "What the tool answered" }), h("pre", { class: "json", text: JSON.stringify(x.result, null, 2) })) : null,
      x.status === "pending" && CAN.approve ? h("div", { class: "btns mt" }, h("button", { class: "btn", type: "button", onclick: decide(true) }, "Approve"), h("button", { class: "btn danger", type: "button", onclick: decide(false) }, "Reject")) : null);
  }

  // ---------- providers ----------
  let OWN_SERVER = false; // set by "Add your own server" on the Location page
  async function providersView() {
    const d = await api("/api/providers");
    const locText = { on_premises: "On your premises", nigeria: R().inText, outside: R().outText };
    const list = d.providers.length ? h("div", { class: "rows" }, d.providers.map((p) => h("div", { class: "row" }, lvl(p.maxLevel), h("div", { class: "grow" }, h("div", { class: "t", text: p.name }), h("div", { class: "m", text: `${locText[p.location]} · ${p.baseUrl}${p.authorisationRef ? ` · authorisation ${p.authorisationRef}` : ""}${p.lastError ? ` · ${p.lastError}` : ""}` })),
      p.enabled ? (p.lastError ? h("span", { class: "pill red", text: "Not answering" }) : p.lastOkAt ? h("span", { class: "pill green", text: "Working" }) : h("span", { class: "pill gray", text: "Not checked" })) : h("span", { class: "pill gray", text: "Off" }),
      CAN.manage ? h("button", { class: "btn ghost small", type: "button", onclick: async (e) => { e.target.disabled = true; const r = await api(`/api/providers/${p.id}/test`, { method: "POST", body: {} }).catch((x) => ({ ok: false, error: x.message })); toast(r.ok ? `${p.name} answered: ${r.models.slice(0, 5).join(", ") || "no models listed"}` : r.error || `It answered ${r.status}.`, !r.ok); render(); } }, "Test") : null,
      CAN.manage ? h("button", { class: "btn ghost small", type: "button", onclick: async () => { await api(`/api/providers/${p.id}`, { method: "PATCH", body: { enabled: !p.enabled } }); render(); } }, p.enabled ? "Switch off" : "Switch on") : null)))
      : h("div", { class: "empty" }, h("b", { text: "No AI providers yet." }), `Add a model running on your own servers (for example with Ollama or vLLM), one in ${R().dataCentre}, or a provider abroad.`);
    const byId = Object.fromEntries(d.providers.map((p) => [p.id, p]));
    const aliases = [...new Set(d.models.map((m) => m.alias))];
    const models = aliases.length ? h("div", { class: "rows" }, aliases.map((al) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t", text: al }), h("div", { class: "m", text: d.models.filter((m) => m.alias === al).map((m) => `${m.priority}. ${byId[m.providerId]?.name} (${m.upstream}, up to L${byId[m.providerId]?.maxLevel})`).join("  then  ") })),
      CAN.manage ? h("button", { class: "btn ghost small", type: "button", onclick: async () => { if (!confirm(`Remove ${al} from every provider?`)) return; for (const m of d.models.filter((x) => x.alias === al)) await api(`/api/models/${m.id}`, { method: "DELETE" }); render(); } }, "Remove") : null))) : h("div", { class: "empty" }, "No models yet. Add a provider, then the models agents may ask for.");
    shell(h("div", {}, list, h("div", { class: "top mt" }, h("div", {}, h("h2", { text: "Models agents can use" }), h("p", { text: "Agents ask for a model by its name here. ObeyMe tries the providers in order and skips any that may not receive the request's data level." })), CAN.manage && d.providers.length ? h("button", { class: "btn ghost", type: "button", onclick: () => newModel(d.providers) }, "Add a model") : null), models),
      "AI providers", "Where your AI models run, and the highest data level each may receive.", CAN.manage ? h("button", { class: "btn", type: "button", onclick: () => newProvider() }, "Add a provider") : null);
    if (OWN_SERVER && CAN.manage) { OWN_SERVER = false; newProvider(true); }
  }
  function newProvider(own = false) {
    const loc = select("location", [["on_premises", "On our own premises"], ["nigeria", `In ${R().dataCentre}`], ["outside", R().outText]], "on_premises");
    const level = select("maxLevel", Object.entries(LEVELS), 4);
    const ref = field("Authorisation reference", input("authorisationRef", { placeholder: `${R().authorisation[0].toUpperCase()}${R().authorisation.slice(1)}: needed for Level 2 ${out()}` }));
    const sync = () => { ref.hidden = loc.value !== "outside"; if (loc.value === "outside" && Number(level.value) > 2) level.value = "1"; };
    loc.addEventListener("change", sync); sync();
    const f = submitter(h("form", { class: "f" }, field("Name", input("name", { required: true, placeholder: "Our GPU server" })), field("Where it processes data", loc), field("Address of its OpenAI-compatible API", input("baseUrl", { required: true, placeholder: "https://ai.internal.example.ng/v1" }), "Ollama, vLLM, LM Studio, OpenAI, Azure OpenAI and most others offer one. End it with /v1."),
      field("API key", input("apiKey", { type: "password", autocomplete: "off" }), "Sealed on this server and never shown again. Leave empty if it needs none."),
      field("Highest data level it may receive", level, `${R().outText}: Level 1, or Level 2 with ${R().authorisation}.`), ref,
      h("button", { class: "btn", type: "submit" }, "Add provider")), async (b) => { await api("/api/providers", { method: "POST", body: { ...b, maxLevel: Number(b.maxLevel) } }); dr.close(); toast("Provider added."); render(); });
    const guide = own ? h("div", { class: "card mt" },
      h("p", { class: "sub", text: `Your own server is a computer in your building or in ${R().dataCentre} that runs an open AI model, such as Llama, Qwen or gpt-oss. Customer data sent to it never leaves your control, so it may receive every level.` }),
      h("ol", { class: "small" },
        h("li", {}, "On that computer, install Ollama (ollama.com) or vLLM, and start a model, for example: ollama run llama3.1"),
        h("li", {}, "Make it reachable from this ObeyMe, over your private network or a secure address."),
        h("li", {}, "Below, enter its address, for example http://10.0.0.5:11434/v1 for Ollama, and keep Level 4."),
        h("li", {}, "Then, under Models, add your model name on this provider, so sensitive requests go here."))) : null;
    const dr = drawer(h("h2", { text: own ? "Add your own server" : "Add an AI provider" }), guide, h("div", { class: "mt" }, f));
  }
  function newModel(ps) {
    const f = submitter(h("form", { class: "f" }, field("Name agents use", input("alias", { required: true, placeholder: "assistant" }), "Agents send this as the model name."), field("Provider", select("providerId", ps.map((p) => [p.id, `${p.name} (up to L${p.maxLevel})`]))),
      field("The model's name at that provider", input("upstream", { placeholder: "llama3.1:8b or gpt-4o-mini" })), field("Order", select("priority", [[1, "1: try first"], [2, "2: if the first may not, or fails"], [3, "3"], [4, "4"]], 1)),
      h("button", { class: "btn", type: "submit" }, "Add model")), async (b) => { await api("/api/models", { method: "POST", body: { ...b, priority: Number(b.priority) } }); dr.close(); toast("Model added."); render(); });
    const dr = drawer(h("h2", { text: "Add a model" }), h("p", { class: "muted", text: "Add the same name on several providers to give ObeyMe a choice: a provider abroad first for open data, then your own server for anything sensitive." }), h("div", { class: "mt" }, f));
  }

  // ---------- tools ----------
  async function toolsView() {
    const d = await api("/api/tools");
    shell(d.tools.length ? h("div", { class: "rows" }, d.tools.map((t) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t", text: t.name }), h("div", { class: "m", text: `${t.description || ""}${t.description ? " · " : ""}${t.url}` })), t.money ? h("span", { class: "pill amber", text: "Moves money" }) : null,
      CAN.manage ? h("button", { class: "btn danger small", type: "button", onclick: async () => { if (!confirm(`Remove ${t.name}? No agent can use it any more.`)) return; await api(`/api/tools/${t.id}`, { method: "DELETE" }); render(); } }, "Remove") : null)))
      : h("div", { class: "empty" }, h("b", { text: "No tools yet." }), "A tool is something an agent can ask to do: send an email, update a record, start a transfer. ObeyMe calls it for the agent, only when allowed."),
    "Tools", "Actions agents may ask for. ObeyMe calls the tool itself, signed with the tool's secret, so agents never hold the real credentials.", CAN.manage ? h("div", { class: "btns" },
      d.tools.some((t) => t.name === "practice.transfer") ? null : h("button", { class: "btn ghost", type: "button", onclick: async () => {
        try { await api("/api/tools/practice", { method: "POST", body: {} }); toast("Practice payment tool added. Now give it to an agent."); render(); } catch (e) { toast(e.message, true); } } }, "Add the practice payment tool"),
      h("button", { class: "btn", type: "button", onclick: newTool }, "Add a tool")) : null);
  }
  function newTool() {
    const f = submitter(h("form", { class: "f" }, field("Name", input("name", { required: true, placeholder: "payments.transfer" }), "Lower case, like send_email or payments.transfer. Agents use this name."), field("What it does", input("description", { placeholder: "Starts a bank transfer" })),
      field("Address ObeyMe calls", input("url", { required: true, placeholder: "https://internal.example.ng/obeyme/transfer" }), "ObeyMe sends a signed POST with what the agent asked for."),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "money", value: "1" }), `It moves money (each request must give an amount in ${R().currency.name}, and approval limits apply)`),
      h("button", { class: "btn", type: "submit" }, "Add tool")), async (b) => {
      const r = await api("/api/tools", { method: "POST", body: { ...b, money: !!b.money } });
      dr.box.replaceChildren(h("h2", { text: `${r.tool.name} added` }), copyBox("Tool secret", r.secret, "Shown once."), h("p", { class: "small muted mt", text: "Give it to the tool. It checks X-ObeyMe-Signature (HMAC-SHA256 of the timestamp, a dot, and the body) to refuse anything that did not come through ObeyMe." }), h("button", { class: "btn mt", type: "button", onclick: () => { dr.close(); render(); } }, "Done"));
    });
    const dr = drawer(h("h2", { text: "Add a tool" }), h("div", { class: "mt" }, f));
  }

  // ---------- the Vault ----------
  async function vaultView() {
    const d = await api("/api/vault");
    const base = `${location.origin}/v1`;
    const intro = h("div", { class: "card" }, h("h2", { text: `Keep customer details in ${R().country}, still use any software` }),
      h("p", { class: "sub", text: "Your CRM, support desk, analytics or email tool may run abroad. Send them data through the Vault: every BVN, NIN, card, account number, phone, email and sensitive name is swapped for a token that looks the same, and the real value stays sealed here. Only this ObeyMe can turn a token back, and every time it does, a signed receipt is written." }),
      h("div", { class: "grid g4 mt" },
        h("div", { class: "stat" }, h("b", { text: String(d.tokens) }), h("span", { text: "details kept here as tokens" })),
        ...d.byKind.slice(0, 5).map((k) => h("div", { class: "stat" }, h("b", { text: String(k.count) }), h("span", { text: k.label })))),
      d.canKeepLevel3 ? null : h("p", { class: "small mt amber-text", text: `This ObeyMe runs ${out()} (${d.installation.place || d.installation.text}), so the Vault may keep only Level ${d.installation.maxLevel} details here. For ID, card and account numbers, run ObeyMe in ${R().country} or on your own premises.` }));

    // Try it
    const box = h("textarea", { class: "i plain", rows: 3 }, "Customer Ade Stores, BVN 22123456789, phone 0803 123 4567, email ade@stores.ng");
    const out = h("div", { class: "mt", "aria-live": "polite" });
    const tryCard = CAN.manage ? h("div", { class: "card mt" }, h("h2", { text: "Try it" }), h("p", { class: "sub", text: "Type text with customer details. Names come from the sensitive list in Settings." }), box,
      h("div", { class: "btns mt" }, h("button", { class: "btn", type: "button", onclick: async () => {
        try {
          const r = await api("/api/vault/try", { method: "POST", body: { text: box.value } });
          out.replaceChildren(h("h3", { text: "What an outside service would receive" }), h("pre", { class: "json wrap", text: r.text }),
            h("p", { class: "small muted", text: r.found.length ? `Swapped: ${r.found.map((f) => `${f.count} ${f.label || f.type}`).join(", ")}. ${r.fresh} new token${r.fresh === 1 ? "" : "s"}; the same detail always gets the same token.` : "No customer details found." }));
        } catch (e) { toast(e.message, true); }
      } }, "Swap for tokens")), out) : null;

    // Destinations
    const dests = h("div", { class: "card mt" }, h("h2", { text: "Outside services" }),
      h("p", { class: "sub", text: "Services agents send data to through the Vault. ObeyMe adds their login headers itself, so agents never hold them." }),
      d.destinations.length ? h("div", { class: "rows" }, d.destinations.map((x) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t", text: x.name }), h("div", { class: "m", text: `${x.url} · ${{ on_premises: "your premises", nigeria: R().country, outside: out() }[x.location]}${x.restore ? " · real details put back in answers for trusted agents" : ""}` })),
        CAN.manage ? h("button", { class: "btn danger small", type: "button", onclick: async () => { if (!confirm(`Remove ${x.name}?`)) return; await api(`/api/vault/destinations/${x.id}`, { method: "DELETE" }); render(); } }, "Remove") : null)))
        : h("p", { class: "muted", text: "None yet." }),
      CAN.manage ? h("div", { class: "btns mt" }, h("button", { class: "btn ghost", type: "button", onclick: newDestination }, "Add an outside service")) : null);

    const agents = h("div", { class: "card mt" }, h("h2", { text: "Agents with Vault access" }),
      d.agents.filter((a) => a.vault !== "none").length ? h("div", { class: "rows" }, d.agents.filter((a) => a.vault !== "none").map((a) => h("div", { class: "row click", onclick: () => openAgent(a.id) }, h("div", { class: "grow" }, h("div", { class: "t", text: a.name }), h("div", { class: "m", text: (VAULT.find((x) => x[0] === a.vault) || [])[1] })))))
        : h("p", { class: "muted", text: "None yet. Open an agent on the Agents page and choose its Vault access." }));

    const code = h("div", { class: "card mt" }, h("h2", { text: "For developers" }),
      codeBlock(`# Swap customer details for tokens
curl ${base}/vault/tokenize \
  -H "Authorization: Bearer $OBEYME_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"data": {"full_name": "Chiamaka Eze", "bvn": "22987654321"}, "fields": {"full_name": "name"}}'

# Send to an outside service, tokenized on the way
curl ${base}/vault/forward/crm \
  -H "Authorization: Bearer $OBEYME_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"data": {"full_name": "Chiamaka Eze", "phone": "08031234567"}, "fields": {"full_name": "name"}}'

# Turn tokens back (trusted agents only)
curl ${base}/vault/detokenize \
  -H "Authorization: Bearer $OBEYME_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"text": "Call 09901234567 about BVN 99123456789"}'`),
      h("p", { class: "small muted mt", text: "Tokens keep their shape: BVN and NIN become 11 digits starting 99, account numbers 10 digits starting 99, phones 0990…, cards keep their last four digits but never pass the card check, emails end in @token.invalid, names become NAME-K7Q2M9XA. Use \"fields\" for values the Vault can't recognise alone, like names." }));

    shell(h("div", {}, intro, tryCard, dests, agents, code), "Vault", `Customer details stay sealed in ${R().country}. Outside services get tokens that look real but are worthless anywhere else.`);
  }
  function newDestination() {
    const f = submitter(h("form", { class: "f" },
      field("Name", input("name", { required: true, placeholder: "crm" }), "Agents send to /v1/vault/forward/<name>."),
      field("Address", input("url", { required: true, placeholder: "https://api.yourcrm.com/v1/contacts" })),
      field("Where it runs", select("location", [["outside", R().outText], ["nigeria", R().inText], ["on_premises", "On your own premises"]], "outside")),
      field("Login header (optional)", input("header", { placeholder: "Authorization: Bearer sk_live_..." }), "Kept sealed. ObeyMe adds it to each request, so agents never see it."),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "restore", value: "1" }), "Put real details back in its answers, for agents allowed to turn tokens back"),
      h("button", { class: "btn", type: "submit" }, "Add")), async (b) => {
      const headers = {};
      const m = /^\s*([A-Za-z0-9-]+)\s*:\s*(.+)$/.exec(b.header || "");
      if (b.header && !m) throw new Error("Write the header as Name: value, like Authorization: Bearer sk_live_...");
      if (m) headers[m[1]] = m[2].trim();
      await api("/api/vault/destinations", { method: "POST", body: { name: b.name, url: b.url, location: b.location, headers, restore: !!b.restore } });
      toast("Added."); dr.close(); render();
    });
    const dr = drawer(h("h2", { text: "Add an outside service" }), h("div", { class: "mt" }, f));
  }

  // ---------- receipts ----------
  let RECEIPT_AGENT = "";
  async function receiptsView() {
    const filt = select("decision", [["", "All decisions"], ["ALLOW", "Allowed"], ["RESTRICT", "Sent with details hidden"], ["REQUIRE_APPROVAL", "Waiting for a person"], ["DENY", "Refused"], ["RECORD", "Recorded changes"]], "");
    const box = h("div", { class: "rows" });
    const load = async () => {
      const d = await api(`/api/receipts?limit=100${filt.value ? `&decision=${filt.value}` : ""}${RECEIPT_AGENT ? `&agent=${RECEIPT_AGENT}` : ""}`);
      box.replaceChildren(...(d.receipts.length ? d.receipts.map((r) => h("div", { class: "row click", onclick: () => openReceipt(r.id) }, decisionPill(r.body.decision), r.body.level?.effective ? lvl(r.body.level.effective) : null, h("div", { class: "grow" }, h("div", { class: "t", text: r.body.reason }), h("div", { class: "m", text: `#${r.seq} · ${r.body.kind}${r.body.agent ? ` · ${r.body.agent.name}` : ""}${r.body.route ? ` · ${r.body.route.provider}, ${r.body.route.location}` : ""} · ${when(r.body.at)}` }))))
        : [h("div", { class: "empty", text: "No receipts match." })]));
    };
    filt.addEventListener("change", load);
    const tools = CAN.audit ? h("div", { class: "btns" }, h("button", { class: "btn ghost", type: "button", onclick: async () => { const v = await api("/api/receipts/verify"); toast(v.ok ? `All ${v.count} receipts are intact and signed.` : v.problem, !v.ok); } }, "Check every receipt"), h("a", { class: "btn ghost", href: "/api/receipts/export" }, "Export for auditors")) : null;
    shell(h("div", {}, h("div", { class: "btns" }, filt, RECEIPT_AGENT ? h("button", { class: "btn ghost small", type: "button", onclick: () => { RECEIPT_AGENT = ""; render(); } }, "Show all agents") : null), h("div", { class: "mt" }, box),
      h("p", { class: "small muted mt", text: "Each receipt includes the one before it and is signed with this installation's key (published at /.well-known/obeyme-receipt-key). An auditor can check an export on their own computer with scripts/verify-receipts.mjs. A receipt proves the record was not changed; it records what ObeyMe saw and decided." })),
    "Sovereignty Receipts", "A signed record of every decision: who acted, on whose authority, at which data level, where the data went, and why.", tools);
    load();
  }
  async function openReceipt(id) {
    const d = await api(`/api/receipts/${id}`), b = d.receipt.body;
    drawer(decisionPill(b.decision), h("h2", { class: "mt", text: b.reason }),
      h("dl", { class: "kv mt" }, h("dt", { text: "Receipt" }), h("dd", { class: "mono", text: `${b.id} (#${b.seq})` }), h("dt", { text: "When" }), h("dd", { text: new Date(b.at).toLocaleString() }), h("dt", { text: "What" }), h("dd", { text: b.kind }), h("dt", { text: "Rule" }), h("dd", { text: b.policy || "" }),
        b.agent ? [h("dt", { text: "Agent" }), h("dd", { text: `${b.agent.name}${b.agent.owner ? `, responsible: ${b.agent.owner}` : ""}` })] : null,
        b.authority ? [h("dt", { text: "Authority" }), h("dd", { text: b.authority.join(" → ") })] : null,
        b.actor ? [h("dt", { text: "Person" }), h("dd", { text: b.actor.email })] : null,
        b.level ? [h("dt", { text: "Data level" }), h("dd", { text: `agent L${b.level.declared ?? "?"}, content L${b.level.detected ?? "?"}, used L${b.level.effective ?? "?"}` })] : null,
        b.route ? [h("dt", { text: "Processed by" }), h("dd", { text: `${b.route.provider} (${b.route.location}), model ${b.route.model}` })] : null,
        b.sensitive?.length ? [h("dt", { text: "Personal details found" }), h("dd", { text: b.sensitive.map((s) => `${s.count} ${s.type}`).join(", ") + (b.redacted ? " (hidden before sending)" : "") })] : null,
        b.action?.tool ? [h("dt", { text: "Action" }), h("dd", { text: `${b.action.tool}${b.action.amount != null ? ` for ${naira(b.action.amount)}` : ""}` })] : null,
        b.promptHash ? [h("dt", { text: "Prompt fingerprint" }), h("dd", { class: "mono", text: b.promptHash })] : null,
        h("dt", { text: "Signature" }), h("dd", { class: "mono", text: `${d.receipt.signature.slice(0, 32)}… (key ${b.key})` })),
      d.stored ? h("div", { class: "mt" }, h("h3", { text: "Stored copy, personal details hidden" }), h("pre", { class: "json", text: `${d.stored.prompt}\n\n---\n\n${d.stored.answer}` })) : null,
      h("details", { class: "mt" }, h("summary", { text: "The full receipt" }), h("pre", { class: "json", text: JSON.stringify(d.receipt, null, 2) })));
  }

  // ---------- the Readiness Check ----------
  async function readinessView() {
    if (!CAN.manage && !CAN.audit) return shell(h("div", { class: "empty", text: "The Readiness Check is for owners, admins and auditors." }), "Readiness Check");
    const r = await api("/api/readiness");
    const SEV = { high: ["red", "Fix first"], medium: ["amber", "Fix soon"], low: ["blue", "Worth doing"], good: ["green", "In place"] };
    const card = (f) => { const [c, t] = SEV[f.severity]; return h("div", { class: `card finding ${f.severity}` }, h("div", { class: "btns" }, h("span", { class: `pill ${c}`, text: t }), f.rule ? h("span", { class: "small muted", text: f.rule }) : null), h("h3", { class: "mt", text: f.title }),
      h("dl", { class: "kv mt" }, h("dt", { text: "What we saw" }), h("dd", { text: f.seen }), h("dt", { text: "Why it matters" }), h("dd", { text: f.why }), h("dt", { text: "What to do" }), h("dd", { text: f.fix }))); };
    const ta = h("textarea", { class: "i", rows: 6, placeholder: "Paste lines from your proxy or DNS log here, or choose a file. Squid, nginx, dnsmasq, Windows DNS and most firewall exports work." });
    const file = h("input", { type: "file", accept: ".log,.txt,.csv,text/*", onchange: async () => { const f = file.files[0]; if (!f) return; if (f.size > 20 * 1024 * 1024) return toast("Choose a file under 20 MB, or split it.", true); ta.value = await f.text(); } });
    const run = h("button", { class: "btn", type: "button", onclick: async () => { run.disabled = true; try { await api("/api/readiness/scan", { method: "POST", body: { log: ta.value } }); toast("Checked. The log was not kept."); render(); } catch (e) { toast(e.message, true); } finally { run.disabled = false; } } }, "Check this log");
    const sc = r.scan;
    shell(h("div", { class: "report" },
      h("div", { class: "grid g4" }, ["high", "medium", "low", "good"].map((k) => h("div", { class: `card stat ${k === "high" ? "bad" : k === "medium" ? "warn" : k === "good" ? "good" : ""}` }, h("b", { class: "num", text: String(r.counts[k]) }), h("span", { text: SEV[k][1] })))),
      h("p", { class: "small muted mt", text: `${r.note} Prepared ${new Date(r.at).toLocaleString()} by ObeyMe ${r.version}.` }),
      h("div", { class: "mt" }, r.findings.map(card)),
      CAN.manage ? h("div", { class: "card mt noprint" }, h("h2", { text: "AI used around ObeyMe" }), h("p", { class: "sub", text: "Find staff and systems using outside AI services directly, with no data-level check and no record. Only the counts are kept; the log itself never is." }), ta, h("div", { class: "btns mt" }, file, run)) : null,
      sc ? h("div", { class: "card mt" }, h("h2", { text: "Last network check" }), h("p", { class: "sub", text: `${sc.lines.toLocaleString()} lines checked on ${new Date(sc.at).toLocaleString()} by ${sc.by}; ${sc.matched.toLocaleString()} went to AI services.` }),
        sc.services.length ? h("div", { class: "scroll" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", { text: "Service" }), h("th", { text: "Requests" }), h("th", { text: "Addresses" }), h("th", { text: "Busiest addresses" }))),
          h("tbody", {}, sc.services.map((x) => h("tr", {}, h("td", { text: x.service }), h("td", { class: "num", text: String(x.requests) }), h("td", { class: "num", text: String(x.sources) }), h("td", { class: "small", text: x.top.slice(0, 3).map((t) => `${t.source} (${t.requests})`).join(", ") })))))) : h("p", { class: "muted", text: "No outside AI services were found in that log." })) : null),
      "Readiness Check", R().id === "ng" ? "A review of how ready your organisation's AI is for NITDA's data levels, the CBN's payment-data rule and the Nigeria Data Protection Act, with what to fix first." : "A review of how ready your organisation's AI is for the four data levels and your own data rules, with what to fix first.", h("button", { class: "btn ghost noprint", type: "button", onclick: () => window.print() }, "Print or save as PDF"));
  }

  // ---------- the Data Residency Report ----------
  // Evidence for one period of where AI data went, worked out from the signed receipts, for the CBN's
  // payment-data rule and NITDA's cloud rules (both from 1 January 2027). Signing it writes a receipt.
  let RES_FROM = null, RES_TO = null, RES_SIGNED = null;
  async function residencyView() {
    if (!CAN.manage && !CAN.audit) return shell(h("div", { class: "empty", text: "The Data Residency Report is for owners, admins and auditors." }), "Data Residency Report");
    const q = new URLSearchParams(); if (RES_FROM) q.set("from", RES_FROM); if (RES_TO) q.set("to", RES_TO);
    const r = RES_SIGNED || await api(`/api/residency?${q}`);
    RES_SIGNED = null;
    const n = (x) => Number(x || 0).toLocaleString();
    const fromIn = h("input", { class: "i", type: "date", value: r.period.from, "aria-label": "From" });
    const toIn = h("input", { class: "i", type: "date", value: r.period.to, "aria-label": "To" });
    const show = h("button", { class: "btn ghost", type: "button", onclick: () => { RES_FROM = fromIn.value; RES_TO = toIn.value; render(); } }, "Show this period");
    const signBtn = h("button", { class: "btn", type: "button", onclick: async () => { signBtn.disabled = true; try { RES_SIGNED = await api("/api/residency", { method: "POST", body: { from: fromIn.value, to: toIn.value } }); toast("Signed. Its summary is now in a receipt."); render(); } catch (e) { toast(e.message, true); signBtn.disabled = false; } } }, "Sign this report");
    const places = ["On your own premises", "In the country", "Outside the country", "Not sent"];
    const placeName = { "On your own premises": "Your premises", "In the country": R().inText, "Outside the country": "Abroad", "Not sent": "Not sent" };
    const cell = (lvl, pl) => { const v = r.ai.byLevel[lvl][pl]; const bad = pl === "Outside the country" && lvl >= 3 && v > 0; return h("td", { class: `num${bad ? " bad" : ""}`, text: n(v) }); };
    const levelName = { 1: "Level 1", 2: "Level 2", 3: "Level 3", 4: "Level 4" };
    const row = (k, v) => [h("dt", { text: k }), h("dd", { text: v })];
    shell(h("div", { class: "report" },
      h("div", { class: "card noprint" }, h("div", { class: "dates" }, field("From", fromIn), field("To", toIn)), h("div", { class: "btns" }, show, CAN.manage || CAN.audit ? signBtn : null)),
      h("div", { class: `card finding mt ${r.ok ? "good" : "high"}` }, h("div", { class: "btns" }, h("span", { class: `pill ${r.ok ? "green" : "red"}`, text: r.ok ? `No sensitive data left ${R().country}` : "Needs attention" }), h("span", { class: "small muted", text: `${r.period.from} to ${r.period.to}` })),
        h("p", { class: "mt", text: r.statement }),
        r.signed ? h("p", { class: "small", text: `Signed by ${r.signed.by}. Receipt ${r.signed.receipt} (number ${r.signed.seq}) holds this report's summary and its fingerprint ${r.hash.slice(0, 16)}.` }) : null),
      h("div", { class: "grid g4 mt" }, [["AI requests", r.ai.total, ""], ["Sent", r.ai.sent, "good"], ["Refused under the rules", r.ai.refusedForRules, "warn"], ["Level 3 or 4 sent abroad", r.breaches.length, r.breaches.length ? "bad" : "good"]].map(([t, v, c]) => h("div", { class: `card stat ${c}` }, h("b", { class: "num", text: n(v) }), h("span", { text: t })))),
      h("div", { class: "card mt" }, h("h2", { text: "Where each AI request was processed" }), h("p", { class: "sub", text: "By the data level ObeyMe applied to it: Level 1 public, Level 2 internal, Level 3 personal or financial, Level 4 sovereign. A Level 3 or 4 request processed abroad would show in red." }),
        h("div", { class: "scroll" }, h("table", { class: "t wide" }, h("thead", {}, h("tr", {}, h("th", { text: "Data level" }), places.map((pl) => h("th", { class: "num", text: placeName[pl] || pl })))),
          h("tbody", {}, [1, 2, 3, 4].map((l) => h("tr", {}, h("td", { text: levelName[l] }), places.map((pl) => cell(l, pl)))))))),
      r.breaches.length ? h("div", { class: "card mt finding high" }, h("h2", { text: `Level 3 or 4 requests processed ${out()}` }), h("div", { class: "scroll" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["When", "Agent", "Level", "Provider", "Receipt"].map((x) => h("th", { text: x })))),
        h("tbody", {}, r.breaches.map((b) => h("tr", {}, h("td", { text: new Date(b.at).toLocaleString() }), h("td", { text: b.agent || "" }), h("td", { class: "num", text: String(b.level) }), h("td", { text: b.provider }), h("td", {}, h("button", { class: "btn ghost small", type: "button", onclick: () => openReceipt(b.receipt) }, "Open")))))))) : null,
      h("div", { class: "grid g2 mt" },
        h("div", { class: "card" }, h("h2", { text: "Level 2 sent abroad" }), r.level2Abroad.length ? h("dl", { class: "kv" }, r.level2Abroad.flatMap((x) => row(x.provider, `${n(x.requests)} request${x.requests === 1 ? "" : "s"}, authorisation ${x.authorisationRef || "not on file"}`))) : h("p", { class: "muted", text: "None in this period." })),
        h("div", { class: "card" }, h("h2", { text: "Customer details protected" }), h("p", { class: "sub", text: `${n(r.ai.masked)} request${r.ai.masked === 1 ? " was" : "s were"} sent with details masked or hidden first.` }), r.masked.length ? h("dl", { class: "kv" }, r.masked.flatMap((x) => row(x.label, n(x.count)))) : null)),
      h("div", { class: "grid g2 mt" },
        h("div", { class: "card" }, h("h2", { text: "The Vault" }), h("dl", { class: "kv" }, row(`Identifiers kept in ${R().country} as tokens`, n(r.vault.identifiersTokenized)), row("Requests to tokenize", n(r.vault.tokenized)), row("Sent to outside services", n(r.vault.forwarded)), row("Tokens turned back", n(r.vault.detokenized)), row("Refused", n(r.vault.refused)),
          ...Object.entries(r.vault.forwardedTo).flatMap(([k, v]) => row(`To ${k}`, n(v))))),
        h("div", { class: "card" }, h("h2", { text: "Agent actions and the kill switch" }), h("dl", { class: "kv" }, row("Actions asked for", n(r.actions.requested)), row("Approved", n(r.actions.approved)), row("Rejected", n(r.actions.rejected)), row("Blocked", n(r.actions.blocked)), row("Expired", n(r.actions.expired)),
          ...r.kill.flatMap((k) => row(new Date(k.at).toLocaleString(), k.on ? `Kill switch on: ${k.reason}` : "Kill switch off"))))),
      h("div", { class: "card mt" }, h("h2", { text: "The record behind this report" }), h("dl", { class: "kv" },
        row("Receipts in this period", r.receipts.count ? `${n(r.receipts.count)} (numbers ${r.receipts.firstSeq} to ${r.receipts.lastSeq})` : "None"),
        row("Receipt chain", r.receipts.chainOk ? "Intact: no receipt changed or removed" : `Not intact: ${r.receipts.chainProblem}`),
        row("Signing key", r.receipts.keyId), row("Where ObeyMe runs", `${r.installation.text}${r.installation.place ? `: ${r.installation.place}` : ""}`), row("Report fingerprint", r.hash)),
        h("p", { class: "small muted mt", text: "An auditor can recompute every figure from an export of these receipts with the offline verifier (Receipts page, Export)." })),
      h("div", { class: "card mt" }, h("h2", { text: "Rules this report speaks to" }), h("ul", {}, r.rules.map((x) => h("li", { text: x }))), h("p", { class: "small muted", text: `${r.note} Prepared ${new Date(r.at).toLocaleString()} by ObeyMe ${r.version}.` }))),
      "Data Residency Report", R().id === "ng" ? "Evidence, for any period, of where your AI data was processed: for the CBN's payment-data rule and NITDA's cloud rules, both in force from 1 January 2027." : "Evidence, for any period, of where your AI data was processed, by data level, from the signed receipts.", h("button", { class: "btn ghost noprint", type: "button", onclick: () => window.print() }, "Print or save as PDF"));
  }

  // ---------- the unified API ----------
  function codeBlock(text) {
    const pre = h("pre", { class: "json code", text });
    const b = h("button", { class: "btn small ghost copy", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(pre.textContent); b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1500); } catch { b.textContent = "Select and copy"; } } }, "Copy");
    return h("div", { class: "codewrap" }, b, pre);
  }
  function tabs(list) {
    const body = h("div", {});
    const bar = h("div", { class: "tabs", role: "tablist" });
    list.forEach(([name, make], i) => {
      const t = h("button", { type: "button", role: "tab", "aria-selected": i === 0 ? "true" : "false", onclick: () => { bar.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", "false")); t.setAttribute("aria-selected", "true"); body.replaceChildren(make()); } }, name);
      bar.append(t);
    });
    body.append(list[0][1]());
    return h("div", {}, bar, body);
  }
  // Ask for an action as an agent would: done, held for approval, or refused.
  function actionTester(tools) {
    const out = h("div", { class: "mt", "aria-live": "polite" });
    if (!tools.length) return h("div", { class: "card" }, h("h2", { text: "Try an action" }), h("p", { class: "sub" }, "No tools yet. On the Tools page, add the practice payment tool to try approvals safely."));
    const keyIn = input("key", { type: "password", placeholder: "om_agent_...", autocomplete: "off", required: true });
    const f = submitter(h("form", { class: "f" },
      field("Agent key", keyIn, "The key of the agent asking. Used for this test only and never saved."),
      h("div", { class: "two" }, field("Tool", select("tool", tools.map((t) => [t.name, t.name]), tools.find((t) => t.name === "practice.transfer") ? "practice.transfer" : tools[0].name)),
        field(`Amount in ${R().currency.name}`, input("amount", { type: "number", min: 0, step: "1", value: "25000" }), "Only for tools that move money.")),
      field("Pay to", input("to", { placeholder: "Account 0123456789, Ade Stores" })),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "submit" }, "Ask to do it"))), async (b) => {
      out.replaceChildren(h("p", { class: "muted", text: "Asking ObeyMe..." }));
      const t = tools.find((x) => x.name === b.tool);
      const r = await fetch("/v1/actions", { method: "POST", credentials: "omit", headers: { authorization: `Bearer ${keyIn.value.trim()}`, "content-type": "application/json" },
        body: JSON.stringify({ tool: b.tool, amount: t && t.money ? Number(b.amount) : undefined, input: { to: b.to || null } }) });
      let j = null; try { j = await r.json(); } catch { /* none */ }
      const rid = r.headers.get("x-obeyme-receipt");
      const receiptBtn = rid ? h("button", { class: "btn ghost small", type: "button", onclick: () => openReceipt(rid) }, "Open its receipt") : null;
      if (!r.ok) return out.replaceChildren(h("div", { class: "card finding high" }, h("div", { class: "btns" }, decisionPill("DENY"), h("b", { text: j?.error?.code || `Error ${r.status}` })), h("p", { class: "mt", text: j?.error?.message || "Refused." }), receiptBtn));
      if (r.status === 202 || j.status === "pending") return out.replaceChildren(h("div", { class: "card finding medium" }, h("div", { class: "btns" }, h("span", { class: "pill amber", text: "Waiting for approval" }), h("b", { text: `${j.needed} ${j.needed === 1 ? "person" : "people"} must approve` })),
        h("p", { class: "mt", text: j.why || "A person must approve this." }), h("p", { class: "small muted", text: `Someone other than ${j.owner || "the agent's responsible person"} approves it on the Approvals page. Nothing happens until then.` }), h("div", { class: "btns" }, h("a", { class: "btn small", href: "#approvals" }, "Open Approvals"), receiptBtn)));
      out.replaceChildren(h("div", { class: "card finding good" }, h("div", { class: "btns" }, decisionPill("ALLOW"), h("b", { text: j.status === "executed" ? "Done" : j.status })),
        h("p", { class: "mt", text: j.tool === "practice.transfer" ? `Within this agent's own limit, so it ran without waiting. Practice only: no money moved.` : "Allowed and carried out." }), receiptBtn));
    });
    return h("div", { class: "card" }, h("h2", { text: "Try an action" }), h("p", { class: "sub", text: "Ask to do something as an agent would. ObeyMe decides from that agent's permissions: done alone, held for one or two people to approve, or refused." }), f, out);
  }

  // ---------- Ask ObeyMe ----------
  // A chat for staff, like ChatGPT or Claude, through one of the organisation's agents. Every message,
  // document and picture is checked by ObeyMe before it goes anywhere, and each answer has a
  // signed receipt. Conversations are kept only in this browser; a refused message is never kept or sent again.
  let CHATS = [], CHAT_ID = null, CHAT_AGENT = null, CHAT_MODEL = null, ASKING = null;
  const chatsKey = () => `om_chats_${ME.id}`;
  const loadChats = () => { try { CHATS = JSON.parse(localStorage.getItem(chatsKey()) || "[]"); } catch { CHATS = []; } };
  const saveChats = () => {
    // Pictures stay out of storage (only their name), and refused messages are already blanked.
    const slim = CHATS.slice(0, 40).map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, images: undefined, docs: m.docs ? m.docs.map((d) => ({ name: d.name, note: d.note })) : undefined })) }));
    try { localStorage.setItem(chatsKey(), JSON.stringify(slim)); } catch { /* storage full or blocked: the chat still works */ }
  };
  const curChat = () => CHATS.find((c) => c.id === CHAT_ID) || null;

  // A small, safe Markdown renderer: builds elements, never inserts HTML.
  function md(text) {
    const box = h("div", { class: "md" });
    const inline = (str) => {
      const out = [];
      const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
      let at = 0, m;
      while ((m = re.exec(str))) {
        if (m.index > at) out.push(str.slice(at, m.index));
        const t = m[0];
        if (t[0] === "`") out.push(h("code", { text: t.slice(1, -1) }));
        else if (t.startsWith("**")) out.push(h("strong", { text: t.slice(2, -2) }));
        else if (t[0] === "*") out.push(h("em", { text: t.slice(1, -1) }));
        else { const mm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(t); out.push(h("a", { href: mm[2], target: "_blank", rel: "noopener noreferrer", text: mm[1] })); }
        at = m.index + t.length;
      }
      if (at < str.length) out.push(str.slice(at));
      return out;
    };
    const lines = String(text || "").replace(/\r/g, "").split("\n");
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) { const code = []; i++; while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]); i++; box.append(h("pre", { class: "code" }, h("code", { text: code.join("\n") }))); continue; }
      const hd = /^(#{1,4})\s+(.*)$/.exec(l);
      if (hd) { box.append(h(`h${Math.min(4, hd[1].length + 2)}`, {}, inline(hd[2]))); i++; continue; }
      if (/^\s*[-*•]\s+/.test(l)) { const ul = h("ul"); while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) ul.append(h("li", {}, inline(lines[i++].replace(/^\s*[-*•]\s+/, "")))); box.append(ul); continue; }
      if (/^\s*\d+[.)]\s+/.test(l)) { const ol = h("ol"); while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) ol.append(h("li", {}, inline(lines[i++].replace(/^\s*\d+[.)]\s+/, "")))); box.append(ol); continue; }
      if (/^\|.*\|\s*$/.test(l)) {
        const rows = []; while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
        const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const body = rows.filter((r) => !/^\|\s*:?-{2,}/.test(r));
        box.append(h("div", { class: "scroll" }, h("table", { class: "t" }, body.map((r, k) => h("tr", {}, cells(r).map((c) => h(k === 0 ? "th" : "td", {}, inline(c))))))));
        continue;
      }
      if (!l.trim()) { i++; continue; }
      // A paragraph always takes at least this line, so a line that starts like a table or list but is not one cannot stop the loop.
      const para = [lines[i++]]; while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*[-*•]\s+|\s*\d+[.)]\s+|\|.*\|\s*$)/.test(lines[i])) para.push(lines[i++]);
      box.append(h("p", {}, inline(para.join("\n"))));
    }
    return box;
  }

  async function askView() {
    const [ag, pv] = await Promise.all([api("/api/agents"), api("/api/providers")]);
    const mine = ag.agents.filter((a) => a.status !== "revoked" && (CAN.manage || a.ownerId === ME.id));
    const byId = Object.fromEntries(pv.providers.map((p) => [p.id, p]));
    const aliases = [...new Set(pv.models.filter((m) => byId[m.providerId]?.enabled).map((m) => m.alias))];
    if (!mine.length || !aliases.length) {
      return shell(h("div", { class: "empty" }, h("b", { text: !aliases.length ? "No AI model yet." : "No agent you can use yet." }),
        !aliases.length ? (CAN.manage ? h("a", { href: "#providers", text: "Add an AI provider and a model" }) : "Ask an administrator to add an AI provider.")
          : (CAN.manage ? h("a", { href: "#agents", text: "Register an agent first" }) : "Ask an administrator to make you responsible for an agent.")), "Ask ObeyMe", "Chat with your organisation's AI. Every message is checked against your data levels before it goes anywhere.");
    }
    loadChats();
    if (!mine.some((a) => a.id === CHAT_AGENT)) CHAT_AGENT = mine[0].id;
    if (!aliases.includes(CHAT_MODEL)) CHAT_MODEL = aliases[0];

    const agentSel = select("agent", mine.map((a) => [a.id, `${a.name} · Level ${a.level}`]), CHAT_AGENT);
    const modelSel = select("model", aliases.map((x) => [x, x]), CHAT_MODEL);
    // Where the chosen model sends a message, worked out the same way ObeyMe decides: everyday questions,
    // and questions with customer details (which make a message Level 3).
    const WHERE = { on_premises: "on your own premises", nigeria: `in ${R().country}`, outside: out() };
    const maxHere = (STATE && STATE.installation && STATE.installation.maxLevel) || 4;
    const routeFor = (alias, a, detected) => {
      const level = Math.max(a.level, detected);
      if (a.models && a.models.length && !a.models.includes(alias)) return { refused: `refused, because ${a.name} may not use ${alias}` };
      if (level > maxHere) return { refused: `refused, because this ObeyMe runs ${out()}` };
      for (const m of pv.models.filter((x) => x.alias === alias).sort((x, y) => x.priority - y.priority)) {
        const p = byId[m.providerId];
        if (!p || !p.enabled) continue;
        if (p.maxLevel >= level) return { p };
        if ((a.sensitive === "redact" || a.sensitive === "mask") && detected > a.level && p.maxLevel >= a.level) return { p, hidden: a.sensitive === "mask" ? "masked" : "hidden" };
      }
      return { refused: `refused, because no provider for ${alias} may receive Level ${level} data` };
    };
    const say = (r) => r.refused || `${r.p.name}, ${WHERE[r.p.location] || r.p.location}${r.hidden === "masked" ? ", with the details masked and put back" : r.hidden ? ", with the details hidden" : ""}`;
    const routeNote = h("div", { class: "routes", "aria-live": "polite" });
    const drawRoutes = () => {
      const a = mine.find((x) => x.id === CHAT_AGENT);
      if (!a) return routeNote.replaceChildren();
      if (a.level >= 3) return routeNote.replaceChildren(h("span", {}, h("b", { text: `Everything ${a.name} sends is Level ${a.level}: ` }), say(routeFor(CHAT_MODEL, a, a.level))));
      routeNote.replaceChildren(
        h("span", {}, h("b", { text: "Everyday questions: " }), say(routeFor(CHAT_MODEL, a, 1))),
        h("span", {}, h("b", { text: "With customer details (BVN, NIN, card, account or a listed name): " }), say(routeFor(CHAT_MODEL, a, 3))));
    };
    agentSel.onchange = () => { CHAT_AGENT = agentSel.value; drawRoutes(); };
    modelSel.onchange = () => { CHAT_MODEL = modelSel.value; drawRoutes(); };
    const list = h("nav", { class: "convs", "aria-label": "Conversations" });
    const log = h("div", { class: "chatlog", "aria-live": "polite" });
    const box = h("textarea", { class: "composer-in", rows: 1, placeholder: "Message your AI…", "aria-label": "Your message" });
    const chips = h("div", { class: "chips" });
    const note = h("div", { class: "composer-note", role: "status" });
    const fileIn = h("input", { type: "file", multiple: true, hidden: true, accept: ".pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.log,.xml,.html,.png,.jpg,.jpeg,.webp,.gif" });
    let pending = []; // attachments waiting to be sent: { name, kind, text?, dataUrl?, note }
    const ic = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); s.append(p); return s; };
    const ICON = { clip: "M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.7 3.7 0 0 1 5.2 5.2l-9.2 9.2a1.8 1.8 0 0 1-2.6-2.6l8.5-8.5", up: "M12 19V5M5 12l7-7 7 7", stop: "M7 7h10v10H7z", copy: "M9 9h10v10H9zM5 15V5h10" };
    const attachBtn = h("button", { class: "iconbtn", type: "button", title: "Attach a document or picture", "aria-label": "Attach a document or picture", onclick: () => fileIn.click() }, ic(ICON.clip));
    const sendBtn = h("button", { class: "iconbtn send", type: "submit", title: "Send", "aria-label": "Send" }, ic(ICON.up));
    const grow = () => { box.style.height = "auto"; box.style.height = Math.min(220, box.scrollHeight) + "px"; };
    box.addEventListener("input", grow);

    const drawChips = () => chips.replaceChildren(...pending.map((p, k) => h("span", { class: `chip ${p.kind}` },
      p.kind === "image" ? h("img", { src: p.dataUrl, alt: "" }) : h("b", { text: p.name.split(".").pop().toUpperCase() }),
      h("span", {}, h("span", { class: "nm", text: p.name }), h("small", { text: p.note })),
      h("button", { type: "button", "aria-label": `Remove ${p.name}`, onclick: () => { pending.splice(k, 1); drawChips(); } }, "×"))));
    fileIn.onchange = async () => {
      for (const f of [...fileIn.files]) {
        try { note.textContent = `Reading ${f.name}…`; const r = await window.OMRead.readFile(f); pending.push({ name: f.name, ...r }); note.textContent = ""; }
        catch (e) { note.textContent = e.message; }
      }
      fileIn.value = ""; drawChips();
    };

    const drawList = () => list.replaceChildren(
      h("button", { class: "btn wide", type: "button", onclick: () => { CHAT_ID = null; draw(); drawList(); box.focus(); document.body.classList.remove("convs-open"); } }, "New chat"),
      h("p", { class: "small muted convs-note", text: "Saved only in this browser." }),
      ...CHATS.map((c) => h("div", { class: `conv${c.id === CHAT_ID ? " on" : ""}` },
        h("button", { type: "button", class: "conv-t", onclick: () => { CHAT_ID = c.id; if (mine.some((a) => a.id === c.agentId)) { CHAT_AGENT = c.agentId; agentSel.value = c.agentId; } draw(); drawList(); document.body.classList.remove("convs-open"); } }, c.title),
        h("button", { type: "button", class: "conv-x", "aria-label": `Delete ${c.title}`, onclick: () => { CHATS = CHATS.filter((x) => x.id !== c.id); if (CHAT_ID === c.id) CHAT_ID = null; saveChats(); draw(); drawList(); } }, "×"))));

    const SUGGEST = ["Summarise a document I attach", "Draft a polite reply to a customer complaint", "Explain our loan policy in simple words", "Check this customer, BVN 22123456789, and tell me if they qualify for a loan"];
    function bubble(m) {
      if (m.role === "user") return h("div", { class: "msg me" },
        m.docs && m.docs.length ? h("div", { class: "msg-files" }, m.docs.map((d) => h("span", { class: "chip doc small" }, h("b", { text: d.name.split(".").pop().toUpperCase() }), h("span", { class: "nm", text: d.name })))) : null,
        m.images && m.images.length ? h("div", { class: "msg-files" }, m.images.map((u) => h("img", { class: "thumb", src: u, alt: "Attached picture" }))) : null,
        m.imageCount && !(m.images && m.images.length) ? h("p", { class: "small", text: `${m.imageCount} picture${m.imageCount === 1 ? "" : "s"} attached` }) : null,
        m.text ? h("p", { text: m.text }) : null);
      const meta = h("div", { class: "msg-meta" }, decisionPill(m.pending ? "PENDING" : m.ok ? (m.masked ? "MASKED" : m.redacted ? "RESTRICT" : "ALLOW") : "DENY"), m.level ? lvl(m.level) : null,
        h("span", { class: "small muted", text: m.pending ? "" : m.ok ? [m.provider ? `Answered by ${m.provider}` : "", m.location].filter(Boolean).join(", ") : (m.code || "") }));
      const copy = m.ok && !m.pending ? h("button", { class: "linklike", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(m.text); toast("Copied."); } catch { toast("Could not copy.", true); } } }, "Copy") : null;
      return h("div", { class: `msg ai${m.ok ? "" : " no"}` }, meta,
        m.pending && !m.text ? h("div", { class: "typing", "aria-label": "Waiting for the answer" }, h("i"), h("i"), h("i")) : m.ok ? md(m.text) : h("p", { text: m.text }),
        m.masked ? h("p", { class: "small muted", text: "ObeyMe sent placeholders instead of the real details, and put the real details back in this answer. The AI never saw them." })
          : m.redacted ? h("p", { class: "small muted", text: "ObeyMe hid some details before sending this." }) : null,
        h("div", { class: "msg-actions" }, copy, m.receipt ? h("button", { class: "linklike", type: "button", onclick: () => openReceipt(m.receipt) }, "Signed receipt") : null));
    }
    function draw() {
      const c = curChat();
      if (!c || !c.messages.length) {
        log.replaceChildren(h("div", { class: "ask-hello" },
          h("h2", { text: `How can I help, ${String(ME.name || "").split(" ")[0]}?` }),
          h("p", { class: "muted", text: "Ask anything, or attach a document or picture. ObeyMe checks everything first: customer details like a BVN never go where your rules do not allow." }),
          h("div", { class: "suggest" }, SUGGEST.map((t) => h("button", { type: "button", class: "sugg", onclick: () => { box.value = t; grow(); box.focus(); } }, t)))));
      } else log.replaceChildren(...c.messages.map(bubble));
      log.scrollTop = log.scrollHeight;
    }

    const form = h("form", { class: "composer" }, chips, h("div", { class: "composer-row" }, attachBtn, box, sendBtn), fileIn);
    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(pointer: coarse)").matches) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (ASKING) { ASKING.abort(); return; }
      const text = box.value.trim();
      if (!text && !pending.length) return;
      let c = curChat();
      if (!c) { c = { id: `c${Date.now().toString(36)}`, title: (text || pending[0]?.name || "New chat").slice(0, 48), at: Date.now(), agentId: CHAT_AGENT, messages: [] }; CHATS.unshift(c); CHAT_ID = c.id; }
      const docs = pending.filter((p) => p.kind === "text"), images = pending.filter((p) => p.kind === "image");
      // What is sent: the typed words, then each document's text, which ObeyMe checks like everything else.
      const full = [text, ...docs.map((d) => `[Attached document: ${d.name}]\n${d.text}`)].filter(Boolean).join("\n\n");
      // Earlier turns that were allowed go with it, as text, so the AI keeps the thread. Refused turns never do.
      const history = [];
      for (let i = 0; i + 1 < c.messages.length; i += 2) if (c.messages[i + 1].ok && !c.messages[i + 1].pending) history.push({ role: "user", content: c.messages[i].sent || c.messages[i].text }, { role: "assistant", content: c.messages[i + 1].text });
      const content = images.length ? [{ type: "text", text: full || "Describe this picture." }, ...images.map((p) => ({ type: "image_url", image_url: { url: p.dataUrl } }))] : full;
      const userMsg = { role: "user", text, sent: full, docs: docs.map((d) => ({ name: d.name, note: d.note })), images: images.map((p) => p.dataUrl), imageCount: images.length };
      const aiMsg = { role: "assistant", ok: true, pending: true, text: "" };
      c.messages.push(userMsg, aiMsg); c.at = Date.now();
      box.value = ""; grow(); pending = []; drawChips(); note.textContent = "";
      sendBtn.replaceChildren(ic(ICON.stop)); sendBtn.title = "Stop"; draw(); drawList();
      ASKING = new AbortController();
      try {
        const r = await fetch("/api/ask", { method: "POST", credentials: "same-origin", signal: ASKING.signal, headers: { "content-type": "application/json" },
          body: JSON.stringify({ agentId: CHAT_AGENT, model: CHAT_MODEL, stream: true, messages: [...history.slice(-30), { role: "user", content }] }) });
        const rid = r.headers.get("x-obeyme-receipt");
        if (r.ok && String(r.headers.get("content-type")).includes("event-stream")) {
          aiMsg.level = Number(r.headers.get("x-obeyme-level")) || null; aiMsg.location = decodeURIComponent(r.headers.get("x-obeyme-location") || ""); aiMsg.provider = decodeURIComponent(r.headers.get("x-obeyme-provider") || ""); aiMsg.redacted = r.headers.get("x-obeyme-redacted") === "true"; aiMsg.masked = r.headers.get("x-obeyme-masked") === "true"; aiMsg.receipt = rid;
          const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "", last = 0;
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            buf += dec.decode(value, { stream: true });
            let k; while ((k = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
              if (!line.startsWith("data:")) continue; const d = line.slice(5).trim(); if (d === "[DONE]") continue;
              try { const j = JSON.parse(d); const piece = j.choices?.[0]?.delta?.content; if (piece) aiMsg.text += piece; } catch { /* a partial line */ }
            }
            if (Date.now() - last > 60) { last = Date.now(); draw(); }
          }
          aiMsg.pending = false;
          if (!aiMsg.text) aiMsg.text = "(No answer came back.)";
        } else {
          let j = null; try { j = await r.json(); } catch { /* none */ }
          if (r.ok) { const o = j.obeyme || {}; Object.assign(aiMsg, { pending: false, text: j.choices?.[0]?.message?.content ?? "", level: o.level, location: o.location, provider: o.provider, redacted: o.redacted, masked: o.masked, receipt: o.receipt || rid }); }
          else {
            Object.assign(aiMsg, { pending: false, ok: false, text: (j && (j.error?.message || j.error)) || `Refused (${r.status}).`, code: j?.error?.code || j?.code, level: j?.error?.level, receipt: rid });
            // A refused message is not kept: only a note that it was refused.
            userMsg.text = "[Refused message, not kept]"; userMsg.sent = ""; userMsg.docs = userMsg.docs.map((d) => ({ name: d.name, note: "" })); userMsg.images = [];
          }
        }
      } catch (err) {
        Object.assign(aiMsg, err.name === "AbortError" ? { pending: false, text: aiMsg.text ? aiMsg.text + "\n\n(Stopped.)" : "(Stopped.)" } : { pending: false, ok: false, text: "Could not reach ObeyMe. Check your connection." });
      }
      ASKING = null; sendBtn.replaceChildren(ic(ICON.up)); sendBtn.title = "Send";
      saveChats(); draw(); drawList(); box.focus();
    });

    draw(); drawList(); drawRoutes();
    shell(h("div", { class: "askwrap" }, list,
      h("section", { class: "askmain" },
        h("div", { class: "askbar" }, h("button", { class: "btn ghost small convs-toggle", type: "button", onclick: () => document.body.classList.toggle("convs-open") }, "Chats"),
          h("label", { class: "pick" }, h("span", { text: "Ask as" }), agentSel), h("label", { class: "pick" }, h("span", { text: "Model" }), modelSel), routeNote),
        log, form, note,
        h("p", { class: "tiny muted ask-foot", text: "Every message, document and picture is checked by ObeyMe first and gets a signed receipt." }))),
      "Ask ObeyMe", "Your organisation's AI models, through ObeyMe: every message checked, every answer signed.");
    setTimeout(() => box.focus(), 50);
  }

  async function apiView() {
    const base = `${location.origin}/v1`;
    const [d, tl] = await Promise.all([api("/api/providers"), api("/api/tools")]);
    const byId = Object.fromEntries(d.providers.map((p) => [p.id, p]));
    const aliases = [...new Set(d.models.filter((m) => byId[m.providerId]?.enabled).map((m) => m.alias))];
    const model = aliases[0] || "assistant";
    const LOC = { on_premises: "your premises", nigeria: R().country, outside: out() };

    const py = `import os\nfrom openai import OpenAI\n\nclient = OpenAI(\n    base_url="${base}",\n    api_key=os.environ["OBEYME_AGENT_KEY"],  # the agent's key from the Agents page\n)\n\nanswer = client.chat.completions.create(\n    model="${model}",\n    messages=[{"role": "user", "content": "Summarise this policy in three points"}],\n)\nprint(answer.choices[0].message.content)\nprint(answer.model_extra["obeyme"])  # receipt, data level, where it was processed`;
    const js = `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}",\n  apiKey: process.env.OBEYME_AGENT_KEY, // the agent's key from the Agents page\n});\n\nconst answer = await client.chat.completions.create({\n  model: "${model}",\n  messages: [{ role: "user", content: "Summarise this policy in three points" }],\n});\nconsole.log(answer.choices[0].message.content);\nconsole.log(answer.obeyme); // receipt, data level, where it was processed`;
    const curl = `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer $OBEYME_AGENT_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model}", "messages": [{"role": "user", "content": "Hello"}]}'`;
    const act = `curl ${base}/actions \\\n  -H "Authorization: Bearer $OBEYME_AGENT_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"tool": "payments.transfer", "amount": 2500000, "input": {"to": "0123456789"}}'\n\n# 200 done, 202 waiting for a person to approve, 403 refused`;

    // Try it: the key is used for this one request and never saved.
    const keyIn = input("key", { type: "password", placeholder: "om_agent_...", autocomplete: "off", required: true });
    const modelIn = aliases.length ? select("model", aliases.map((a) => [a, a]), model) : input("model", { value: model, required: true });
    const msgIn = h("textarea", { class: "i plain", name: "message", rows: 3, required: true }, "Say hello and tell me where you are running.");
    const out = h("div", { class: "mt", "aria-live": "polite" });
    const send = async (path, body) => {
      const r = await fetch(path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${keyIn.value.trim()}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, credentials: "omit" });
      let j = null; try { j = await r.json(); } catch { /* none */ }
      return { r, j };
    };
    const tryForm = submitter(h("form", { class: "f" },
      field("Agent key", keyIn, "Paste the key of an agent you registered. It is used for this test only and never saved."),
      h("div", { class: "two" }, field("Model", modelIn), h("div", {})),
      field("Message", msgIn),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "submit" }, "Send"),
        h("button", { class: "btn ghost", type: "button", onclick: async () => {
          if (!keyIn.value.trim()) return toast("Paste an agent key first.", true);
          const { r, j } = await send("/v1/models");
          out.replaceChildren(r.ok ? h("div", { class: "card" }, h("h3", { text: `${j.agent.name} (Level ${j.agent.level}) may use` }), j.data.length ? h("ul", {}, j.data.map((m) => h("li", {}, h("b", { text: m.id }), `: ${m.obeyme.routes.map((x) => `${x.provider}, ${x.location}, up to Level ${x.maxLevel}`).join("; ")}`))) : h("p", { class: "muted", text: "No models yet." })) : h("div", { class: "err", text: j?.error?.message || `Refused (${r.status}).` }));
        } }, "Which models can this key use?"))), async (b) => {
      out.replaceChildren(h("p", { class: "muted", text: "Sending through ObeyMe..." }));
      const { r, j } = await send("/v1/chat/completions", { model: b.model, messages: [{ role: "user", content: b.message }] });
      if (!r.ok) {
        out.replaceChildren(h("div", { class: "card" }, h("div", { class: "btns" }, decisionPill("DENY"), h("b", { text: j?.error?.code || `Error ${r.status}` })), h("p", { class: "mt", text: j?.error?.message || "The request was refused." }), r.headers.get("x-obeyme-receipt") ? h("button", { class: "btn ghost small", type: "button", onclick: () => openReceipt(r.headers.get("x-obeyme-receipt")) }, "Open its receipt") : null));
        return;
      }
      const o = j.obeyme || {};
      out.replaceChildren(h("div", { class: "card" },
        h("div", { class: "btns" }, decisionPill(o.redacted ? "RESTRICT" : "ALLOW"), o.level ? lvl(o.level) : null, h("span", { class: "small muted", text: `${o.provider || ""}${o.location ? `, ${o.location}` : ""}` })),
        h("p", { class: "mt answer", text: j.choices?.[0]?.message?.content ?? "" }),
        o.receipt ? h("button", { class: "btn ghost small", type: "button", onclick: () => openReceipt(o.receipt) }, "Open its signed receipt") : null));
    });

    const ENDPOINTS = [
      ["POST", "/chat/completions", "Ask a model. OpenAI format, streaming works. Routed by data level, with a signed receipt."],
      ["POST", "/embeddings", "Turn text into vectors for search, with the same rules."],
      ["GET", "/models", "The models this agent may use, and where each runs."],
      ["POST", "/actions", "Ask to do something (send, update, pay). Done, held for a person, or refused."],
      ["GET", "/actions/:id", "The outcome of an action that was waiting for approval."],
      ["POST", "/delegations", "Give another agent narrower authority for a short time."],
      ["GET", "/receipts/:id", "A receipt about this agent's own requests."],
    ];

    shell(h("div", {},
      h("div", { class: "card hero-api" },
        h("h2", { text: "One address for every AI model you allow" }),
        h("p", { class: "sub", text: "Apps and agents talk to ObeyMe exactly as they would talk to OpenAI. Change two things, the address and the key, and every request is checked against your data levels, sent only where it may go, and recorded." }),
        copyBox("Your API address", base, "Each agent uses its own key from the Agents page."),
        h("div", { class: "facts mt" },
          h("div", {}, h("b", { text: String(aliases.length) }), h("span", { text: aliases.length === 1 ? "model name to call" : "model names to call" })),
          h("div", {}, h("b", { text: String(d.providers.filter((p) => p.enabled).length) }), h("span", { text: "AI providers behind it" })),
          h("div", {}, h("b", { text: "OpenAI" }), h("span", { text: "format, so most apps work unchanged" })))),
      h("div", { class: "card" }, h("h2", { text: "Models you can call" }), h("p", { class: "sub", text: "Use these names as the model. ObeyMe picks the provider that may receive the request's data level." }),
        aliases.length ? h("div", { class: "rows" }, aliases.map((al) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t mono", text: al }),
          h("div", { class: "m", text: d.models.filter((m) => m.alias === al && byId[m.providerId]?.enabled).map((m) => `${byId[m.providerId].name} in ${LOC[byId[m.providerId].location]}, up to Level ${byId[m.providerId].maxLevel}`).join(", then ") })))))
          : h("div", { class: "empty" }, h("b", { text: "No models yet." }), CAN.manage ? h("a", { href: "#providers", text: "Add an AI provider and a model" }) : "Ask an admin to add an AI provider.")),
      h("div", { class: "card" }, h("h2", { text: "Connect an app" }), h("p", { class: "sub", text: "Ready to copy, already filled in with your address and first model." }),
        tabs([["Python", () => codeBlock(py)], ["JavaScript", () => codeBlock(js)], ["curl", () => codeBlock(curl)], ["An agent asking to act", () => codeBlock(act)]])),
      h("div", { class: "card" }, h("h2", { text: "Try it" }), h("p", { class: "sub", text: "Send a real request through ObeyMe and see the answer, the data level, where it was processed and its receipt." }), tryForm, out),
      actionTester(tl.tools),
      h("div", { class: "card" }, h("h2", { text: "Everything the API does" }),
        h("div", { class: "scroll" }, h("table", { class: "t" }, h("tbody", {}, ENDPOINTS.map(([m, path, what]) => h("tr", {}, h("td", {}, h("span", { class: `verb ${m.toLowerCase()}`, text: m })), h("td", { class: "mono", text: `/v1${path}` }), h("td", { text: what })))))),
        h("p", { class: "small muted mt" }, "Full reference, error codes and how tools check that a call came from ObeyMe: ", h("a", { href: "/docs", target: "_blank", rel: "noopener", text: "API documentation" }), "."))),
    "API", "Your organisation's own unified AI API: one address, every allowed model, every request checked and recorded.");
  }

  // ---------- settings ----------
  // The company: its details and its single-use keys.
  function companyCard(c) {
    const o = c.company;
    const keysOut = h("div", {});
    const unused = c.keys.filter((k) => !k.usedAt), used = c.keys.filter((k) => k.usedAt);
    const details = o ? h("dl", { class: "kv" }, h("dt", { text: "Company" }), h("dd", { text: o.name }), h("dt", { text: "Business email" }), h("dd", { text: o.email }), h("dt", { text: "Staff join with" }), h("dd", { text: o.domain ? `work emails at @${o.domain}` : "any email (a public email service was used)" }))
      : ME.role === "owner" ? submitter(h("form", { class: "f" }, h("div", { class: "two" }, field("Company name", input("name", { required: true })), field("Company email", input("email", { type: "email", required: true }))), h("button", { class: "btn", type: "submit" }, "Save the company")), async (b) => { await api("/api/company", { method: "PUT", body: b }); toast("Saved."); render(); })
      : h("p", { class: "muted", text: "The owner has not entered the company's details yet." });
    return h("div", { class: "card" }, h("h2", { text: "Your company" }), details,
      h("h3", { class: "mt", text: "Company keys" }),
      h("p", { class: "sub", text: "A member of staff with a key can ask to join; you accept or decline. Each key works once. When none are left, invite people instead." }),
      h("p", { class: "small", text: `${unused.length} unused key${unused.length === 1 ? "" : "s"}${used.length ? `, ${used.length} used` : ""}.` }),
      unused.length || used.length ? h("div", { class: "rows" }, [...unused, ...used].map((k) => h("div", { class: "row" },
        h("div", { class: "grow" }, h("div", { class: "t mono", text: `OBEY-…-${k.ends}` }), h("div", { class: "m", text: k.usedAt ? `Used by ${k.usedBy}, ${when(k.usedAt)}` : `Unused, made by ${k.createdBy}, ${when(k.createdAt)}` })),
        k.usedAt ? h("span", { class: "pill gray", text: "Used" }) : h("button", { class: "btn small ghost", type: "button", onclick: async () => { if (!confirm("Switch this key off? It will stop working.")) return; try { await api(`/api/company/keys/${k.id}`, { method: "DELETE" }); render(); } catch (e) { toast(e.message, true); } } }, "Switch off")))) : null,
      h("div", { class: "btns mt" }, h("button", { class: "btn ghost", type: "button", onclick: async () => {
        if (!confirm("Make 2 new company keys? Any unused older keys will stop working.")) return;
        try { const r = await api("/api/company/keys", { method: "POST", body: {} }); keysOut.replaceChildren(h("p", { class: "small", text: "Save these now. They will not be shown again." }), ...r.keys.map((k) => copyBox("Company key", k, ""))); } catch (e) { toast(e.message, true); }
      } }, "Make 2 new keys")), keysOut);
  }
  // Passkeys: sign in with a fingerprint, face or device PIN.
  async function passkeyCard() {
    const { passkeys } = await api("/api/passkeys");
    const ok = window.Passkey && window.Passkey.supported();
    const form = ok ? submitter(h("form", { class: "f" }, h("div", { class: "two" },
      field("Name", input("name", { placeholder: "For example: My phone", maxlength: 60 })),
      ME.password ? field("Your password", input("password", { type: "password", required: true, autocomplete: "current-password" })) : null),
      h("button", { class: "btn", type: "submit" }, "Add a passkey")), async (b) => {
      const o = await api("/api/passkeys/options", { method: "POST", body: { password: b.password || "" } });
      const credential = await window.Passkey.create(o.options);
      await api("/api/passkeys", { method: "POST", body: { credential, name: b.name } });
      toast("Passkey added. Next time, sign in with your passkey."); render();
    }) : h("p", { class: "small muted", text: "This browser cannot make passkeys. Open ObeyMe on your phone or in an up-to-date browser to add one." });
    return h("div", { class: "card" }, h("h2", { text: "Passkeys" }),
      h("p", { class: "sub", text: "Sign in with your fingerprint, face or device PIN instead of a password and code. A passkey only works on this ObeyMe's real address, so a fake sign-in page cannot steal it, and it counts as two-step login." }),
      passkeys.length ? h("div", { class: "rows" }, passkeys.map((x) => h("div", { class: "row" },
        h("div", { class: "grow" }, h("div", { class: "t", text: x.name }), h("div", { class: "m", text: `Added ${when(x.createdAt)}${x.lastUsedAt ? `, last used ${when(x.lastUsedAt)}` : ", not used yet"}` })),
        h("button", { class: "btn ghost small", type: "button", onclick: async () => {
          if (!confirm(`Remove "${x.name}"? That device will no longer sign you in.`)) return;
          await api(`/api/passkeys/${encodeURIComponent(x.id)}`, { method: "DELETE" }); toast("Passkey removed."); render();
        } }, "Remove")))) : null,
      h("div", { class: "mt" }, form));
  }

  async function settingsView() {
    const s = await api("/api/settings");
    const logging = select("logging", [["hash", "Fingerprints only (recommended)"], ["redacted", "A sealed copy with personal details hidden"], ["none", "Nothing"]], s.logging);
    const words = h("textarea", { class: "i plain", rows: 6, name: "words", placeholder: "customer: Ade Stores\ncompany: Kola Bank\nproject: Project Eko\nperson: Chidi Okafor" },
      (s.sensitiveWords || []).map((w) => `${w.tag}: ${w.term}`).join("\n"));
    const unreadable = select("unreadable", [["level3", "Treat them as Level 3 (safest, recommended)"], ["agent", "Treat them at the agent's own level"]], s.unreadable || "level3");
    const deleg = select("delegation", [["1", "Agents may pass on narrower authority"], ["0", "Off"]], s.delegation ? "1" : "0");
    const members = CAN.members ? await api("/api/members") : null;
    const company = CAN.members ? await api("/api/company") : null;
    if (members) JOINS = members.requests.length;
    const inviteForm = members ? submitter(h("form", { class: "f" }, h("div", { class: "two" }, field("Name", input("name", { required: true })), field("Work email", input("email", { type: "email", required: true }))),
      field("Role", select("role", Object.entries(members.roles).filter(([r]) => r !== "owner" || ME.role === "owner").map(([r, t]) => [r, `${r[0].toUpperCase()}${r.slice(1)}: ${t}`]), "approver")),
      h("button", { class: "btn", type: "submit" }, "Create invitation link")), async (b) => {
      const r = await api("/api/members/invite", { method: "POST", body: b });
      const link = location.origin + r.link;
      const msg = `Hello ${b.name}, you're invited to join ${STATE.company ? STATE.company.name : "our company"} on ObeyMe.\n\n1. Open this link: ${link}\n2. Enter your email (${b.email}) and this code: ${r.code}\n3. Choose a password.\n\nThe invitation works once, for 72 hours.`;
      inviteOut.replaceChildren(copyBox("Invitation code", r.code, ""), copyBox("Invitation link", link, ""), copyBox("Message to send them", msg, ""), h("p", { class: "small muted", text: r.note }));
    }) : null;
    const inviteOut = h("div", { class: "mt" });
    const pwForm = submitter(h("form", { class: "f" }, h("div", { class: "two" }, field("Current password", input("current", { type: "password", required: true, autocomplete: "current-password" })), field("New password", input("password", { type: "password", required: true, minlength: 12, autocomplete: "new-password" }), "At least 12 characters.")),
      h("button", { class: "btn", type: "submit" }, "Change password")), async (b) => { await api("/api/password", { method: "POST", body: b }); toast("Password changed. Your other sessions were signed out."); render(); });
    let backupsCard = null;
    if (CAN.manage) {
      const bk = await api("/api/backups");
      backupsCard = h("div", { class: "card" }, h("h2", { text: "Backups" }), h("p", { class: "sub", text: `${bk.hours > 0 ? `A sealed backup is made every ${bk.hours} hours and the newest 7 are kept.` : "Automatic backups are off (OBEYME_BACKUP_HOURS=0)."} Backups open only with the master key, so keep a copy of it somewhere safe. Download copies to keep away from this server.` }),
        bk.backups.length ? h("div", { class: "rows" }, bk.backups.map((x) => h("div", { class: "row" }, h("div", { class: "grow" }, h("div", { class: "t mono", text: x.name }), h("div", { class: "m", text: `${(x.size / 1024).toFixed(0)} KB, ${when(x.at)}` })), h("a", { class: "btn ghost small", href: `/api/backups/${encodeURIComponent(x.name)}` }, "Download")))) : h("p", { class: "muted", text: "No backup yet." }),
        h("div", { class: "btns mt" }, h("button", { class: "btn ghost", type: "button", onclick: async (e) => { e.target.disabled = true; try { await api("/api/backups", { method: "POST", body: {} }); toast("Backup made."); render(); } catch (x) { toast(x.message, true); e.target.disabled = false; } } }, "Make a backup now")));
    }
    const ssoCard = CAN.members ? await companySignInCard() : null;
    // Which country's data rules ObeyMe applies. Agents, approvals, the kill switch and receipts work the same in every country.
    const packSel = select("rulesPack", (R().choices || []).map((c) => [c.id, c.label]), s.rulesPack || R().id);
    const countryCard = CAN.manage && (R().choices || []).length ? h("div", { class: "card" }, h("h2", { text: "Country rules" }),
      h("p", { class: "sub", text: "ObeyMe controls AI agents the same way everywhere. This choice sets which country data must stay in, who authorises sending Level 2 data abroad, the money agents work in, and the rules the Readiness Check and the Data Residency Report point to. More countries are coming." }),
      h("div", { class: "f mt" }, field("Follow the rules of", packSel, "Changing this does not change your providers, agents or receipts. Every change is recorded as a signed receipt."),
        h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: async () => { try { await api("/api/settings", { method: "PUT", body: { rulesPack: packSel.value } }); toast("Saved."); setTimeout(() => location.reload(), 600); } catch (e) { toast(e.message, true); } } }, "Save")))) : null;
    shell(h("div", {},
      countryCard,
      CAN.manage ? h("div", { class: "card" }, h("h2", { text: "Data protection and delegation" }), h("div", { class: "f mt" }, field("What to keep of prompts and answers", logging, "Fingerprints prove what was sent without keeping it. Sealed copies help investigations; auditors can read them."), field("Delegation between agents", deleg),
        field("Sensitive names", words, "One per line, with what it is: customer, company, project, person. ObeyMe treats these as sensitive (Level 2) and never lets them reach an AI abroad as they are. Agents set to mask send [CUSTOMER_1] instead, and put the real name back in the answer. The list is sealed."),
        field("Pictures and scanned files", unreadable, `ObeyMe cannot check these for ${R().identifiers}. As Level 3 they never leave ${R().country}. At the agent's level, a Level 1 agent may send them abroad: choose this only for agents that never see customer data.`),
        h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: async () => { await api("/api/settings", { method: "PUT", body: { logging: logging.value, delegation: deleg.value === "1", unreadable: unreadable.value,
          sensitiveWords: words.value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const m = /^([A-Za-z]{2,20})\s*:\s*(.+)$/.exec(l); return m ? { tag: m[1], term: m[2].trim() } : { tag: "name", term: l }; }) } }); toast("Saved."); } }, "Save")))) : null,
      members && members.requests.length ? h("div", { class: "card attention" }, h("h2", { text: "Waiting to join" }), h("p", { class: "sub", text: "These people used a company key to ask to join. Accepted people start as viewers; change their role below." }),
        h("div", { class: "rows" }, members.requests.map((q) => h("div", { class: "row" },
          h("div", { class: "grow" }, h("div", { class: "t", text: q.name }), h("div", { class: "m", text: `${q.email}, asked ${when(q.at)}, with the key ending ${q.keyEnds}` })),
          h("div", { class: "btns" },
            h("button", { class: "btn small", type: "button", onclick: async () => { try { await api(`/api/members/requests/${q.id}`, { method: "POST", body: { accept: true } }); toast(`${q.name} can now sign in.`); render(); } catch (e) { toast(e.message, true); } } }, "Accept"),
            h("button", { class: "btn small ghost", type: "button", onclick: async () => { if (!confirm(`Decline ${q.name}'s request?`)) return; try { await api(`/api/members/requests/${q.id}`, { method: "POST", body: { accept: false } }); toast("Declined."); render(); } catch (e) { toast(e.message, true); } } }, "Decline")))))) : null,
      company ? companyCard(company) : null,
      members ? h("div", { class: "card" }, h("h2", { text: "People" }), h("p", { class: "sub", text: "Everyone signs in with two-step login." }),
        h("div", { class: "scroll" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", { text: "Name" }), h("th", { text: "Role" }), h("th", { text: "Two-step" }), h("th", { text: "Last sign-in" }), h("th"))),
          h("tbody", {}, members.members.map((m) => h("tr", {}, h("td", {}, h("b", { text: m.name }), h("div", { class: "small muted", text: m.company ? `${m.email}, company login` : m.email })), h("td", { text: m.role }), h("td", { text: m.twoStep ? "On" : "Not yet" }), h("td", { text: m.lastLoginAt ? when(m.lastLoginAt) : "Never" }),
            h("td", {}, m.id !== ME.id ? h("div", { class: "btns" },
              m.password ? h("button", { class: "btn small ghost", type: "button", onclick: async () => { try { const r = await api(`/api/members/${m.id}/reset`, { method: "POST", body: {} }); drawer(h("h2", { text: `Password reset link for ${m.name}` }), copyBox("Reset link", location.origin + r.link, ""), h("p", { class: "small muted", text: r.note })); } catch (e) { toast(e.message, true); } } }, "Reset password") : null,
              h("button", { class: `btn small ${m.disabled ? "" : "danger"}`, type: "button", onclick: async () => { try { await api(`/api/members/${m.id}`, { method: "PATCH", body: { disabled: !m.disabled } }); render(); } catch (e) { toast(e.message, true); } } }, m.disabled ? "Restore access" : "Remove access")) : null)))))),
        members.invites.length ? h("p", { class: "small muted mt", text: `Waiting to join: ${members.invites.map((i) => `${i.email} (${i.role})`).join(", ")}` }) : null,
        h("h3", { class: "mt", text: "Invite someone" }), h("div", { class: "mt" }, inviteForm), inviteOut) : null,
      h("div", { class: "card" }, h("h2", { text: "Keys" }), h("dl", { class: "kv" }, s.shield.connected ? [h("dt", { text: "Lucent Shield" }), h("dd", { text: `Security events go to ${s.shield.target}, where Detective opens incidents for key guessing and probing.` })] : null,
        h("dt", { text: "Master key" }), h("dd", { text: s.keyFromEnv ? "Set by your operators (OBEYME_DATA_KEY)." : "A file on this server. Setting OBEYME_DATA_KEY keeps it apart from the data." }))),
      backupsCard,
      aboutCard(),
      ssoCard,
      await passkeyCard(),
      h("div", { class: "card" }, h("h2", { text: "Your account" }), h("p", { class: "sub", text: `${ME.name}, ${ME.email}, ${ME.role}.${ME.company ? " You sign in with your company login." : ""} Two-step login is on.` }),
        ME.password ? [h("h3", { text: "Change your password" }), h("div", { class: "mt" }, pwForm)] : null, h("div", { class: "btns mt" }, h("button", { class: "btn ghost", type: "button", onclick: async () => { await api("/api/logout", { method: "POST", body: {} }); boot(); } }, "Sign out")))),
    "Settings", "Country rules, people, what is kept, and connected products.");
  }

  async function companySignInCard() {
    const r = await api("/api/sso/config");
    const c = r.config || {};
    const f = h("form", { class: "f mt" },
      field("Button text", input("label", { value: c.label || "", placeholder: "Microsoft, Google, Okta..." }), "Shown as \"Sign in with ...\" on the sign-in page."),
      field("Issuer address", input("issuer", { required: true, value: c.issuer || "", placeholder: "https://login.microsoftonline.com/<tenant id>/v2.0", autocomplete: "off" }), "From your company login's app registration. Google: https://accounts.google.com"),
      h("div", { class: "two" },
        field("Client id", input("clientId", { required: true, value: c.clientId || "", autocomplete: "off" })),
        field("Client secret", input("clientSecret", { type: "password", autocomplete: "new-password", placeholder: c.hasSecret ? "Saved. Leave empty to keep it" : "" }), "Sealed on this server and never shown again.")),
      field("Allowed email domains", input("domains", { required: true, value: (c.domains || []).join(", "), placeholder: "yourbank.ng" }), "Only people with these email addresses can come in."),
      field("New people", select("autoJoin", [["", "Only invited people and members"], ["viewer", "Anyone from these domains, as viewer"], ["approver", "Anyone from these domains, as approver"], ["auditor", "Anyone from these domains, as auditor"]], c.autoJoin || "")),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "trustMfa", checked: !!c.trustMfa }), " Trust the company's two-step login (skip ObeyMe's code when the company login says it checked a second factor)"),
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "ssoOnly", checked: !!c.ssoOnly }), " Require company sign-in (passwords stop working, except for owners, so you are never locked out)"),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "submit" }, r.enabled ? "Save" : "Turn on company sign-in"),
        h("button", { class: "btn ghost", type: "button", onclick: async (e) => { const b = e.target; b.disabled = true; try { const t = await api("/api/sso/test", { method: "POST", body: { issuer: f.issuer.value } }); toast(t.ok ? `Reached ${t.authorization}. The settings and keys are readable.` : t.error, !t.ok); } catch (x) { toast(x.message, true); } finally { b.disabled = false; } } }, "Test the connection"),
        r.enabled ? h("button", { class: "btn danger", type: "button", onclick: async () => { if (!confirm("Turn off company sign-in? People use their ObeyMe password again, and people who joined with the company login cannot sign in until it is back.")) return; await api("/api/sso/config", { method: "DELETE" }); STATE.sso = { enabled: false }; toast("Company sign-in is off."); render(); } }, "Turn off") : null));
    submitter(f, async (d) => {
      const body = { ...d, trustMfa: !!d.trustMfa, ssoOnly: !!d.ssoOnly };
      const n = await api("/api/sso/config", { method: "PUT", body });
      STATE.sso = { enabled: true, label: n.config.label };
      toast("Company sign-in saved. Try it in a private window before requiring it."); render();
    });
    return h("div", { class: "card" }, h("h2", { text: "Company sign-in" }),
      h("p", { class: "sub", text: "Staff sign in with the login they already use: Microsoft Entra ID, Google Workspace, Okta, Keycloak or any OpenID Connect provider. When someone leaves, removing them there stops them here at their next sign-in (a session lasts at most 12 hours; remove their access here to stop them at once)." }),
      copyBox("Redirect address to register", r.redirectUri, "Add this in your company login's app registration (Web platform)."),
      r.enabled ? h("p", { class: "small muted mt", text: `On since ${new Date(c.at).toLocaleString()}, set by ${c.by}.` }) : null, f);
  }

  function aboutCard() {
    const f = STATE.installation;
    return h("div", { class: "card" }, h("h2", { text: "About this installation" }), h("dl", { class: "kv" },
      h("dt", { text: "Runs" }), h("dd", { text: `${f.text}${f.place ? `: ${f.place}` : ""}` }),
      h("dt", { text: "Highest data level" }), h("dd", { text: `Level ${f.maxLevel}${f.location === "outside" && f.authorisationRef ? ` (authorisation ${f.authorisationRef})` : ""}` }),
      f.demo ? [h("dt", { text: "Demonstration" }), h("dd", { text: "Yes: made-up data only" })] : null,
      h("dt", { text: "Version" }), h("dd", { text: `ObeyMe ${STATE.version}` })));
  }

  // ---------- routing ----------
  const VIEWS = { overview, ask: askView, location: locationView, agents: agentsView, api: apiView, approvals: approvalsView, providers: providersView, tools: toolsView, vault: vaultView, receipts: receiptsView, readiness: readinessView, residency: residencyView, settings: settingsView };
  async function render() {
    try {
      if (VIEW !== "overview") { const o = await api("/api/overview"); KILL = o.kill; PENDING = o.pending; LIC = o.licence; }
      await VIEWS[VIEW]();
    } catch (e) { if (ME) toast(e.message, true); }
  }
  window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (VIEWS[v]) { VIEW = v; render(); window.scrollTo(0, 0); } });

  async function boot() {
    const inv = location.hash.match(/^#invite=([A-Za-z0-9_-]+)$/);
    const s = await api("/api/state");
    STATE = s;
    // A phone that scanned the face-check QR code: it only does the check, then sends the person back to their computer.
    const hum = location.hash.match(/^#human=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
    if (hum) return window.HumanCheck.phonePage(hum[1], hum[2]);
    if (s.setup) return inv ? joinPage(inv[1]) : setupPage();
    const rst = location.hash.match(/^#reset=([A-Za-z0-9_-]+)$/);
    let waiting = null; try { waiting = localStorage.getItem("om_join"); } catch {}
    if (!s.user) return inv ? joinPage(inv[1]) : rst ? resetPage(rst[1]) : waiting ? waitingPage(waiting, "") : loginPage();
    if (s.twoStepNeeded) return s.user.twoStep ? codePage() : twoStepPage();
    const me = await api("/api/me");
    ME = me.user; CAN = me.can; JOINS = me.joinRequests || 0;
    if (ME.role === "owner" && !s.company) return companySetupPage();
    const v = location.hash.slice(1);
    VIEW = VIEWS[v] ? v : "overview";
    render();
  }
  boot();
})();
