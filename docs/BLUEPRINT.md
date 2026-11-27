# ObeyMe blueprint, version 2.1

A Bash Lucent product. This version keeps the vision and principles of version 2.0 and adds three things: a sharp first market (Nigeria), the gap that makes buyers choose ObeyMe, and a first product small enough to finish and sell.

## 1. In one sentence

Use AI in your agency or bank without breaking Nigeria's data rules: every AI request is checked, routed to where its data level allows, and recorded as evidence, and no agent acts beyond what a person authorised.

## 2. Nigeria first

ObeyMe starts with Nigeria: its rules, its banks, its agencies, its languages. Other African countries come later, each with its own rules added, once there is a Nigerian customer to point to.

What makes the timing right:

- **NITDA's National Digital Cloud Policy (August 2026)** sorts government data into four levels. Level 4 must be hosted and processed in Nigeria with government-controlled keys; Level 3 must be stored in Nigeria; Level 2 can be hybrid with NITDA's authorisation; Level 1 has no restriction. Processing sovereign data abroad needs NITDA's authorisation. Government buying runs through Galaxy Backbone.
- **The CBN** requires payment transaction data generated in Nigeria to stay in Nigeria from 1 January 2027.
- **NITDA** has warned publicly against depending on foreign AI systems.

## 3. The gap

Every piece of ObeyMe exists somewhere: AI gateways (LiteLLM, Portkey, Kong), agent identity (Okta for AI Agents, generally available since April 2026, with agent-to-agent delegation and human approval for high-impact actions still announced as coming), MCP gateways, policy engines (Open Policy Agent, Cedar). A Nigerian bank still has a problem:

1. They are built for other countries' rules. None knows NITDA's four levels, the CBN's onshore rule, or what a BVN or NIN looks like.
2. Many run their control part from abroad, which defeats sovereignty.
3. They are several products, several contracts, priced in dollars, needing a team to join them together.
4. There is nobody local to call.

**ObeyMe is one product, built for Nigeria's rules, that runs entirely in Nigeria and that an ordinary IT team can install.**

## 4. What makes ObeyMe stand out

1. **Sovereignty Receipts.** Every AI request and action gets a signed receipt: which data level, where it was processed, which model, which rule allowed it, who authorised it. An auditor checks them offline. This is the feature to demonstrate first.
2. **Nigeria's rules built in.** The four NITDA levels; providers outside Nigeria capped at Level 2 with a NITDA reference; BVN, NIN, NUBAN, Nigerian phone and card numbers detected and kept in Nigeria or hidden.
3. **Maker-checker for AI agents.** Banks already work this way: an agent may move up to an amount alone, one person approves above that, two people above a higher amount, and the person responsible for the agent cannot approve it.
4. **One box, fully in Nigeria.** Gateway, agent control, receipts and dashboard in one installation, with no outside packages and no outside calls unless the customer adds them.
5. **A free Sovereign AI Readiness Check** (built): a plain report of how ready an organisation is, with fixes tied to NITDA, the CBN and the NDPA, and the AI services staff use around ObeyMe. It opens doors.
6. **Local and part of a family.** Priced in naira, supported from Nigeria, reporting to Lucent Shield, deployable on Bash Cloud.

## 5. Why partners and buyers want it

- **Cassava, Galaxy Backbone and Nigerian data centres** sell computing. Regulated customers will not put AI on it until they can prove they follow the rules. ObeyMe makes their machines usable by banks and agencies, and every customer that adopts it uses more of their computing. Approach: Cassava's cloud partner programme.
- **A bank's legal team:** staff can use AI, with proof nothing sensitive left Nigeria. **Its risk team:** no agent moves money without the approvals a person would need. **Its auditors:** a receipt for every AI action. **Its budget:** one product, in naira.
- **A government agency:** the four levels on screen, matching the policy it must follow.

## 6. Principles kept from version 2.0

- Enforcement, not dashboards: a rule exists only where ObeyMe can apply it, and ObeyMe says where it cannot.
- Fail closed: when the allowed route is unavailable, refuse; never quietly send data somewhere else.
- Disclose where data is stored and processed, who holds the keys, and which services are outside.
- Never claim compliance or certification; give evidence and say what it proves.
- Never invent numbers on a dashboard; empty states explain what to do.
- Start as a modular single service; split only when a real need appears.

## 7. Built so far (versions 0.1 to 0.3)

The unified API, providers with locations and levels, routing by level with fail-closed fallback, Nigerian identifier detection with refuse or hide, agents with responsible people and keys, tools called by ObeyMe with signed requests, per-agent permissions with naira limits, maker-checker approvals, delegation that can only narrow, pause, revoke, kill switch, signed receipts with an offline verifier, keyed fingerprints or sealed hidden copies of prompts, a dashboard with roles and compulsory two-step login, reporting to Lucent Shield, and deployment on Bash Cloud. Version 0.2 added streaming and embeddings, ObeyMe applying the data levels to its own location (with a marked demonstration mode), the sovereignty statement on every screen and a public data page, the Readiness Check, encrypted backups with a restore tool, and password change. Version 0.3 added company sign-in for staff (OpenID Connect, so Microsoft Entra ID, Google Workspace, Okta and Keycloak work), which banks and agencies expect before a pilot. See the README for the full list and the limits.

## 8. Roadmap

1. **Pilot-ready (next):** signed offline update packages; automatic removal of leavers (SCIM) and SAML if a customer needs them; a hosted demonstration on Bash Cloud with made-up data; a real model on a GPU server in Nigeria for the demo.
2. **First customer:** a pilot with one fintech, university or state agency, free if needed, to become the reference.
3. **Stronger sovereignty:** hardware key storage (HSM) and government-controlled keys for Level 4; local model packaging (vLLM or Ollama) for an organisation's own GPUs; African language models where their licences allow (for example N-ATLAS).
4. **Agents everywhere:** an MCP gateway so agents built on any framework use tools through ObeyMe; agent-to-agent protocols.
5. **The wider platform from version 2.0:** infrastructure registry, data source catalogue, private AI applications with document search, provider portability, post-quantum readiness, each when a customer needs it.

## 9. The five-minute demo

1. A Level 3 request with a BVN: refused by the foreign model, answered by the local one, with its receipt.
2. The same request from an agent set to hide details: the foreign model receives "[BVN hidden]".
3. An agent asks to pay ₦2,500,000: held; the person responsible cannot approve it; another approver does; the payment tool runs.
4. ₦8,000,000 needs two different people.
5. Revoke the agent: its next request fails at once, its delegations end.
6. Press Stop all AI: everything stops.
7. Export the receipts; change one line; the offline check fails.

## 10. Honest risks

- **Trust:** banks and government buy from established companies. Go in with a partner (Cassava, a system integrator, Galaxy Backbone's marketplace) and one reference customer.
- **Paperwork:** Bash Lucent registered with CAC; check whether NITDA's Digital Infrastructure Assurance Registration applies to software like this; expect questions about ISO 27001 and an independent penetration test.
- **Focus:** this is the fifth product. It is the AI layer of the Bash Lucent family, sharing ideas and code with Lucent Shield and Bash Cloud.
- **The name:** "ObeyMe" may sound like control over people to a ministry. Consider a public name and keep ObeyMe as the code name.
