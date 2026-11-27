# ObeyMe API

## The unified AI API (for agents and apps)

Authenticate with the agent's key: `Authorization: Bearer om_agent_...`. Every answer carries `X-ObeyMe-Receipt`, the id of its Sovereignty Receipt. Errors use the OpenAI shape: `{"error": {"message", "type", "code"}}`.

| Method and path | What it does |
|---|---|
| `GET /v1/models` | Models this agent may use, with each route's provider, location and highest level |
| `POST /v1/chat/completions` | OpenAI-compatible chat. Routed by data level; the answer includes `obeyme: {receipt, level, provider, location, redacted, hidden}`. With `stream: true` the answer is passed on as it arrives; the receipt id comes in the `X-ObeyMe-Receipt` header and the receipt is written when the answer ends |
| `POST /v1/embeddings` | OpenAI-compatible embeddings (`input` as a string or a list of strings), with the same routing and receipts |
| `POST /v1/actions` | `{tool, amount?, input}`. 200 when done, 202 when waiting for approval, 403 when refused |
| `GET /v1/actions/:id` | The outcome of one of this agent's actions, with the tool's answer |
| `POST /v1/delegations` | `{to, purpose, minutes (1 to 1440), tools: [{tool, mode, autoLimit?, oneLimit?}]}`. Gives another agent narrower authority. Send `X-ObeyMe-Delegation` to pass on authority you received |
| `DELETE /v1/delegations/:id` | Takes back a delegation you gave |
| `GET /v1/receipts/:id` | A receipt about this agent |

To act under a delegation, send `X-ObeyMe-Delegation: dlg_...` with `POST /v1/actions`.

| Error code | Meaning |
|---|---|
| `invalid_api_key` (401) | Unknown or revoked key |
| `agent_paused` (403) | The agent is paused |
| `kill_switch` (423) | All AI activity is stopped |
| `no_allowed_route` (403) | No provider for that model may receive this data level. Nothing was sent |
| `installation_not_allowed` (403) | This ObeyMe runs outside Nigeria and may not carry this data level. Nothing was sent |
| `allowed_route_unavailable` (503) | Every allowed provider failed. Nothing was sent anywhere else |
| `model_not_allowed` (403) | This agent may not use that model |
| `action_denied` (403) | The agent may not take that action |
| `daily_limit`, `rate_limited` (429) | Too many requests |

## How a tool checks a call came from ObeyMe

ObeyMe calls the tool's address with a POST:

```json
{ "action": "act_...", "tool": "payments.transfer", "agent": { "id": "...", "name": "Loan Assistant", "owner": "Amaka Obi" },
  "input": { "to": "0123456789" }, "amount": 2500000, "approvedBy": ["Bisi"], "delegation": null }
```

with `X-ObeyMe-Timestamp` and `X-ObeyMe-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>` with the tool's secret:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
function fromObeyMe(req, rawBody, secret) {
  const ts = req.headers["x-obeyme-timestamp"], sig = String(req.headers["x-obeyme-signature"] || "").replace("sha256=", "");
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;          // refuse old or replayed calls
  const want = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
```

The tool should also refuse an `action` id it has already processed.

## Public endpoints

| Path | What it does |
|---|---|
| `GET /health` | `{ok, version}` |
| `GET /trust` | How ObeyMe handles data, with this installation's facts |
| `GET /.well-known/obeyme-receipt-key` | The Ed25519 public key that signs receipts, and its id |

## The dashboard API (`/api`, signed-in people)

Session cookie, two-step login required, same-site requests only. Roles: owner and admin (everything), approver (approve actions), auditor (read and export receipts), viewer (read).

`/api/setup`, `/api/login`, `/api/invite/accept`, `/api/2fa/start`, `/api/2fa/confirm`, `/api/logout`, `/api/me`, `/api/overview`, `/api/providers` (GET, POST, PATCH `/:id`, POST `/:id/test`), `/api/models` (POST, DELETE `/:id`), `/api/agents` (GET, POST, GET and PATCH `/:id`, POST `/:id/pause|resume|revoke|rekey`, PUT `/:id/grants`), `/api/tools` (GET, POST, DELETE `/:id`), `/api/actions` (GET, GET `/:id`, POST `/:id/approve|reject`), `/api/delegations` (GET, POST `/:id/revoke`), `/api/receipts` (GET, GET `/:id`, GET `/verify`, GET `/export`), `/api/kill` (POST `{on, reason}`), `/api/settings` (GET, PUT `{logging, delegation}`), `/api/members` (GET, POST `/invite`, PATCH `/:id`), `/api/password` (POST `{current, password}`), `/api/backups` (GET, POST, GET `/:name`), `/api/readiness` (GET), `/api/readiness/scan` (POST `{log}`). `/api/state` is public and includes where the installation runs.

## Checking receipts offline

```bash
curl -s https://ai.yourbank.ng/.well-known/obeyme-receipt-key | jq -r .publicKey > obeyme-key.pem   # save it once
node scripts/verify-receipts.mjs obeyme-receipts-2026-11-27.json obeyme-key.pem
# OK: 1234 receipts checked. Every one is unchanged, in order, and signed by key ...
```
