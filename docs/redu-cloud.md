**English** | [繁體中文](redu-cloud.zh-TW.md)

# Run it on redu.cloud

[redu.cloud](https://redu.cloud) is a cloud in the EU that coding agents operate through its MCP server: you tell your Claude Code or Codex to deploy a project, it shows you a plan with the cost, and once you approve, it deploys the project on a VM of your own and gives you a `https://<name>.redu.cloud` address. Its deploys are recipes: a `redu.md` file the agent reads, beside the files it deploys.

`deploy/redu/` holds that recipe for Harness Relay, with a `Dockerfile` and a `compose.yaml`: the newest release (the `latest-release` branch) in one container on one VM, with Claude Code and Codex installed, its data in volumes on that VM, behind redu's HTTPS. You use it from your browser, on any device, as you would on your own computer.

> **Status:** tried with Docker and a stand-in for redu's edge ([What was tried](#what-was-tried)), not yet deployed on redu.cloud itself.

## What it costs

redu bills the VM by the hour: m1.medium (2 vCPU, 4 GB RAM, 40 GB disk), the recipe's size, is about £0.028 an hour, about £20 a month; m1.large (4 vCPU, 8 GB), for a team of several agents at once, about £0.049 an hour. See [redu's prices](https://redu.cloud/pricing). It needs a card on your redu account. redu's free tier is a VM of its own, which this recipe does not use. The agents run on your own plans and keys, as everywhere.

## Steps

1. **Get the recipe**, in an empty folder:

   ```bash
   mkdir harness-relay-redu && cd harness-relay-redu
   for f in redu.md Dockerfile compose.yaml; do
     curl -fsSLO "https://raw.githubusercontent.com/Agentic-System-Lab/harness-relay/latest-release/deploy/redu/$f"
   done
   ```

2. **Add redu's MCP server to your agent**, and sign in to redu in the browser it opens (with Claude Code, `/mcp` starts the sign-in if no browser opens):

   ```bash
   claude mcp add --transport http --scope user redu https://mcp.redu.cloud/mcp --client-id redu-mcp
   # or, for Codex:
   codex mcp add redu --url https://mcp.redu.cloud/mcp --oauth-client-id redu-mcp
   ```

3. **Ask it to deploy**, from that folder: `claude "Read redu.md and deploy Harness Relay on redu."` (or the same with `codex`). It shows you the plan and the cost and waits for your yes; the build then takes a few minutes.
4. **Sign in.** The agent gives you a sign-in link on the new address, `https://relay-xxxxxxxx.redu.cloud/#code=…`, from the container's log, where the address is the container's own (`127.0.0.1`). Open it: it works once, within an hour. For another browser, sign it in from a signed-in one (**Settings → Notifications → Open on another device → Sign in another device**), or have the agent run `npm run --silent login` in the container (`sudo docker exec … npm run --silent login`).
5. **Sign the agents in.** In **Settings**: Claude Code with its link, Codex with its device code (its browser sign-in sends the browser back to `localhost`, which is your device, not the VM). Install the others with **Install** on their cards ([Installing a CLI from Settings](user-guide.md#installing-a-cli-from-settings)).
6. **Ask.** Click **New chat** and use `/work` as the working directory.

**To update** to a newer release, ask the agent to deploy the same name again: the image is built again from `latest-release`, and the volumes stay. **To remove it**, ask the agent to delete the deployment: that deletes the VM and its volumes, so your conversations, keys and sign-ins go with it. Sign the CLIs out first if you want their sessions ended too.

## What works differently there

- **No folder dialog.** It opens only for a browser on the server's own computer, so type the working directory's path.
- **No app previews.** A preview needs a domain of its own with a wildcard name ([App previews](remote-access.md#app-previews)), which a `*.redu.cloud` deploy does not have; and the container has no Docker engine for the previews that run in one.
- **No desktop app, no Tailscale.** It is the server alone (`npm start`).
- **No keyring.** API keys you type in **Settings** are kept in the database, encrypted with `data/secrets.key`, both in the `relay-data` volume.

## Safety

- **The address is public.** A codespace's address only your GitHub account can open; a redu address anyone can. Harness Relay's own sign-in is what keeps them out: a one-time code from its log, then a cookie and a key in each browser ([Architecture → Signing in](architecture.md#signing-in)). The codes are short (40 bits), and only ten wrong ones a minute are tried, so guessing one is out of reach; but anyone who finds the address can, by sending wrong codes, keep new browsers from signing in while they do (browsers signed in already go on working). Sign the browsers you need in once it is up.
- **redu's edge sees what goes through it.** It ends HTTPS before the VM, as `tailscale serve` and Codespaces do, so it sees the pages and requests, the live updates' address among them, which carries the browser's key (that key does nothing without the browser's cookie). [redu's terms and data processing agreement](https://redu.cloud/dpa) cover it.
- **Only redu's edge should reach port 8787.** The recipe has the agent check the VM's security groups and offer to close the port to the internet: on the VM's own address, sign-in codes and keys would go over plain HTTP.
- **The sandboxes work below full access.** As in a codespace, the container runs with `seccomp`, `apparmor` and `systempaths` unconfined and a TUN device, for bubblewrap and Copilot's sandbox ([OS sandboxes by platform](sandboxing.md#docker-and-dev-containers)). Without them, every agent below full access is refused. That leaves the container less isolated from the VM, which is yours alone. With full access an agent can read everything in the container: the database, `secrets.key`, the CLIs' sign-ins.
- **Your redu agent can reach it too.** The agent that deploys it can SSH into the VM through redu's MCP server, and so read the data in its volumes. Use it for Harness Relay with that in mind.

## What was tried

With Docker 29 on Ubuntu 24.04, the recipe's `Dockerfile` and `compose.yaml` (from this checkout), and nginx 1.27 in front with its stock settings and TLS on a `*.redu.cloud` name (redu's servers answer as openresty, which is nginx):

- the chat's page through the edge (200), and `GET /` on the container's own address whatever the `Host` (200, redu's health probe), while `/api` there is refused (403, the `Host` check), as is another site's `Origin`;
- signing in through the edge with the code from the log, the cookie `Secure` there;
- the live updates: held in nginx's buffers (nothing in 14 seconds) until the server sent `X-Accel-Buffering: no`, then each event at once;
- `npx tsx scripts/sandbox-check.ts` in the container: every check but the six that reach a real host passed (those six fail on the machine it was tried on, which reaches the internet only through a proxy of its own); without the container options, bubblewrap cannot start and every run below full access is refused, as it should be.

Not tried: deploying on redu.cloud itself (whether `deploy_compose` keeps the container options, whether its edge buffers the live updates, which ports its security groups open), and the CLIs' sign-ins there.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| The page opens but nothing loads, and errors say *Forbidden host* or *Forbidden origin* | The deploy's `RELAY_PUBLIC_HOST` is not the address you opened: deploy again with the name it got. |
| The chat only updates when you reload the page | Something between your browser and the server holds the live updates in its buffers: tell redu. |
| Every run below full access fails: *No permissions to create new namespace* | The container runs without `security_opt` and `devices` from `compose.yaml`: deploy again with them. |
| *Too many wrong codes* when you sign in | Someone or something sent wrong codes in the last minute: wait a minute and try again. |
