# ObeyMe security

What could go wrong, what protects against it in version 0.3, and what is still open. ObeyMe controls what goes through it; it does not control an AI service an agent can reach some other way. Section 1 says how to close those other ways.

## 1. The rule everything depends on

**ObeyMe can only control requests that pass through it.** An agent that also holds a provider's real API key, or a tool's real credentials, can go around it. So:

- keep provider API keys and tool secrets only in ObeyMe (they are sealed there and never shown again);
- give agents only their ObeyMe key;
- block direct access from the organisation's network to outside AI services, so ObeyMe is the only way out;
- have tools refuse calls without a valid ObeyMe signature.

The dashboard and the documentation say this plainly; ObeyMe never claims control over paths it cannot see.

## 2. Threats

| # | Threat | Protection today | Limits |
|---|---|---|---|
| 1 | Sensitive data sent abroad | Every provider has a location and a highest level; outside Nigeria is capped at Level 2, and Level 2 needs a NITDA authorisation reference. Routing and fallback only use allowed providers; when none answers, the request fails | The level an administrator sets is trusted. A provider described as "in Nigeria" is the administrator's statement |
| 2 | Identifiers hidden inside a request | BVN, NIN, phone, NUBAN, card and email patterns raise a request to Level 3; the agent's setting refuses it or hides them | Pattern-based: unusual spellings ("two two one..."), images and attachments are not read |
| 3 | A stolen agent key | Keys are random 256-bit values stored as hashes; one click revokes or replaces a key; daily and per-minute limits; Lucent Shield is told about wrong keys | A stolen key works until it is revoked |
| 4 | Guessing agent keys | 30 wrong keys from one address in 10 minutes blocks that address; reported to Lucent Shield | Many addresses at once are slowed only by the key size (which makes guessing hopeless) |
| 5 | An agent doing more than allowed | Tools are called by ObeyMe, not the agent; each agent has per-tool permissions; money tools need an amount and follow naira limits | Within a tool, ObeyMe passes the agent's input; the tool must validate it |
| 6 | One person moving money alone | The person responsible for an agent cannot approve its actions; two-approval actions need two different people; the rules are checked again just before running | Two people working together can still approve |
| 7 | Authority spreading between agents | Delegation is time-limited, purpose-bound, at most two hops, can never exceed what the giver has, and ends when the giver is paused or revoked | Agents that talk to each other outside ObeyMe are not seen |
| 8 | A runaway incident | Kill switch stops all requests and actions, including approved ones not yet run | It needs an owner or admin to press it |
| 9 | Someone editing the record | Receipts are append-only in the database, linked by hash, and each is signed with Ed25519; exports can be checked offline against a saved public key | Someone with the server's private key and database could rewrite the whole chain; keep the key in `OBEYME_RECEIPT_KEY` from a secrets store and save the public key elsewhere |
| 10 | Prompts leaking from the record | Receipts hold keyed fingerprints, never the text; stored copies (optional) have identifiers hidden and are sealed with AES-256-GCM | Hiding uses the same patterns as row 2 |
| 11 | Stolen database | Provider keys, tool secrets, two-step secrets, action inputs and results are sealed with the master key; passwords use scrypt; keys and tokens are hashed | If the master key file sits next to the database, both can be taken together; set `OBEYME_DATA_KEY` from a secrets store |
| 12 | Account takeover | Passwords of 12 characters or more, scrypt; two-step login required for everyone; recovery codes stored as hashes; sign-in limited per address and per email; 12-hour sessions, HttpOnly, SameSite=Strict; changing a password ends every other session; company sign-in optional (row 19) | A session lasts up to 12 hours after the person is removed at the company login; remove their access in ObeyMe to stop them at once |
| 13 | A bad page or link | Strict Content-Security-Policy (no outside scripts or styles at all), the dashboard builds pages without inserting HTML, same-site check on every change, frame blocking | |
| 14 | ObeyMe reaching internal services it should not | Provider and tool addresses are set only by administrators; cloud metadata addresses are blocked; redirects are not followed; answers are size-capped | Administrators can point ObeyMe at internal addresses on purpose |
| 15 | Supply chain | No outside packages: only Node.js itself | Node.js must be kept updated |
| 16 | Losing data | SQLite in WAL mode on a persistent disk; sealed backups every 24 hours, newest 7 kept, downloadable; a restore tool that needs the master key | Backups sit on the same disk until someone downloads them; keep copies elsewhere, and keep the master key safe, or the backups cannot be opened |
| 17 | ObeyMe itself running in the wrong country | It knows its own location (`OBEYME_LOCATION`; outside Nigeria by default on Bash Cloud) and refuses data above what that location may carry, and agents above it cannot be registered | The location is the operator's statement; a demonstration mode allows every level and says so on every screen and receipt |
| 19 | A forged or replayed company sign-in | Authorisation code flow with PKCE (S256); state and nonce used once, expiring after 10 minutes, tied to an HttpOnly cookie; the ID token's signature is checked against the provider's published keys (RSA and elliptic-curve only: "none" and shared-secret tokens refused), with issuer, audience, expiry and nonce; the provider's issuer must match exactly; only https; only allowed email domains, and an unverified email is refused; a person is matched by the provider's permanent id after the first sign-in, and a second company identity cannot take over an account already linked; nobody joins as owner or admin automatically; the client secret is sealed and never shown; ObeyMe's own two-step code is still asked unless the owner chooses to trust the company's, and then only when the token says a second factor was used; every change to these settings is a receipt | The company login is trusted to say who the person is: whoever controls it can sign in as any member with an allowed email. The first sign-in links an existing account by email |
| 18 | A network log revealing more than needed | The Readiness Check counts AI services and addresses in a log; the log is not stored, and only counts are kept and recorded | Addresses of the busiest sources are kept in the report |

## 3. What a receipt proves

A receipt proves the record was not changed after it was written, and which installation signed it. It does not prove the recorded facts were true: it records what ObeyMe saw and decided. It is evidence for an auditor, not a certificate of compliance.

## 4. Reporting a problem

Write to info@bashcloud.io. Please give us time to fix it before telling anyone else.
