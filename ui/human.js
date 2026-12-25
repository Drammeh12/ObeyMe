// The live face check before an account is opened (see src/human.ts).
// The face model runs here, in the browser. No picture or video is sent anywhere: only how far the head
// turned, how open the mouth was and how big the smile was, with the times.
(() => {
  "use strict";
  const svgNS = "http://www.w3.org/2000/svg";
  const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") e.textContent = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
    return e;
  };
  const post = async (path, body) => {
    const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || `Request failed (${r.status})`); e.code = d.code; throw e; }
    return d;
  };
  const icon = (kind) => {
    const s = document.createElementNS(svgNS, "svg"); s.setAttribute("viewBox", "0 0 48 48"); s.setAttribute("class", `hc-icon ${kind}`); s.setAttribute("aria-hidden", "true");
    const c = document.createElementNS(svgNS, "circle"); c.setAttribute("cx", "24"); c.setAttribute("cy", "24"); c.setAttribute("r", "22");
    const p = document.createElementNS(svgNS, "path"); p.setAttribute("d", kind === "ok" ? "m14 25 7 7 13-15" : kind === "bad" ? "m17 17 14 14m0-14L17 31" : "M24 13v13m0 8v1");
    s.append(c, p); return s;
  };
  function qr(text) {
    const m = globalThis.lucentQR.matrix(text), n = m.length + 8;
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${n} ${n}`); svg.setAttribute("class", "qr"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "QR code to do the face check on your phone");
    const bg = document.createElementNS(svgNS, "rect"); bg.setAttribute("width", n); bg.setAttribute("height", n); bg.setAttribute("fill", "#fff"); svg.append(bg);
    let d = ""; m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
    const p = document.createElementNS(svgNS, "path"); p.setAttribute("d", d); p.setAttribute("fill", "#000"); svg.append(p);
    return svg;
  }

  // ---------- the overlay ----------
  let layer = null;
  // Every new screen ends any camera loop still running for the old one.
  let gen = 0;
  const STOPPED = () => Object.assign(new Error("stopped"), { code: "stopped" });
  function open() { close(); layer = h("div", { class: "hc-layer", role: "dialog", "aria-modal": "true", "aria-label": "Face check" }); document.body.append(layer); return layer; }
  function close() { gen++; if (layer) { layer.remove(); layer = null; } }
  function screen(...kids) { gen++; if (!layer) open(); const card = h("div", { class: "hc-card" }, ...kids); layer.replaceChildren(card); const f = card.querySelector("button"); if (f) f.focus(); return card; }
  const privacy = () => h("p", { class: "hc-note", text: "Your camera is used only in this browser. No photo or video leaves your device, and nothing about your face is kept: ObeyMe records only that the check was passed." });

  // ---------- the face model and measurements ----------
  let faceapi = null;
  async function model() {
    if (faceapi) return faceapi;
    const f = await import("/face/face-api.esm.js");
    await Promise.all([f.nets.tinyFaceDetector.loadFromUri("/face"), f.nets.faceLandmark68Net.loadFromUri("/face"), f.nets.faceExpressionNet.loadFromUri("/face")]);
    faceapi = f; return f;
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // Head turn: where the nose sits between the outer eye corners. Positive when the person turns to their own left.
  const yaw = (p) => { const l = p[36], r = p[45], n = p[30]; const w = r.x - l.x; return w > 0 ? (n.x - (l.x + r.x) / 2) / w : 0; };
  // How open the mouth is: the three gaps between the inner lips, over the width of the mouth.
  const mouth = (p) => { const gap = (a, b) => dist(p[a], p[b]); return (gap(61, 67) + gap(62, 66) + gap(63, 65)) / (3 * (gap(60, 64) || 1)); };
  const RULES = {
    left: { measure: (d) => yaw(d.landmarks.positions), neutral: (v) => v < 0.1, done: (v) => v > 0.25, best: Math.max },
    right: { measure: (d) => yaw(d.landmarks.positions), neutral: (v) => v > -0.1, done: (v) => v < -0.25, best: Math.min },
    mouth: { measure: (d) => mouth(d.landmarks.positions), neutral: (v) => v < 0.15, done: (v) => v > 0.4, best: Math.max, reopen: true, back: (v, n) => v < n + 0.1 },
    smile: { measure: (d) => d.expressions.happy, neutral: (v) => v < 0.4, done: (v) => v > 0.75, best: Math.max },
  };

  /** Runs the challenges on the camera. Resolves with the evidence; rejects if the camera fails. */
  async function runCamera(challenges, mount) {
    const my = gen;
    const video = h("video", { class: "hc-video", autoplay: true, muted: true, playsinline: true });
    const say = h("p", { class: "hc-say", "aria-live": "polite", text: "Starting the camera…" });
    const hint = h("p", { class: "hc-hint", text: "" });
    const dots = h("ol", { class: "hc-dots" }, challenges.map((c) => h("li", { text: c.text })));
    mount.replaceChildren(h("div", { class: "hc-frame" }, video, h("div", { class: "hc-oval" })), say, hint, dots);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false }); }
    catch { throw Object.assign(new Error("We could not use your camera. Allow camera access for this site, or use your phone instead."), { code: "camera" }); }
    if (gen !== my) { stream.getTracks().forEach((t) => t.stop()); throw STOPPED(); }
    video.srcObject = stream;
    await new Promise((res) => (video.readyState >= 2 ? res() : video.addEventListener("loadeddata", res, { once: true })));
    say.textContent = "Loading the face check…";
    let f;
    try { f = await model(); } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; }
    const opts = new f.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 });
    const ev = { steps: [], frames: 0, faceFrames: 0, multiFaces: 0 };
    const deadline = Date.now() + 120_000;
    try {
      for (let i = 0; i < challenges.length; i++) {
        const c = challenges[i], rule = RULES[c.id];
        dots.children[i].className = "on";
        let phase = "neutral", calm = 0, calmSum = 0, startedAt = 0, neutral = 0, best = null, hits = 0, closed = false;
        say.textContent = "Look straight at the camera";
        for (;;) {
          if (gen !== my) throw STOPPED();
          if (Date.now() > deadline) throw Object.assign(new Error("The check took too long. Try again."), { code: "slow" });
          const found = await f.detectAllFaces(video, opts).withFaceLandmarks().withFaceExpressions();
          ev.frames++;
          if (found.length > 1) { ev.multiFaces++; hint.textContent = "Only one face, please."; continue; }
          if (!found.length) { hint.textContent = "We can't see your face. Move into the circle, with light on your face."; continue; }
          ev.faceFrames++; hint.textContent = "";
          const v = rule.measure(found[0]);
          if (phase === "neutral") {
            if (rule.neutral(v)) { calm++; calmSum += v; } else { calm = 0; calmSum = 0; }
            if (calm >= 3) { phase = "act"; neutral = calmSum / calm; startedAt = Date.now(); best = v; say.textContent = c.text; }
            continue;
          }
          best = rule.best(best, v);
          if (rule.reopen) {
            if (!closed && rule.done(v, neutral)) { hits++; if (hits >= 1) closed = true; continue; }
            if (closed && rule.back(v, neutral) && Date.now() - startedAt >= 450) break;
            continue;
          }
          if (rule.done(v, neutral)) { hits++; if (hits >= 2 && Date.now() - startedAt >= 450) break; } else hits = 0;
        }
        ev.steps.push({ challenge: c.id, startedAt, doneAt: Date.now(), value: best, neutral });
        dots.children[i].className = "done";
        say.textContent = i + 1 < challenges.length ? "Good" : "Checking…";
      }
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
    return ev;
  }

  // Sends the measurements; on a near miss the person can try again on the same check.
  async function attempt(ck, cred, mount) {
    for (;;) {
      const ev = await runCamera(ck.challenges, mount);
      const r = await post("/api/human/result", { id: ck.id, ...cred, evidence: ev });
      if (r.passed) return true;
      if (r.status === "failed") throw Object.assign(new Error(r.reason), { code: "failed" });
      await new Promise((res) => {
        mount.replaceChildren(icon("warn"), h("p", { class: "hc-say", text: "Almost. Let's try that again." }), h("p", { class: "hc-hint", text: r.reason }), h("div", { class: "hc-btns" }, h("button", { class: "btn", type: "button", onclick: res }, "Try again")));
      });
    }
  }

  function congratulations(text, button, onclick) {
    screen(icon("ok"), h("h2", { text: "Congratulations, you're verified" }), h("p", { class: "hc-lead", text }), button ? h("div", { class: "hc-btns" }, h("button", { class: "btn wide", type: "button", onclick }, button)) : null);
  }

  /** On the computer: consent, then this camera or the phone. Resolves with what sign-up sends. */
  function ensure() {
    return new Promise((resolve, reject) => {
      let ck = null, polling = null;
      const stop = () => { if (polling) { clearInterval(polling); polling = null; } };
      const cancel = () => { stop(); close(); reject(Object.assign(new Error("The face check was cancelled."), { code: "cancelled" })); };
      const done = () => { stop(); congratulations("You're a real person. Let's finish creating your account.", "Continue", () => { close(); resolve({ humanId: ck.id, humanSecret: ck.secret }); }); };
      const fail = (e) => { stop(); screen(icon("bad"), h("h2", { text: "The check did not go through" }), h("p", { class: "hc-lead", text: e.message }), h("div", { class: "hc-btns" }, h("button", { class: "btn", type: "button", onclick: () => { ck = null; first(); } }, "Start again"), h("button", { class: "btn ghost", type: "button", onclick: cancel }, "Cancel"))); };
      const fresh = async () => (ck ||= await post("/api/human/start", {}));
      const here = async () => {
        stop();
        const mount = h("div", { class: "hc-run" });
        screen(h("h2", { text: "Follow the instructions" }), mount, h("div", { class: "hc-btns" }, h("button", { class: "btn ghost small", type: "button", onclick: phone }, "Use my phone instead"), h("button", { class: "linklike", type: "button", onclick: cancel }, "Cancel")));
        try { await fresh(); await attempt(ck, { secret: ck.secret }, mount); done(); }
        catch (e) { if (e.code === "stopped") return; if (e.code === "camera") return phone(e.message); fail(e); }
      };
      const phone = async (why) => {
        try { await fresh(); } catch (e) { return fail(e); }
        const link = `${location.origin}/#human=${ck.id}.${ck.phoneCode}`;
        screen(h("h2", { text: "Use your phone" }), typeof why === "string" ? h("p", { class: "hc-hint", text: why }) : null,
          h("p", { class: "hc-lead", text: "Scan this code with your phone's camera. Do the check on your phone, and this page moves on by itself." }),
          h("div", { class: "hc-qr" }, qr(link)),
          h("p", { class: "hc-wait", "aria-live": "polite", text: "Waiting for your phone…" }),
          privacy(),
          h("div", { class: "hc-btns" }, h("button", { class: "btn ghost small", type: "button", onclick: here }, "Use this computer's camera"), h("button", { class: "linklike", type: "button", onclick: cancel }, "Cancel")));
        stop();
        polling = setInterval(async () => {
          try { const s = await post("/api/human/status", { id: ck.id, secret: ck.secret }); if (s.status === "passed") done(); else if (s.status === "failed") fail(new Error("The check on your phone did not go through.")); }
          catch (e) { if (e.code === "check_expired") fail(new Error("The check expired. Start again.")); }
        }, 2000);
      };
      const first = () => screen(icon("info"), h("h2", { text: "Quick check that you're a real person" }),
        h("p", { class: "hc-lead", text: "To keep bots and AI agents from opening accounts, we ask you to do three simple things in front of your camera, like turning your head or smiling. It takes about 20 seconds." }),
        privacy(),
        h("div", { class: "hc-btns col" }, h("button", { class: "btn wide", type: "button", onclick: here }, "Use this device's camera"), h("button", { class: "btn ghost wide", type: "button", onclick: () => phone() }, "Use my phone instead"), h("button", { class: "linklike", type: "button", onclick: cancel }, "Cancel")));
      open(); first();
    });
  }

  /** On the phone, from the QR link. */
  async function phonePage(id, code) {
    open();
    let ck;
    try { ck = { id, ...(await post("/api/human/phone", { id, code })) }; }
    catch (e) { return screen(icon("bad"), h("h2", { text: "This link does not work" }), h("p", { class: "hc-lead", text: e.message })); }
    screen(icon("info"), h("h2", { text: "Quick check that you're a real person" }), h("p", { class: "hc-lead", text: "Do three simple things in front of your phone's front camera. It takes about 20 seconds." }), privacy(),
      h("div", { class: "hc-btns" }, h("button", { class: "btn wide", type: "button", onclick: async () => {
        const mount = h("div", { class: "hc-run" });
        screen(h("h2", { text: "Follow the instructions" }), mount);
        try { await attempt(ck, { code }, mount); history.replaceState(null, "", "/"); congratulations("All done. Go back to your computer to finish creating your account.", null); }
        catch (e) { if (e.code === "stopped") return; screen(icon("bad"), h("h2", { text: "The check did not go through" }), h("p", { class: "hc-lead", text: e.message }), h("p", { class: "hc-hint", text: "Start a new check on your computer." })); }
      } }, "Start")));
  }

  window.HumanCheck = { ensure, phonePage };
})();
