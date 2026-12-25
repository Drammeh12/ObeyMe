# ObeyMe

**One place to control every AI agent a company runs. For any country, with Nigeria's rules built in. A Bash Lucent product.**

Your Infrastructure. Your Data. Your AI. Your Control.

ObeyMe is the one door every AI request and every AI agent in an organisation goes through. Each agent gets a name, a responsible person, a data level and its own key. ObeyMe decides where each request may go under the chosen country's data rules, what each agent may do, which actions need a person to approve, and it can pause, revoke or stop everything at once. Every decision gets a signed **Sovereignty Receipt** an auditor can check on their own computer.

It runs inside the organisation: on its own servers, in a data centre in its country, or on Bash Cloud.

### Country rule packs

The way ObeyMe controls agents is the same everywhere. What changes between countries is the data rules, so they come as a pack an administrator picks in **Settings > Country rules**:

| Pack | What it applies |
|---|---|
| Nigeria (default) | NITDA's four data levels, the CBN's payment-data rule and the Nigeria Data Protection Act. Level 2 abroad needs NITDA's authorisation. Amounts in naira. |
| General | The same four data levels for any country: Level 3 and 4 stay in the company's own country, Level 2 abroad needs written approval. Points to no specific law. Amounts in dollars. |

Changing the pack changes only the words, the rules findings point to and the currency. Providers, agents and receipts are untouched, and the change itself is recorded as a signed receipt. More country packs will follow. The packs live in `src/packs.ts`. Nothing in it calls a service outside unless an administrator adds one, and the dashboard shows exactly where data can go.

## Why it exists

> The most important company of the last decade built intelligence.
> The most important company of the next decade will govern intelligence.

That idea started ObeyMe.

Companies want to use AI agents, but someone must control them. ObeyMe started in Nigeria, where:

- NITDA's National Digital Cloud Policy (August 2026) sorts government data into four levels. Level 3 must be stored in Nigeria and Level 4 must be hosted and processed in Nigeria. Sending sovereign data abroad for processing needs NITDA's authorisation.
- The CBN requires payment transaction data generated in Nigeria to stay in Nigeria from 1 January 2027.
- AI agents are starting to act, not just answer: send emails, update records, move money. Someone must decide what each one may do, and be able to stop it.

ObeyMe is one product for all of this. It started with Nigeria's rules and works for any company, in any country.

## What works today (version 0.13)

| | Status |
|---|---|
| Unified AI API, OpenAI-compatible (`/v1/models`, `/v1/chat/completions` with streaming, `/v1/embeddings`) | Working |
| An API page in the dashboard: the installation's own API address, the model names to call, ready-to-copy code (Python, JavaScript, curl) and a "Try it" box that sends a real request and shows its level, location and receipt | Working |
| AI providers with a location (on premises, in Nigeria, outside Nigeria) and the highest data level each may receive | Working |
| Rules enforced when saving: outside Nigeria at most Level 2, and Level 2 only with a NITDA authorisation reference | Working |
| Routing by data level, with fallback that never goes to a provider not allowed to receive the data (fails closed) | Working |
| ObeyMe applies the levels to itself: an installation outside Nigeria refuses data above Level 1 (Level 2 with a NITDA reference), and agents above that level cannot be registered there; a clearly marked demonstration mode for made-up data | Working |
| Detection of BVN, NIN, Nigerian phone numbers, NUBAN account numbers, card numbers and email addresses; they raise a request to Level 3 | Working (pattern-based) |
| Per agent: refuse, or hide those details before sending to a lower-level provider | Working |
| Agents: name, responsible person, department, purpose, data level, own key (shown once, stored as a hash), allowed models, daily limit | Working |
| Tools agents may ask to use, called by ObeyMe with a signed request (agents never hold the tool's credentials) | Working |
| Permissions per agent and tool: allowed, one approver, two approvers, never; naira limits for tools that move money | Working |
| Maker-checker: the person responsible for an agent cannot approve its actions; two approvals come from two different people; the rules are checked again just before running | Working |
| Delegation between agents: time-limited, purpose-bound, at most two hops, can only narrow, ends when the delegator is paused or revoked | Working |
| Pause, resume, revoke (permanent: key destroyed, delegations ended, waiting actions cancelled), new key | Working |
| Kill switch: one tap stops every AI request and every action, including ones already approved | Working |
| Sovereignty Receipts: append-only, linked by hash, signed with Ed25519, public key published, offline verifier | Working |
| Prompts: keep nothing, keyed fingerprints (default), or a sealed copy with personal details hidden | Working |
| Dashboard for phone and desktop; people with roles (owner, admin, approver, auditor, viewer); two-step login required for everyone; password change that ends other sessions | Working |
| Company registration; two single-use company keys; join requests that an owner or admin accepts or declines; invitations with a link and a short code; forgotten passwords (authenticator plus recovery code, or a reset link from an admin) | Working |
| Company sign-in for staff (OpenID Connect: Microsoft Entra ID, Google Workspace, Okta, Keycloak and others), with PKCE and signature checks, invitations or automatic joining by email domain, an option to require it (owners keep a password as the way in), and an option to trust the company's own two-step login | Working, tested against a stand-in provider |
| The sovereignty statement on every screen, and a public page explaining how data is handled (`/trust`) | Working |
| Sovereign AI Readiness Check: a review of the installation with fixes tied to NITDA, CBN and NDPA, and a scan of proxy or DNS logs for AI services used around ObeyMe (the log is never stored); printable | Working |
| Data Residency Report: for any period, where every AI request was processed by data level, whether any Level 3 or 4 data left Nigeria (each case listed with its receipt), masking, Vault use, actions and kill-switch events, worked out from the signed receipts and signed into a receipt of its own; printable for the CBN and NITDA deadlines of 1 January 2027 | Working |
| Encrypted backups (daily by default, newest 7 kept, downloadable, restore tool that needs the master key) | Working |
| Reports to Lucent Shield (unknown keys, refused actions, provider failures), where Detective opens incidents | Working, tested against a real Lucent Shield |
| Runs on Bash Cloud as it is (Node.js 22, its port, its persistent disk) | Working |
| Image and audio models; signed offline update packages; an MCP gateway for agent tools; SAML sign-in; automatic removal of leavers (SCIM) | Planned |
| Infrastructure registry, data source catalogue, private AI applications with document search | Planned (see the blueprint) |
| Hardware key storage (HSM), government-controlled keys for Level 4, offline signed update packages | Planned |
| Several organisations on one installation | Not planned for now: each organisation runs its own |

Tested with stand-in AI providers that follow the OpenAI API format, not yet with a real bank or agency. Detection of identifiers is one layer of protection, not a guarantee; the data level an administrator gives each agent is the main control.

## Run it

Needs Node.js 22.13 or newer. There are no packages to install.

```bash
npm start
# ObeyMe v0.3.0 on http://localhost:4700
#   No owner yet. Open the dashboard and use this one-time setup code: ...
```

Open the dashboard, enter the setup code, create the owner account and turn on two-step login. Then:

1. **AI providers**: add a model server (Ollama, vLLM and most providers offer an OpenAI-compatible API), say where it processes data and the highest level it may receive.
2. **Models**: give each model the name agents will use. Add the same name on several providers to let ObeyMe choose by data level.
3. **Agents**: register each agent and copy its key.
4. **Tools** (optional): add the actions agents may ask for, and set each agent's permissions.

To let staff sign in with the company's own login, open **Settings, Company sign-in**: copy the redirect address into a new app registration in Microsoft Entra ID, Google, Okta or Keycloak, then paste back the issuer address, client id and secret, and the email domains allowed in. Invite people as before; they join with the company login. Try it in a private window before turning on "Require company sign-in".

Then point the app at ObeyMe instead of the AI provider:

```python
from openai import OpenAI
client = OpenAI(base_url="https://ai.yourbank.ng/v1", api_key=os.environ["OBEYME_AGENT_KEY"])
answer = client.chat.completions.create(model="assistant", messages=[{"role": "user", "content": "Summarise this policy"}])
```

An agent asks to act like this:

```bash
curl https://ai.yourbank.ng/v1/actions -H "Authorization: Bearer $OBEYME_AGENT_KEY" \
  -H "content-type: application/json" \
  -d '{"tool": "payments.transfer", "amount": 2500000, "input": {"to": "0123456789", "narration": "Supplier"}}'
# 200 done, 202 waiting for approval (poll GET /v1/actions/<id>), or 403 refused
```

See [docs/API.md](docs/API.md) for every endpoint and how a tool checks that a call came from ObeyMe.

## Settings

| Setting | Meaning |
|---|---|
| `PORT` | Port (default 4700) |
| `OBEYME_HOST` | Address to listen on; `127.0.0.1` behind a proxy on the same server |
| `OBEYME_DATA_DIR` | Database and key files (default `./data`, or Bash Cloud's disk) |
| `OBEYME_DATA_KEY` | Master key, 32 random bytes in base64 (`openssl rand -base64 32`). Recommended: keeps the key apart from the data |
| `OBEYME_RECEIPT_KEY` | Optional Ed25519 private key (PEM) for signing receipts; else a file in the data directory |
| `OBEYME_SETUP_CODE` | Optional fixed setup code for the first owner; else one is printed at start |
| `OBEYME_PUBLIC_URL` | Public address (https sets Secure cookies and HSTS); also gives the company sign-in redirect address |
| `OBEYME_LOCATION` | Where ObeyMe itself runs: `on_premises`, `nigeria` or `outside` (on Bash Cloud the default is `outside`) |
| `OBEYME_PLACE` | A description shown to people, such as "Lagos, Rack Centre" |
| `OBEYME_AUTHORISATION_REF` | NITDA authorisation that lets an installation outside Nigeria carry Level 2 |
| `OBEYME_DEMO` | `1` for a demonstration with made-up data: every level allowed, marked everywhere |
| `OBEYME_BACKUP_HOURS` | Hours between automatic backups (default 24, `0` turns them off) |
| `TRUST_PROXY` | `1` behind a reverse proxy (Caddy, nginx). On by itself on Bash Cloud |
| `OBEYME_AGENT_RPM` | Requests per minute per agent (default 120) |
| `LUCENT_SHIELD_URL`, `LUCENT_SHIELD_APP_KEY` | Send security events to Lucent Shield |
| `OBEYME_HOSTED` | A hosted ObeyMe where anyone can create an account. On by itself on Bash Cloud when the service has a disk; `0` turns it off, `1` turns it on anywhere. Each company gets its own folder under `spaces/` with its own database, keys and backups. Data from before stays as the company "main" |
| `OBEYME_HOSTED_AGENTS`, `OBEYME_HOSTED_PROVIDERS`, `OBEYME_HOSTED_TOOLS`, `OBEYME_HOSTED_PEOPLE`, `OBEYME_HOSTED_DAILY_REQUESTS` | Limits per hosted account (defaults 50, 20, 50, 200 and 5,000 a day) |
| `OBEYME_IDLE_MINUTES` | Minutes without activity before a session ends (default 30; every session also ends after 12 hours) |
| `OBEYME_LOCK_AFTER`, `OBEYME_LOCK_MINUTES` | Wrong passwords or codes before sign-in for that email is locked, and for how long (defaults 3 and 15) |
| `OBEYME_BLOCK_PRIVATE` | `1` makes a one-company installation refuse private network addresses too (hosted always does) |
| `OBEYME_MAX_COMPANIES` | With `OBEYME_HOSTED=1`, the most company accounts allowed (default 1000) |
| `OBEYME_LICENCE_URL`, `OBEYME_LICENCE_KEY` | Link this ObeyMe to the Bash Lucent Console (see below). Unset, ObeyMe contacts no one |

## In Nigeria, with its own AI model

One command on a Nigerian Ubuntu server installs ObeyMe, a local AI model (Ollama, `qwen2.5:1.5b` by default) and HTTPS, and connects the model to ObeyMe as `assistant`, in Nigeria, up to Level 4. See [docs/INSTALL-NIGERIA.md](docs/INSTALL-NIGERIA.md). `OBEYME_LOCAL_MODEL_URL` and `OBEYME_LOCAL_MODEL` connect any OpenAI-compatible model on the same server the same way.

## On Bash Cloud

Add the repository as a service. Bash Cloud recognises it (Node.js 22, `npm start`), gives it its port, and puts it behind Lucent Shield's protection. Give the service a disk: ObeyMe stores its database, keys and backups there, so they survive redeploys. Set `TRUST_PROXY=1` and `OBEYME_DATA_KEY`, then open the service's logs for the one-time setup code.

It is light: about 115 MB of memory while running, under 0.5 MB of code, and roughly 1 KB of disk per AI request recorded (100,000 requests is about 100 MB). Bash Cloud's free month (512 MB of memory, 1 GB of disk) is enough to start.

Bash Cloud runs in Johannesburg today, so ObeyMe there treats itself as outside Nigeria and refuses data above Level 1. That is right for trying it and for demonstrations (set `OBEYME_DEMO=1` to show every rule with made-up data). For personal, financial or government data, run it in Nigeria or on the organisation's own servers, and set `OBEYME_LOCATION` accordingly.

On Bash Cloud, ObeyMe runs hosted: visitors tap Create account (name, email, password), turn on two-step login, then add their company and invite their team. Every company is kept in its own space. A bank or agency still runs its own ObeyMe, in Nigeria or on its own servers, without this setting.

## With Lucent Shield

In Lucent Shield, add ObeyMe as an asset, open its card, choose "Connect your app" and make a key. Set `LUCENT_SHIELD_URL` and `LUCENT_SHIELD_APP_KEY` where ObeyMe runs. Lucent Shield then receives counts of unknown agent keys, refused actions and provider failures (never prompts, answers, keys or tool inputs), and its Detective opens incidents for key guessing and probing.

## Licences: the Bash Lucent Console

The console is a separate small app in `console/`, where Bash Lucent manages ObeyMe licences. It never sees or uses an organisation's ObeyMe.

- **One administrator, once.** Only the email in `CONSOLE_ADMIN_EMAIL` can register, and only with the one-time setup code printed in the console's log. After that, registration is closed for good. Two-step login is required.
- **Licence keys.** Add an organisation and the console makes its licence key (shown once). The organisation sets `OBEYME_LICENCE_URL` (the console's address) and `OBEYME_LICENCE_KEY` and restarts ObeyMe.
- **Basic facts only.** Once an hour ObeyMe sends its company name, version, where it runs, whether it is a demo, and counts of people, active agents and today's AI requests. Never prompts, answers, receipts, keys or names of people.
- **Suspend and reinstate.** A suspension gives a reason and a notice period (3 days by default). From then, that ObeyMe refuses AI requests and agent actions; its people can still sign in and read every record and receipt. Reinstating lifts it at the next check-in, or straight away when an owner presses "Check again".
- **If the console is unreachable, nothing changes.** ObeyMe keeps working on its last known licence state.

Run it as a second service: start command `npm run console`, with these settings:

| Setting | Meaning |
|---|---|
| `CONSOLE_ADMIN_EMAIL` | The one email allowed to register as administrator. Required |
| `CONSOLE_DATA_DIR` | Where its database lives (default `./console-data`, or Bash Cloud's disk) |
| `CONSOLE_PUBLIC_URL` | Its public address; https sets Secure cookies and HSTS |
| `TRUST_PROXY` | `1` behind Bash Cloud or another reverse proxy |
| `PORT` | Port (default 4710) |

## Tests

```bash
npm test
```

The end-to-end test runs a real ObeyMe with a stand-in local model, a stand-in foreign model and a stand-in payment tool, and checks every rule above, including that refused data never reaches the foreign provider and that a tampered receipt export fails the offline check. With Lucent Shield's code next to this repository and `tsx` installed, it also checks that key guessing becomes a Lucent Shield incident.

More: [docs/BLUEPRINT.md](docs/BLUEPRINT.md) (positioning and roadmap), [docs/SECURITY.md](docs/SECURITY.md) (what protects what, and the limits).
