---
redu_schema: 2
repo: https://github.com/Agentic-System-Lab/harness-relay
plan:
  tool: deploy_compose
  compose_file: compose.yaml
  service: relay
  port: 8787
  vm: m1.medium (2 vCPU, 4 GB RAM, 40 GB disk); m1.large for a team of several agents
  flavor_id: "3"
  database: none (SQLite in the relay-data volume)
  hourly_cost_gbp: 0.0278
bootstrap:
  mcp: claude mcp add --transport http redu https://mcp.redu.cloud/mcp --client-id redu-mcp
  mcp_codex: codex mcp add redu --url https://mcp.redu.cloud/mcp --oauth-client-id redu-mcp
  source: harness-relay-redu
quirks:
  - "GUIDED, NOT YOLO. Harness Relay runs coding agents that can write, on a public address. Pass mode=guided: show the user the plan and the cost and WAIT for their yes before anything is provisioned."
  - "SOURCE IS UPLOAD MODE, NOT GIT. Deploy the folder this file is in (redu.md, Dockerfile, compose.yaml) as it is: prepare_upload -> run its tar+curl block -> deploy_compose with the source_token and no repo. The Dockerfile clones the latest-release branch itself, so the Harness Relay repository is never uploaded or built as a whole."
  - "GENERATE THE dname YOURSELF, in the full `relay-<8 lowercase letters or digits>.redu.cloud` form, and pass it twice: as deploy_compose's dname, and as env {RELAY_PUBLIC_HOST: <that same name>} (deploy_compose's env, which goes into the project's .env: prepare_upload leaves a .env out). compose.yaml refuses to start without it. Harness Relay answers 403 Forbidden host to every /api request made to any other name, so a bare label, which redu gives a random suffix, breaks it."
  - "deploy_compose: compose_file compose.yaml, service relay, port 8787, flavor_id '3' (m1.medium), no database (Harness Relay keeps SQLite in its own volume; pass no database, redis or qdrant)."
  - "KEEP security_opt AND devices AS THEY ARE. bubblewrap needs them in a container: without them every agent below full access is refused ('No permissions to create new namespace'). If redu drops or refuses them, say so to the user rather than removing them."
  - "HEALTH: GET / answers 200 whatever the Host. /api/* answers 403 to a request by IP: that is the Host check, expected."
  - "THE BUILD clones GitHub and installs from npm: a few minutes. No migrate_command: Harness Relay migrates its database itself when it starts."
  - "⛔ THE SIGN-IN CODE. Harness Relay has no account to claim: a browser signs in with a one-time code. The container's log has `Sign this browser in (once, within an hour): http://127.0.0.1:8787/#code=XXXX-XXXX`. Give the user the same link on the public name, https://<dname>/#code=XXXX-XXXX (the address in the log is the container's own), or the code alone to type on the page. It works once. Another one, for another browser or after the hour: `sudo docker exec <the relay container, as sudo docker ps names it> npm run --silent login` (ten minutes; it prints the container's own address too). Never write a code into redu.md, a deploy log or any other file."
  - "⛔ CHECK WHO CAN REACH PORT 8787 ON THE VM. Only redu's edge should. If the instance's security groups let the internet reach 8787 on its floating IP, tell the user and offer to remove that rule (set_instance_security_groups asks first): over plain HTTP there, sign-in codes and session keys would cross the internet unencrypted."
  - "LIVE UPDATES ARE SERVER-SENT EVENTS, sent with X-Accel-Buffering: no. If the chat only updates when the page is reloaded, redu's edge holds them in its buffers: report it to the user and to redu."
  - "THE DATA IS IN THREE NAMED VOLUMES (relay-data, relay-work, relay-home): the conversations, the API keys (encrypted with data/secrets.key), the CLIs' sign-ins and the agents' files. A redeploy of the same name keeps them. delete_deployment deletes them: ask the user first."
  - "TO UPDATE to a newer release, deploy the same name again: the image is built again from latest-release, the volumes stay."
  - "AFTER IT IS UP, the user signs the agents in from Settings in the browser: Claude Code with its link, Codex with its device code (its browser sign-in sends the browser back to localhost, which is not the VM). The other CLIs install from their cards in Settings."
---

# Harness Relay on redu

Harness Relay is a task assistant in the browser: in one chat, Claude Code, Codex and other coding-agent
CLIs work with the user and with each other. This deploys it on one redu VM, in a container, behind
redu's HTTPS at a `*.redu.cloud` name.

## What this deploys

- **Harness Relay** from the newest release (the `latest-release` branch), built on one m1.medium VM,
  port 8787, with Claude Code and Codex installed.
- Its data in named volumes on that VM: nothing else, no database server.
- A public hostname on `*.redu.cloud` with TLS. Harness Relay's own sign-in protects it: a one-time
  code from its log, then a cookie and a key for each browser.

About GBP 0.028/hour (about GBP 20 a month), billed hourly. Delete it any time.

## Deploy

Requires the redu MCP on your agent (see the bootstrap commands in the frontmatter). Then, from the
folder holding this file, the Dockerfile and compose.yaml:

    Read redu.md and deploy Harness Relay on redu.

The agent shows you the plan and the cost and waits for your approval before creating anything. More
in Harness Relay's docs: https://github.com/Agentic-System-Lab/harness-relay/blob/main/docs/redu-cloud.md
