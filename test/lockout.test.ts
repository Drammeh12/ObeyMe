// Sign-in locks after 3 wrong attempts for one email (known or not, so a lock
// reveals nothing), a password reset lifts it, and a session ends after a
// while without activity.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { codeFor, stepAt } from "../src/totp.ts";
import { startObeyMe, client } from "./helpers.ts";

let om: Awaited<ReturnType<typeof startObeyMe>>;
before(async () => { om = await startObeyMe({ OBEYME_IDLE_MINUTES: "0.05" }); });
after(() => om?.stop());

test("three wrong attempts lock sign-in; a reset lifts it; idle sessions end", async () => {
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "ada@kola.ng", name: "Ada", password: "Ada-Long-Password-1" });
  const s = (await owner.call("/api/2fa/start", "POST", {})).data;
  const recovery: string[] = (await owner.call("/api/2fa/confirm", "POST", { code: codeFor(s.secret, stepAt()) })).data.recoveryCodes;

  const tryLogin = (email: string, password: string, code = "") => client(om.base).call("/api/login", "POST", { email, password, code });
  assert.equal((await tryLogin("ada@kola.ng", "wrong-password-1")).data.code, "bad_login");
  assert.equal((await tryLogin("ada@kola.ng", "wrong-password-2")).data.code, "bad_login");
  const third = await tryLogin("ada@kola.ng", "wrong-password-3");
  assert.equal(third.status, 423);
  assert.equal(third.data.code, "locked");
  assert.match(third.data.error, /15 minutes/);
  assert.equal((await tryLogin("ada@kola.ng", "Ada-Long-Password-1", codeFor(s.secret, stepAt()))).data.code, "locked", "even the right password waits");

  // an unknown email locks the same way, so a lock says nothing about who has an account
  for (let i = 0; i < 2; i++) await tryLogin("ghost@kola.ng", `wrong-${i}-xxxxxxx`);
  assert.equal((await tryLogin("ghost@kola.ng", "wrong-x-xxxxxxx")).data.code, "locked");

  // the way back in: authenticator + recovery code
  const reset = await client(om.base).call("/api/password/forgot", "POST", { email: "ada@kola.ng", code: codeFor(s.secret, stepAt() + 1), recovery: recovery[0], password: "Ada-New-Password-22" });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  const back = client(om.base);
  assert.equal((await back.call("/api/login", "POST", { email: "ada@kola.ng", password: "Ada-New-Password-22", code: recovery[1] })).status, 200, "the reset lifted the lock");
  assert.equal((await back.call("/api/overview")).status, 200);

  // no activity for longer than the idle time: signed out
  await new Promise((r) => setTimeout(r, 3600));
  const idle = await back.call("/api/overview");
  assert.equal(idle.status, 401);
  assert.equal(idle.data.code, "signed_out");
});
