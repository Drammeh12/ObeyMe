// The live face check before a hosted account is opened: random challenges, measurements only, used once.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, client } from "./helpers.ts";
import { judge } from "../src/human.ts";

const cleanup: (() => unknown)[] = [];
after(async () => { for (const f of cleanup) await f(); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Measurements a person doing the challenges would produce, spread over the time since the check began.
function evidence(challenges: { id: string }[], from: number, to: number) {
  const span = (to - from) / challenges.length;
  const good: Record<string, [number, number]> = { left: [0.02, 0.34], right: [-0.01, -0.33], mouth: [0.05, 0.5], smile: [0.05, 0.93] };
  return {
    frames: 60, faceFrames: 58, multiFaces: 0,
    steps: challenges.map((c, i) => ({ challenge: c.id, startedAt: Math.round(from + i * span + 100), doneAt: Math.round(from + (i + 1) * span - 50), neutral: good[c.id][0], value: good[c.id][1] })),
  };
}

test("human check: judged on order, timing and movement", () => {
  const ch = ["left", "mouth", "smile"] as any;
  const t0 = 1_000_000, now = t0 + 9_000;
  assert.equal(judge(ch, evidence(ch.map((id: string) => ({ id })), t0, now) as any, t0, now), null);
  const wrongOrder = evidence([{ id: "mouth" }, { id: "left" }, { id: "smile" }], t0, now);
  assert.match(judge(ch, wrongOrder as any, t0, now)!, /wrong order/);
  const fast = evidence(ch.map((id: string) => ({ id })), t0, t0 + 1_200);
  assert.ok(judge(ch, fast as any, t0, t0 + 1_200));
  const photo = evidence(ch.map((id: string) => ({ id })), t0, now); photo.steps[0].value = 0.03; // the head never turned
  assert.match(judge(ch, photo as any, t0, now)!, /head turn/);
  const empty = evidence(ch.map((id: string) => ({ id })), t0, now); empty.faceFrames = 10;
  assert.match(judge(ch, empty as any, t0, now)!, /face was not in view/);
});

test("human check: hosted sign-up needs a passed check, used once; the phone gets its own code", async () => {
  const om = await startObeyMe({ OBEYME_HOSTED: "1", OBEYME_HUMAN_CHECK: "1" });
  cleanup.push(() => om.stop());
  const c = client(om.base);
  assert.equal((await c.call("/api/state")).data.humanCheck, true);
  const body = { email: "zainab@example.com", name: "Zainab", password: "Zainab-Long-Password-1" };
  let r = await c.call("/api/setup", "POST", body);
  assert.equal(r.status, 400);
  assert.equal(r.data.code, "human_check_needed");

  const ck = (await c.call("/api/human/start", "POST", {})).data;
  assert.equal(ck.challenges.length, 3);
  assert.ok(ck.challenges.some((x: any) => x.id === "left" || x.id === "right"), "always at least one head turn");

  // The phone: its code opens the challenges, a wrong code does not, and it never sees the computer's secret.
  const phone = client(om.base);
  assert.equal((await phone.call("/api/human/phone", "POST", { id: ck.id, code: "wrong" })).status, 403);
  const ph = (await phone.call("/api/human/phone", "POST", { id: ck.id, code: ck.phoneCode })).data;
  assert.deepEqual(ph.challenges.map((x: any) => x.id), ck.challenges.map((x: any) => x.id));
  assert.ok(!("secret" in ph));
  assert.equal((await c.call("/api/human/status", "POST", { id: ck.id, secret: ck.secret })).data.status, "pending");

  // Too quick to be a person: refused, the check stays open.
  const started = Date.now();
  r = await phone.call("/api/human/result", "POST", { id: ck.id, code: ck.phoneCode, evidence: evidence(ck.challenges, started, started + 900) });
  assert.equal(r.data.passed, false);
  assert.equal(r.data.status, "pending");

  await wait(3_200);
  r = await phone.call("/api/human/result", "POST", { id: ck.id, code: ck.phoneCode, evidence: evidence(ck.challenges, started, Date.now()) });
  assert.equal(r.data.passed, true, JSON.stringify(r.data));
  const st = (await c.call("/api/human/status", "POST", { id: ck.id, secret: ck.secret })).data;
  assert.equal(st.status, "passed"); assert.equal(st.via, "phone");
  assert.equal((await c.call("/api/human/status", "POST", { id: ck.id, secret: "not-it" })).status, 403);

  // The phone's code cannot open the account; the computer's secret can, once.
  assert.equal((await c.call("/api/setup", "POST", { ...body, humanId: ck.id, humanSecret: ck.phoneCode })).status, 400);
  r = await c.call("/api/setup", "POST", { ...body, humanId: ck.id, humanSecret: ck.secret });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const other = client(om.base);
  r = await other.call("/api/setup", "POST", { email: "musa@example.com", name: "Musa", password: "Musa-Long-Password-1", humanId: ck.id, humanSecret: ck.secret });
  assert.equal(r.status, 400, "a check opens one account only");
});

test("human check: the face model and the camera permission are served", async () => {
  const om = await startObeyMe({});
  cleanup.push(() => om.stop());
  const page = await fetch(`${om.base}/`);
  assert.match(page.headers.get("permissions-policy") ?? "", /camera=\(self\)/);
  for (const f of ["/face/face-api.esm.js", "/face/tiny_face_detector_model-weights_manifest.json", "/face/face_landmark_68_model.bin", "/face/face_expression_model.bin", "/human.js"]) {
    const r = await fetch(`${om.base}${f}`);
    assert.equal(r.status, 200, f);
  }
});
