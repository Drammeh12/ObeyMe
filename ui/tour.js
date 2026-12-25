/*
 * ObeyMe's guided video: a presenter explains, the phone beside them shows
 * each step being done. Drawn in HTML and SVG, narrated by the browser's own
 * voice, captions always on. Open with ObeyMeTour.open(), or any element with
 * data-tour on the page.
 */
(function () {
  "use strict";

  function scenes() {
    const el = window.Guide.el;
    const bar = (title, right) => el("div", { class: "ls-bar" }, el("img", { src: "/icon.svg", alt: "" }), el("span", { text: title || "ObeyMe" }), right ? el("span", { class: "r", text: right }) : null);
    const body = (...kids) => el("div", { class: "ls-body" }, ...kids);
    const btn = (text, cls = "") => el("div", { class: `ls-btn ${cls}`, text });
    const field = (label) => { const v = el("div", { class: "ls-input" }); return { box: el("label", { class: "ls-field" }, el("span", { text: label }), v), v }; };
    const hidden = (n) => { n.classList.add("g-hide"); return n; };
    const row = (dot, title, meta, tag, tagCls) => el("div", { class: "ls-row" }, el("span", { class: `ls-dot ${dot}` }), el("div", {}, el("div", { text: title }), meta ? el("div", { class: "m", text: meta }) : null), tag ? el("span", { class: `ls-tag e ${tagCls || ""}`, text: tag }) : null);
    const log = () => el("div", { class: "ls-log" });
    const line = (cls, text) => el("div", {}, el("span", { class: cls, text: { ok: "✓ ", bad: "✕ ", warn: "! ", run: "› " }[cls] || "· " }), text);

    return [
      {
        title: "Welcome",
        pose: "wave",
        say: "Hi, welcome to ObeyMe, by Bash Lucent. The most important company of the last decade built intelligence. The next one will govern it. ObeyMe is the one door every AI request and every AI agent in your organisation goes through. It keeps your AI inside your country's data rules, makes every agent obey what a person allowed, and records every decision as signed evidence. Let me show you.",
        async build(screen, api) {
          const hero = el("div", { class: "ls-hero" },
            el("img", { class: "wordmark", src: "/logo.png", alt: "ObeyMe" }),
            el("p", { text: "Sovereign AI control for organisations in any country" }),
            hidden(el("div", { class: "ls-toast", text: "Your data. Your AI. Your control." })));
          screen.append(hero);
          await api.wait(1500);
          await api.reveal(hero.lastChild);
        },
      },
      {
        title: "Create your account",
        pose: "point",
        say: "Getting started is simple. On the sign-in page, tap Create an account, and enter your name, your email and a password. Turn on two-step login with your phone. Passwords found in data breaches are refused, so choose your own. Then add your company: its name and business email. ObeyMe gives you two company keys, shown only once, each usable by just one person.",
        async build(screen, api) {
          const name = field("Your name"), email = field("Your email"), pw = field("Password");
          const go = btn("Create account");
          screen.append(bar("Create your account"), body(name.box, email.box, pw.box, go));
          await api.wait(600);
          await api.type(name.v, "Amaka Obi", 55);
          await api.type(email.v, "amaka@kolabank.ng", 40);
          await api.type(pw.v, "••••••••••••", 40);
          await api.tap(go);
          await api.wait(500);
          const co = field("Company name"), mail = field("Company email");
          const add = btn("Add the company");
          for (const n of [...screen.children]) if (!n.classList.contains("g-tap")) n.remove();
          screen.append(bar("Add your company"), body(el("div", { class: "ls-p", text: "You're in. Now add your company, so you can invite your team." }), co.box, mail.box, add));
          await api.wait(500);
          await api.type(co.v, "Kola Bank", 60);
          await api.type(mail.v, "info@kolabank.ng", 40);
          await api.tap(add);
          const keys = hidden(el("div", { class: "ls-modal" }, el("b", { text: "Save your company keys" }), el("span", { text: "Each works once. Shown only now:" }), el("div", { class: "ls-mono", text: "OBEY-7KQ2M-…-HX4TP" }), el("div", { class: "ls-mono", text: "OBEY-N3VD8-…-2RWCA" })));
          screen.querySelector(".ls-body").append(keys);
          await api.reveal(keys);
        },
      },
      {
        title: "Bring your team in",
        pose: "point",
        say: "To bring a colleague in, invite them. ObeyMe gives you a link and a six-digit code, with a message ready to send. They open the link, or tap Join your company on the sign-in page, enter their work email and the code, choose a password, and they are in, with the role you chose. Five wrong codes cancel the invitation. Staff with a company key can ask to join instead, and you accept or decline.",
        async build(screen, api) {
          const email = field("Work email"), code = field("Invitation code");
          const go = btn("Join");
          const tabs = el("div", { class: "ls-row" }, el("span", { class: "ls-dot g" }), el("div", {}, el("div", { text: "Join your company" }), el("div", { class: "m", text: "Sign in or Join your company" })));
          screen.append(bar("Join Kola Bank"), body(tabs, email.box, code.box, go));
          await api.wait(700);
          await api.type(email.v, "bisi@kolabank.ng", 45);
          await api.type(code.v, "482917", 110);
          await api.tap(go);
          const ok = hidden(el("div", { class: "ls-toast", text: "Welcome, Bisi. You joined as an approver." }));
          screen.querySelector(".ls-body").append(ok);
          await api.reveal(ok);
        },
      },
      {
        title: "Your country's data levels",
        pose: "think",
        say: "Data is sorted into four levels. Level one is open. Level two may go abroad only with written approval. Level three must stay in the company's country, and Level four is the most sensitive. In Nigeria, NITDA's cloud policy sets these levels, and ObeyMe knows them. and treats BVNs, NINs, account and card numbers as Level three.",
        async build(screen, api) {
          const levels = [
            ["g", "Level 1: open", "May be processed anywhere"],
            ["c", "Level 2: sensitive", "Abroad only with NITDA's authorisation"],
            ["a", "Level 3: highly sensitive", "Stored in Nigeria. BVN, NIN, accounts"],
            ["r", "Level 4: classified", "Hosted and processed in Nigeria"],
          ].map(([d, t, m]) => hidden(row(d, t, m)));
          screen.append(bar("Data levels"), body(el("div", { class: "ls-h", text: "Where data may go" }), ...levels));
          for (const n of levels) { await api.wait(600); await api.reveal(n); }
        },
      },
      {
        title: "Register an agent",
        pose: "point",
        say: "Every AI agent gets a name, a responsible person, a data level and its own key. Here the bank registers its Loan Assistant, with Amaka from Credit responsible for it, at Level three. The key is shown once, and stored only as a fingerprint.",
        async build(screen, api) {
          const name = field("Name"), owner = field("Responsible person"), level = field("Data level");
          const go = btn("Register");
          screen.append(bar("Agents"), body(el("div", { class: "ls-h", text: "Register an agent" }), name.box, owner.box, level.box, go));
          await api.wait(600);
          await api.type(name.v, "Loan Assistant", 55);
          await api.type(owner.v, "Amaka Obi, Credit", 45);
          await api.type(level.v, "Level 3: highly sensitive", 30);
          await api.tap(go);
          const key = hidden(el("div", { class: "ls-modal" }, el("b", { text: "Loan Assistant is registered" }), el("span", { text: "Agent key, shown only once:" }), el("div", { class: "ls-mono", text: "om_agent_7fQk2…" })));
          screen.querySelector(".ls-body").append(key);
          await api.reveal(key);
        },
      },
      {
        title: "One unified API",
        pose: "point",
        say: "Apps talk to ObeyMe exactly as they talk to OpenAI. The developer changes two things: the address, to your ObeyMe, and the key, to the agent's key. Every model you allow sits behind that one address, and the API page has the code ready to copy.",
        async build(screen, api) {
          const code = el("div", { class: "ls-log" });
          screen.append(bar("API"), body(el("div", { class: "ls-h", text: "Your API address" }), el("div", { class: "ls-mono", text: "https://ai.kolabank.ng/v1" }), el("div", { class: "ls-p", text: "Python" }), code));
          await api.wait(700);
          for (const t of ["client = OpenAI(", '  base_url="https://ai.kolabank.ng/v1",', '  api_key=OBEYME_AGENT_KEY)', "", 'client.chat.completions.create(', '  model="assistant", ...)']) {
            code.append(el("div", { text: t || " " }));
            await api.wait(380);
          }
        },
      },
      {
        title: "Data stays where it must",
        pose: "point",
        say: "Now a staff member asks the assistant about a customer, and the message contains a BVN. ObeyMe sees it, raises the request to Level three, and refuses to send it to the foreign model. It goes to the model running in Nigeria instead. Nothing left the country.",
        async build(screen, api) {
          const l = log();
          screen.append(bar("Live requests"), body(el("div", { class: "ls-h", text: "Loan Assistant" }), el("div", { class: "ls-mono", text: "Check BVN 22145678901 for…" }), l));
          await api.wait(700);
          for (const [c, t] of [["run", "BVN found: Level 3"], ["bad", "Foreign model: may not receive Level 3"], ["ok", "Local model, Lagos: allowed"], ["ok", "Answered in Nigeria"], ["ok", "Receipt rcp_91c… signed"]]) {
            l.append(line(c, t));
            await api.wait(650);
          }
        },
      },
      {
        title: "Ask ObeyMe",
        pose: "point",
        say: "Staff can also chat with AI right inside ObeyMe, the way they would with ChatGPT or Gemini. They choose the agent they work as, ask a question, and even attach a document. ObeyMe reads every word first, so the same rules apply: the answer says which AI answered and where it ran.",
        async build(screen, api) {
          const q = el("div", { class: "ls-mono" });
          const l = log();
          screen.append(bar("Ask ObeyMe", "Loan Assistant"), body(el("div", { class: "ls-p", text: "Message your AI" }), q, l));
          await api.wait(600);
          await api.type(q, "Summarise our new loan policy in 3 points", 40);
          await api.wait(400);
          for (const [c, t] of [["run", "Level 1: open data"], ["ok", "Answered by Groq, outside Nigeria"], ["ok", "1. Faster approval  2. Lower rates  3. New checks"]]) {
            l.append(line(c, t));
            await api.wait(650);
          }
        },
      },
      {
        title: "Masking",
        pose: "think",
        say: "Sometimes the best AI is abroad, but the question mentions a customer. With masking, ObeyMe swaps the customer's name, BVN and account for placeholders like CUSTOMER one before the question leaves. The AI abroad does the work without knowing who the customer is. When the answer comes back, ObeyMe puts the real details back in.",
        async build(screen, api) {
          const l = log();
          screen.append(bar("Masking"), body(el("div", { class: "ls-h", text: "What staff typed" }), el("div", { class: "ls-mono", text: "Draft a reminder to Ade Stores, account 0123456789" }), l));
          await api.wait(700);
          for (const [c, t] of [["run", "Sent abroad: Draft a reminder to [CUSTOMER_1], account [ACCOUNT_1]"], ["ok", "AI abroad answered with [CUSTOMER_1]"], ["ok", "Shown to staff: Dear Ade Stores…"], ["ok", "The real name never left Nigeria"]]) {
            l.append(line(c, t));
            await api.wait(700);
          }
        },
      },
      {
        title: "The Vault",
        pose: "point",
        say: "The Vault goes further, for all your software, not just AI. Your CRM or support desk may run abroad. Send data to it through the Vault, and every BVN, phone, email and name becomes a token that looks the same, so the software still works. The real details stay sealed in Nigeria. Only systems you trust can turn a token back, and each time, a receipt is signed.",
        async build(screen, api) {
          const l = log();
          screen.append(bar("Vault", "CRM abroad"), body(el("div", { class: "ls-h", text: "New customer for the CRM" }), el("div", { class: "ls-mono", text: "Chiamaka Eze · BVN 22987654321 · 0803 123 4567" }), l));
          await api.wait(700);
          for (const [c, t] of [["run", "Swapping customer details for tokens"], ["ok", "CRM receives: NAME-K7Q2M9XA · BVN 99412873560 · 0990 418 2273"], ["ok", "Real details sealed in Nigeria"], ["ok", "Receipt signed"]]) {
            l.append(line(c, t));
            await api.wait(700);
          }
          const t = hidden(el("div", { class: "ls-toast", text: "Use any software. Keep your customers' data at home." }));
          screen.querySelector(".ls-body").append(t);
          await api.reveal(t);
        },
      },
      {
        title: "Maker-checker for agents",
        pose: "think",
        say: "Agents can also act, like moving money. Banks already work with maker-checker, so ObeyMe does too. The Loan Assistant asks to pay two and a half million naira. That is above what it may do alone, so it waits for a person. Amaka is responsible for the agent, so she cannot approve it. Another approver does.",
        async build(screen, api) {
          const approve = btn("Approve");
          const wait = row("a", "Pay ₦2,500,000 to supplier", "Loan Assistant · needs 1 approval", "Waiting", "a");
          screen.append(bar("Approvals", "1 waiting"), body(el("div", { class: "ls-h", text: "Waiting for a person" }), wait, el("div", { class: "ls-p", text: "Amaka is responsible for this agent, so she cannot approve it." }), approve));
          await api.wait(1200);
          await api.tap(approve);
          const tag = wait.querySelector(".ls-tag");
          tag.textContent = "Done"; tag.className = "ls-tag e g";
          wait.querySelector(".ls-dot").className = "ls-dot g";
          const ok = hidden(el("div", { class: "ls-toast", text: "Approved by Bisi. Payment tool ran. Receipt signed." }));
          screen.querySelector(".ls-body").append(ok);
          await api.reveal(ok);
        },
      },
      {
        title: "Revoke, or stop everything",
        pose: "point",
        say: "If an agent misbehaves, one tap revokes it. Its key stops working at once, the authority it passed on ends, and its waiting actions are cancelled. In an emergency, Stop all AI refuses every request and every action in the organisation until you allow it again.",
        async build(screen, api) {
          const revoke = btn("Revoke", "red");
          const stop = btn("Stop all AI", "red");
          const agent = row("g", "Loan Assistant", "Level 3 · key …2fQk", "Active", "g");
          screen.append(bar("Agents"), body(agent, revoke, el("div", { class: "ls-p", text: "Emergency" }), stop));
          await api.wait(900);
          await api.tap(revoke);
          agent.querySelector(".ls-tag").textContent = "Revoked"; agent.querySelector(".ls-tag").className = "ls-tag e r"; agent.querySelector(".ls-dot").className = "ls-dot r";
          await api.wait(700);
          await api.tap(stop);
          const t = hidden(el("div", { class: "ls-toast r", text: "All AI activity is stopped." }));
          screen.querySelector(".ls-body").append(t);
          await api.reveal(t);
        },
      },
      {
        title: "Signed receipts",
        pose: "cheer",
        say: "Every decision gets a Sovereignty Receipt: which data level, where it was processed, which rule allowed it, and who authorised it. Receipts cannot be edited, and each one is signed. An auditor can check them on their own computer. That is evidence you can show a regulator.",
        async build(screen, api) {
          const l = log();
          screen.append(bar("Receipts"), body(row("g", "Allowed · Level 3", "Local model, Lagos"), row("r", "Refused · Level 3", "Foreign model"), row("a", "Approved · ₦2.5m", "Bisi"), l));
          await api.wait(900);
          for (const [c, t] of [["run", "verify-receipts obeyme-receipts.json"], ["ok", "1,284 receipts checked"], ["ok", "Unchanged, in order, signed"]]) {
            l.append(line(c, t));
            await api.wait(650);
          }
        },
      },
      {
        title: "Shielded by Lucent Shield",
        pose: "think",
        say: "ObeyMe itself is protected by Lucent Shield on Bash Cloud. Passwords found in data breaches are refused. If someone attacks ObeyMe, the first and second attempts get a warning. The third locks their browser out, switches their account off and signs them out everywhere, or pauses the agent whose key was used, with a signed receipt. Attack tools and bots are locked out at once, and pasting attack code into a field is refused. An owner or admin can restore a person or resume an agent.",
        async build(screen, api) {
          const items = ["⚠ Attack 1 and 2: a warning", "⛔ Attack 3: browser and account locked out", "⏸ Agent key used in an attack: agent paused", "🧾 A signed receipt for every lock-out", "🔑 Leaked passwords refused"].map((t) => hidden(el("div", { class: "ls-p", text: t })));
          screen.append(bar("Security"), body(...items));
          for (const i of items) { await api.wait(250); await api.reveal(i); }
        },
      },
      {
        title: "Built for any country",
        pose: "wave",
        say: "ObeyMe runs on your own servers or in a data centre in your country, with no outside services unless you add them. Each country's rules come as a pack: Nigeria's is built in, and a general pack works anywhere. It changes when the rules change. It is made by Bash Lucent. Thank you for watching.",
        async build(screen, api) {
          const hero = el("div", { class: "ls-hero" },
            el("img", { class: "wordmark", src: "/logo.png", alt: "ObeyMe" }),
            el("p", { text: "A Bash Lucent product" }),
            hidden(el("div", { class: "ls-toast", text: "Country rules: Nigeria built in, any country" })));
          screen.append(hero);
          await api.wait(1200);
          await api.reveal(hero.lastChild);
        },
      },
    ];
  }

  function open(opts) {
    if (!window.Guide) return null;
    return window.Guide.open({
      title: "How ObeyMe works",
      scenes: scenes(),
      logo: "/icon.svg",
      logoBare: true,
      chestText: "ObeyMe",
      chestSub: "Sovereign AI control",
      hoodie: "#163f8c",
      hoodieDark: "#0a1730",
      lang: "en-GB",
      looks: {
        female: { hairStyle: "puffs", band: "#6aa6ff", skin: "#8a5233", skinDark: "#6f3f24" },
        male: { glasses: true, skin: "#7a4a2a", skinDark: "#5f3720" },
      },
      onClose: opts && opts.onClose,
    });
  }

  window.ObeyMeTour = { open };
  // Any button or link marked data-tour opens the video.
  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target.closest("[data-tour]") : null;
    if (t) { e.preventDefault(); open(); }
  });
})();
