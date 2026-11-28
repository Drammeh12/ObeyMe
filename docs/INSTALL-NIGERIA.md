# ObeyMe in Nigeria, with its own AI model

One server in a Nigerian data centre runs three things: ObeyMe, a local AI model (through Ollama) and HTTPS (through Caddy). Data at every level, including BVNs, NINs and account numbers, is answered on that server and never leaves Nigeria.

## What you need

- A server in Nigeria running Ubuntu 22.04 or 24.04, with at least 4 GB of memory (8 GB is more comfortable) and 40 GB of disk. A Lagos VPS from a Nigerian provider such as Lineserve works; a customer can use its own servers or a data centre such as Rack Centre or Galaxy Backbone.
- An address for it, for example `ng.bashcloud.io`, with a DNS **A record** pointing to the server's IP address.
- A way to reach the server's terminal. From a phone, the Termius app works.

## Install

1. In your domain's DNS settings, add an A record: name `ng`, value the server's IP address. Wait a few minutes.
2. Connect to the server (Termius: new host, the IP address, user `root`, the password from your provider).
3. Paste this line and press Enter:

```
curl -fsSL https://raw.githubusercontent.com/Drammeh12/ObeyMe/main/deploy/nigeria/install.sh | sudo bash -s -- ng.bashcloud.io "Lagos"
```

4. Wait about 5 to 10 minutes. At the end it prints the address and a one-time setup code.
5. Open `https://ng.bashcloud.io`, register your company with that code, and turn on two-step login.

The model is already connected as **assistant**, in Nigeria, up to Level 4. Apps use it through ObeyMe at `https://ng.bashcloud.io/v1` with an agent's key.

## The model

The default is `qwen2.5:1.5b` (Apache 2.0 licence), small enough for a 4 GB server. On a bigger server, give a larger model as the third value, for example `qwen2.5:7b` on a 16 GB server. A server with a GPU answers much faster.

## Keep safe

- The line `OBEYME_DATA_KEY=` in `/opt/obeyme/deploy/nigeria/.env` is the master key. Copy it somewhere safe and away from the server: backups cannot be opened without it.
- Run the same install line again to update ObeyMe. Data, keys and the model are kept.

## What runs where

| Part | Reachable from the internet? |
|---|---|
| Caddy (HTTPS, ports 80 and 443) | Yes |
| ObeyMe | Only through Caddy |
| The AI model | No: only ObeyMe can reach it |
