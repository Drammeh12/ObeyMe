# ObeyMe change history

Every version, with its date and what changed. When NITDA, the CBN or the Nigeria Data Protection Commission publish a new or changed rule, the version that responds to it says so here (see the terms, section 3).

## 0.13.1, 25 December 2026
- Removing old accounts on a hosted ObeyMe, once: set OBEYME_RESET_ONCE to any word and OBEYME_RESET_KEEP to the emails whose company accounts must stay, then restart. Every other company account is moved out of use into removed/<date>/ in the data directory (not deleted), its emails are free to sign up again, and the word is remembered so a later restart does not remove new accounts. The log says what was kept and removed.

## 0.13.0, 25 December 2026
- A live face check before a new account is opened on the hosted ObeyMe, so bots, scripts and AI agents cannot sign up. The person does three random challenges in front of the camera (turn your head left or right, close your eyes, smile), always including a head turn, in an order the server chooses.
- It runs on this computer's camera or on a phone: the computer shows a QR code, the phone does the check with its own one-time code, and the computer moves on to "Congratulations, you're verified" by itself.
- Private by design: a small open-source face model (face-api, MIT licence, about 2 MB, served by ObeyMe itself) runs in the browser. Only measurements and times are sent, never a picture, and nothing about the face is kept. The server checks the order, human speed and a neutral start before each movement; a passed check opens one account, once, within 15 minutes.
- On by default for hosted ObeyMe; OBEYME_HUMAN_CHECK=1 turns it on for any installation (company-key joins too), =0 turns it off. The privacy page explains it.

## 0.12.0, 25 December 2026
- ObeyMe is now for any company using AI agents, in any country. Agents, permissions, approvals, the kill switch, the four data levels, the Vault and signed receipts work the same everywhere; what changes between countries is the data rules.
- Country rule packs, chosen in Settings > Country rules. Nigeria (the default, unchanged): NITDA's data levels, the CBN's payment-data rule and the Nigeria Data Protection Act, amounts in naira. General: the same four data levels for any country, with Level 3 and 4 kept in the company's own country and Level 2 abroad only with written approval, pointing to no specific law, amounts in dollars.
- The pack sets the words on every screen, error messages, the Readiness Check findings and rules, the Data Residency Report and the currency. Stored providers, agents and receipts never change; old receipts are still counted in the right place whichever words they were written in. Changing the pack is recorded as a signed receipt.
- The About page and README now describe ObeyMe as control for every AI agent a company runs, with Nigeria's rules built in.

## 0.11.0, 23 December 2026
- The Data Residency Report, for the CBN's payment-data rule and NITDA's cloud rules (both from 1 January 2027): for any period, every AI request by data level and by where it was processed (your premises, in Nigeria, abroad, or not sent), with the headline check of whether any Level 3 or 4 request was processed outside Nigeria, each one listed with its receipt.
- It also shows Level 2 requests sent abroad with the NITDA authorisation each provider holds, customer details masked or hidden before going abroad, requests refused under the rules, the Vault (identifiers kept in Nigeria as tokens, data sent to outside services, tokens turned back), agent actions, every use of the kill switch, and whether the receipt chain is intact.
- Everything is worked out from the signed receipts, so an auditor can recompute it from an export. "Sign this report" writes its summary and fingerprint into a receipt of its own. Printable for an examiner. Owners, admins and auditors can open it (GET or POST /api/residency, from and to as dates).

## 0.10.0, 3 December 2026
- The Vault (tokenization, for data sovereignty): keep customers' identifiers sealed in Nigeria and still use software that runs abroad. Every BVN, NIN, card, account number, phone, email and listed name is swapped for a token that keeps its shape (BVN and NIN 11 digits starting 99, phones 0990..., cards keep their last four digits but never pass the card check, emails end in @token.invalid, names become NAME-K7Q2M9XA). The same value always gets the same token, so other systems can still count and match.
- Agents use POST /v1/vault/tokenize and /v1/vault/detokenize with their key. Turning tokens back needs its own permission, set per agent, and each time writes a signed receipt.
- Outside services: an administrator registers a CRM, support desk or analytics address with its login header (sealed). Agents send JSON to /v1/vault/forward/<name>; ObeyMe tokenizes it on the way out, adds the login, and can put real details back in the answer for trusted agents.
- An ObeyMe running outside Nigeria refuses to keep Level 3 values in its Vault, and says why.
- A Vault page in the console: what is kept, a try-it box, outside services and which agents have access.

## 0.9.4, 2 December 2026
- Masking (data anonymisation): an agent can be set to mask. Before a request goes to an AI that may not receive its level, each BVN, NIN, card, account, phone number, email address and listed name becomes a placeholder such as [CUSTOMER_1] or [ACCOUNT_1]; the same value always gets the same placeholder. When the answer comes back, ObeyMe puts the real details back. The AI abroad does the work without ever seeing who the customer is. The real values stay in memory for that one request and are never stored; receipts only count what was masked.
- Sensitive names: in Settings, an organisation lists its own sensitive names (customers, companies, projects, people). They count as Level 2, are masked or hidden like identifiers, and the list is sealed with the master key.

## 0.9.3, 2 December 2026
- Ask ObeyMe (formerly Ask AI) now works like ChatGPT or Claude: saved conversations (in the browser only), answers that type out as they arrive with headings, lists and tables, a stop button, copy, and suggestions to start.
- Documents: attach PDF, Word, Excel, PowerPoint or text files. They are read in the browser and sent as text, so ObeyMe checks every word; a document with a BVN is held to Level 3 like a typed one. A scanned PDF with no text is refused with a clear message.
- Pictures can be attached and follow the rule for what ObeyMe cannot read.
- Settings: an organisation can choose to treat pictures and scanned files as Level 3 (the default) or at the agent's own level. The choice is recorded, and the readiness check flags it.
- A refused message is never kept in the conversation or sent again with later ones.
- Every answer says which provider answered and where. Under the model choice, Ask AI shows where that model sends everyday questions and where it sends questions with customer details, worked out by the same rules ObeyMe uses.

## 0.9.2, 2 December 2026
- Pictures, files and sound inside a message cannot be checked for a BVN, NIN, card or account number, so ObeyMe now treats them as Level 3: they never go to a provider that may not receive Level 3 data. An agent set to hide identifiers sends the text with the picture or file removed instead.
- Ask AI: a chat page for staff. Each person asks through an agent they are responsible for (administrators through any agent), with the same data levels, routing and receipts as the API, and their own name on the receipt. The conversation is not saved; a refused message is never sent again with later ones.
- The practice payment tool: one button on the Tools page adds practice.transfer, which goes through the same permissions and approvals as a real payment tool but never moves money or calls anything outside ObeyMe. The API page can now ask for an action as an agent would.
- The network check now also finds Groq, OpenRouter, Together AI, Fireworks AI, Cohere, Replicate, DeepInfra and Qwen.
- Calmer text and spacing on laptops, deeper blue throughout, and a side menu that scrolls on short screens.

## 0.9.1, 29 November 2026
- Three wrong passwords or codes for one email lock its sign-in for 15 minutes, and the screen shows the way back in: a password reset with the authenticator and a recovery code, or a reset link from an owner or admin. A reset lifts the lock. Unknown emails lock the same way, so a lock reveals nothing.
- Sessions end after 30 minutes without activity (and after 12 hours at most); the sign-in page then says why.
- A wrong password now shows its message instead of reloading the sign-in page.

## 0.9.0, 28 November 2026
Security hardening after a penetration test (see docs/PENTEST-2026-11-28.md; the attacks are in scripts/pentest.mjs).
- Hosted accounts can no longer make ObeyMe call addresses inside the server's own network (SSRF): loopback, private ranges, link-local and cloud metadata, carrier-grade NAT, IPv6 local ranges and disguised forms are refused when an AI provider, tool or company sign-in is saved, and checked again by their resolved addresses before every call. Hosted addresses must be https.
- Limits per hosted account: agents, AI providers, tools, people and invitations, and requests per day, so one account cannot fill the server.
- Behind Bash Cloud's proxy, each visitor's real address is used for rate limits and cookies are marked Secure, without extra settings.
- An oversized request now closes its connection cleanly.
- A security test that runs with every change.
- ObeyMe in Nigeria in one command: ObeyMe, a local AI model (Ollama) and HTTPS on one server, the model connected by itself as "assistant", in Nigeria, up to Level 4 (deploy/nigeria, docs/INSTALL-NIGERIA.md). A Dockerfile for ObeyMe.

## 0.8.0, 28 November 2026
- Hosted ObeyMe, on by itself on Bash Cloud (`OBEYME_HOSTED=1` elsewhere): anyone can create an account with just a name, email and password, then add their company once inside. Each company gets its own space, with its own database, encryption key, receipt-signing key and backups, so one company's data never sits in another's file. Sign-in, invitations, company keys, reset links and agent keys find the right company by themselves. An email belongs to one company. Data from before stays as the company "main".
- The front page tabs are now Sign in, Create account and Join your company, with "Create an account" and "Sign in" links between them.

## 0.7.0, 28 November 2026
- Licences, optional: link an ObeyMe to the Bash Lucent Console with `OBEYME_LICENCE_URL` and `OBEYME_LICENCE_KEY`. It then checks in hourly with basic facts only (company name, version, where it runs, and counts of people, agents and today's requests).
- A suspended licence, after its notice period, stops AI requests and agent actions. People can still sign in and read every record and receipt. A clear bar explains it, with "Check again" for owners and admins. If the console cannot be reached, nothing changes.
- The front door has three tabs: Sign in, Join your company, Register your company. "Join your company" takes an invitation code or a company key in one form; an invitation link opens it ready to fill in.
- Invitation codes are now 6 digits. They also work without the link (email plus code), and five wrong codes cancel the invitation.
- An owner whose ObeyMe was set up before company registration existed is asked for the company's name and email right after signing in, and gets the two company keys.
- Inviting someone now gives a ready message to send, with the link and the code.
- The Bash Lucent Console (`npm run console`): one administrator only, set by email and the one-time setup code, then registration closes for good; two-step login; licence keys shown once; suspend with a reason and notice; reinstate; new keys; a log of what happened.

## 0.6.0, 28 November 2026
- Register your company: its name and business email, once per installation (the installation code from the server's log is still needed, so nobody can claim a new installation first).
- Two long company keys (about 125 bits each), shown once and used once. A member of staff with a key asks to join with their own work email at the company's domain; an owner or admin accepts or declines, and the person is then signed in. Accepted people start as viewers. Owners and admins can make new keys or switch unused ones off.
- Invitations are now a link plus a short code: the person opens the link and enters their email and the code.
- Forgot password: reset it yourself with your authenticator code and one recovery code (both checked before either is used), or get a one-time reset link from an owner or admin, which still needs your authenticator code.
- The sign-in, registration and joining pages lead with the idea behind ObeyMe and the rules it follows; the quote is on every page. A cleaner logo, without the star, in deeper colours.

## 0.5.0, 27 November 2026
- A page on the rules ObeyMe is built around (/nitda): NITDA, the National Digital Cloud Policy and its four data levels (including that its sovereignty part awaits Presidential approval), the CBN's payment-data circular of 15 June 2026, the Nigeria Data Protection Act and GAID, what AI sovereignty means, and how ObeyMe applies each rule, with sources.
- Dark blue all through, a moving sign-in page, and a short rules line linking to that page.
- The new ObeyMe logo.

## 0.4.0, 27 November 2026
- About page, Terms of use and Privacy notice, written around NITDA's National Digital Cloud Policy, the Nigeria Data Protection Act 2023 (with the NDPC's GAID 2025) and the CBN's rules, including how ObeyMe responds when those rules change.
- A guided video of how ObeyMe works, from the sign-in page, the footer and the About page.
- An API page in the dashboard: the installation's own API address, model names, ready code and a Try it box.
- Dark blue look.

## 0.3.0, 27 November 2026
- Company sign-in for staff (OpenID Connect: Microsoft Entra ID, Google Workspace, Okta, Keycloak).

## 0.2.0, 27 November 2026
- Streaming and embeddings; ObeyMe applies the data levels to its own location; the sovereignty statement on every screen and the public data page; the Readiness Check; encrypted backups; password change.

## 0.1.0, 27 November 2026
- The unified AI API, routing by NITDA data level, Nigerian identifier detection, agents with keys and owners, tools, maker-checker approvals, delegation, revoke, kill switch, signed Sovereignty Receipts, the dashboard, Lucent Shield reporting, Bash Cloud deployment.
