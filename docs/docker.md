**English** | [繁體中文](docker.zh-TW.md)

# Run it with Docker

Harness Relay's server and its built UI in a container, on your own computer or on a cloud machine of yours, started with Docker Compose. The agents, your projects and the CLIs' sign-ins stay on that machine, in Docker volumes and a folder you choose. This is not the [desktop app](user-guide.md#desktop-app): there is no window, tray menu or self-update; you open the chat in your browser, as with `npm start`, and update it by building the image again, or by taking the release's newer one from [Docker Hub](#the-image-on-docker-hub), where each release also has an offline image, with voice input's files and Cua's program in it (the computer itself runs beside it: [The computer tools](#the-computer-tools)). [What works differently](#what-works-differently) lists the rest.

```mermaid
flowchart LR
  B["Your browser"] -- "http://127.0.0.1:8787<br/>(or an SSH tunnel, Tailscale, HTTPS)" --> P["127.0.0.1:8787<br/>on the machine"]
  P --> R["Harness Relay<br/>(container, user node)"]
  R --> A["agent CLIs<br/>(installed from Settings)"]
  R --- D[("data volume<br/>/data")]
  R --- H[("home volume<br/>/home/node")]
  R --- W["your folder<br/>/workspace"]
  R -. "computer tools<br/>(compose.computer.yaml)" .-> C["Cua desktop<br/>(container)"]
```

## Contents

- [What you need](#what-you-need)
- [Start it](#start-it)
- [The image on Docker Hub](#the-image-on-docker-hub)
- [Add members](#add-members)
- [Your projects](#your-projects)
- [Settings](#settings)
- [From another computer](#from-another-computer)
- [On a cloud machine](#on-a-cloud-machine)
- [The computer tools](#the-computer-tools)
- [Without internet](#without-internet)
- [The sandboxes in the container](#the-sandboxes-in-the-container)
- [Security](#security)
- [What works differently](#what-works-differently)
- [Update, back up, remove](#update-back-up-remove)
- [What was tested](#what-was-tested)

## What you need

- **Docker Engine with Compose v2** (`docker compose`) on Linux, x86_64 or arm64: the [Docker workflow](../.github/workflows/docker.yml) checks the image on both. It also runs on macOS with OrbStack (tried on arm64, with its CLIs built in); not tried on Docker Desktop, for macOS or Windows.
- **Git**, to get the repository: the image is built from it on your machine, or on [Docker Hub's image](#the-image-on-docker-hub) (`compose.yaml` and `Dockerfile` at its root).
- **About 1 GB of disk** for the image ([Wolfi](https://github.com/wolfi-dev), Chainguard's minimal Linux, with Node.js 24 from Node's own image, and Git, curl, Perl and Python for the agents' commands; for a compiler and Git over SSH, build it with `RELAY_PACKAGES="build-base openssh-client"`), and room for the CLIs you install and your projects. The browser tools' Chromium (`RELAY_PACKAGES=chromium`) takes about 0.7 GB more, the [offline image](#the-image-on-docker-hub) about 2.9 GB more, and the [computer](#the-computer-tools)'s desktop about 3.3 GB.

## Start it

```bash
git clone --branch latest-release https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
mkdir -p workspace
docker compose up -d --build
docker compose logs relay
```

`latest-release` is the newest release. If it has no `compose.yaml` yet, the release that adds it is not out: clone `main` instead (leave out `--branch latest-release`).

- **On Linux, run it as your own user** first, so that the files agents make in `workspace` are yours and not another user's: put your ids in a `.env` file beside `compose.yaml` before `docker compose up` (Compose reads it by itself; git ignores it):

  ```bash
  printf 'RELAY_UID=%s\nRELAY_GID=%s\n' "$(id -u)" "$(id -g)" > .env
  ```

  The default is 1000, the first user on most Linux systems. Root (0) is refused. On macOS and Windows, Docker Desktop gives the files to you whatever the ids, and so does OrbStack on macOS.
- **`mkdir -p workspace` first.** A folder Docker makes for a bind mount belongs to root, and the container's user could not write there. The container says so in its log when that happens.
- **The first build takes a few minutes** (it installs Harness Relay's packages and builds the UI); later builds reuse what did not change.
- **Or skip that build**: put `RELAY_BASE=agenticsystemlab/harness-relay:latest` in `.env` too. `docker compose up -d --build` then takes Harness Relay's image from Docker Hub, which the release built and checked, and builds only what is yours on it (your ids), in seconds ([The image on Docker Hub](#the-image-on-docker-hub)). Only once Docker Hub has a release: its [tags](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags) list them.

`docker compose logs relay` shows the sign-in link:

```
Harness Relay API listening on http://0.0.0.0:8787
Sign this browser in (once, within an hour): http://127.0.0.1:8787/#code=ABCD-EF12
```

Open it in a browser on the same machine. The server listens on every address inside the container, but `compose.yaml` publishes the port on `127.0.0.1` of the machine only, and the server takes only requests addressed to `localhost` or `127.0.0.1` (or a name in `RELAY_ALLOWED_HOSTS`), from browsers that signed in. For another link later (the first is used, or more than an hour old):

```bash
docker compose exec relay npm run --silent login
```

It prints a link that works once, within ten minutes, and its code, which you can also type on the sign-in page. Then open **Settings** and add a member, as in the [user guide](user-guide.md#2-sign-in-to-each-agent--settings).

## The image on Docker Hub

Each release puts two images on Docker Hub, in [`agenticsystemlab/harness-relay`](https://hub.docker.com/r/agenticsystemlab/harness-relay), each for x86_64 and arm64 (`linux/amd64`, `linux/arm64`):

- **The image**: what `docker compose` builds from the repository (the `Dockerfile`'s `relay` stage), with no agent CLI, its user `node` with Node.js's own ids (1000:1000).
- **The offline image**: the same, with what a machine without internet cannot download from Settings (the `offline` stage, about 2.9 GB more): [voice input](user-guide.md#voice-input)'s engine, its three models and speaker separation, and Cua's program for the [computer tools](#the-computer-tools). The computer itself, the desktop the agents use, does not come with it: `compose.computer.yaml` runs one beside it ([The computer tools](#the-computer-tools)). They are installed as Settings installs them, checked on each processor, and read-only in the image: Settings shows them as included, and offers to download or remove none of them. For a machine [without internet](#without-internet), or wherever you want them ready from the start.

The Release workflow builds each on each processor, checks there that it starts (and, for the offline image, that voice input transcribes with its files and that Cua is the version Settings installs), and publishes it with its provenance and SBOM; never for a release candidate. For the releases after 2026-12-12 (whose workflow attests them), each image the Release workflow publishes also has GitHub's signed build provenance (an artifact attestation), which says that this repository's Docker Hub workflow built it, from which commit: `gh attestation verify oci://docker.io/agenticsystemlab/harness-relay:latest --repo Agentic-System-Lab/harness-relay` checks it (any tag, `offline` too). Docker Hub has only the releases its [tags](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags) list: none made before these images: a release whose commit has no `Dockerfile` with both images (2026-12-11 and earlier among them) can never be published there. For a release it does not have, build from the repository, leaving `RELAY_BASE` as it is. A version's tag, once published, never changes: publishing a release again keeps it as it is.

| Tag | Is |
| --- | --- |
| `<version>` (as `YYYY-MM-DD` or `YYYY-MM-DD.N`) | that release's image, by its version |
| `latest` | the newest release's image |
| `<version>-offline` | that release's offline image |
| `offline` | the newest release's offline image |

**Build on it** (recommended), in the repository at the same release (`latest-release` is the newest), with this in `.env`:

```bash
RELAY_BASE=agenticsystemlab/harness-relay:latest
```

`agenticsystemlab/harness-relay:offline` there builds on the offline image. `docker compose up -d --build` then pulls it and builds only the `Dockerfile`'s last stage on it: your ids (`RELAY_UID`, `RELAY_GID`), your packages (`RELAY_PACKAGES`) and, for a machine without internet, agent CLIs (`RELAY_CLIS`). With none of them, it changes nothing. A newer `latest` comes with `docker compose build --pull` ([Update](#update-back-up-remove)); a version in its place (`agenticsystemlab/harness-relay:<version>`, one its tags list) stays until you change it. From the repository alone, `RELAY_BASE=offline` builds the offline image's stage itself, downloading its files.

**Or run it as it is**, building nothing, with `compose.yaml` alone (and, on Ubuntu 23.10 and later, `docker/harness-relay.apparmor`: [The sandboxes in the container](#the-sandboxes-in-the-container)), with this in `.env`:

```bash
RELAY_IMAGE=agenticsystemlab/harness-relay:latest
```

and `docker compose up -d --no-build` (`docker compose pull` first, for a newer one). It runs as 1000:1000: on Linux, give it the workspace (`sudo chown 1000:1000 workspace`) unless that is you. `RELAY_UID`, `RELAY_GID`, `RELAY_PACKAGES` and `RELAY_CLIS` change nothing then, as they are built. The members you install from Settings work the same either way.

## Add members

The image has no agent CLI: you choose which to install. (For a machine without internet, build one that comes with them: [Without internet](#without-internet).)

- **From Settings** (recommended): **Settings → Members**, the CLI's card, **Install <CLI>**. Harness Relay puts it in the data volume (`/data/clis/<cli>`), so it stays across restarts and rebuilds, and can update or roll it back there ([Installing a CLI from Settings](user-guide.md#installing-a-cli-from-settings)).
- **In the container's shell**: `docker compose exec relay bash`, then `npm install -g <package>` or a maker's installer. These go into the home volume (`/home/node/.npm-global`, `/home/node/.local/bin`), which is on the `PATH`, and stay too.

**Signing in** happens in the container, where no browser opens. Pick the methods that show a link or a code, as from a phone ([Use it from your phone → step 3](remote-access.md#3-open-it-on-your-phone)): Codex's *ChatGPT device code* and Grok's *xAI device code*, not their browser sign-in options; Copilot's *GitHub account (device code)*; and Antigravity's link. The CLIs keep their sign-ins in the home volume.

There is no system keyring in a container:

- **API keys** you save in Settings are kept in the database, encrypted with the key in `/data/secrets.key`, as on a Linux server without a desktop ([API keys](user-guide.md#api-keys-optional)). Agents below full access can read neither.
- **Copilot**'s device sign-in cannot keep its token without a keyring (*Login succeeded, but the token was not saved…*): set `"storeTokenPlaintext": true` in `/home/node/.copilot/settings.json` and sign in again, or save a fine-grained GitHub token with the "Copilot Requests" permission as its API key.
- **Antigravity**'s Google sign-in is kept in a keyring too: give it a Gemini API key instead.

To give a CLI a key from the environment instead (`ANTHROPIC_API_KEY`, say), see [Settings](#settings): each model key goes only to its own CLI ([Environment variables](user-guide.md#environment-variables)).

## Your projects

The folder `RELAY_WORKSPACE` names (`./workspace` beside `compose.yaml` by default) is `/workspace` in the container, New chat's default working directory. Put your projects in it (`git clone` into it on the machine, or from the container's shell), and pick one in New chat by typing its path, such as `/workspace/my-app`: the container has no folder dialog.

To give the agents more folders, mount them in a `compose.override.yaml` beside `compose.yaml` (Compose adds it to `compose.yaml` by itself; git ignores it):

```yaml
services:
  relay:
    volumes:
      - /srv/repos:/repos
```

Each folder must be writable by the container's user for edit mode ([Start it](#start-it), `RELAY_UID`). Harness Relay keeps its snapshots and worktrees in its data volume, never in your repositories' `.git`.

## Settings

Put these in the `.env` file beside `compose.yaml`, then run `docker compose up -d` (add `--build` for those marked *build*):

| Variable | Default | What it does |
| --- | --- | --- |
| `RELAY_PORT` | `8787` | The port, on `127.0.0.1` of the machine and in the container |
| `RELAY_WORKSPACE` | `./workspace` | The folder of the machine mounted at `/workspace` |
| `RELAY_BASE` | `relay` | The image to build on (*build*): Docker Hub's `agenticsystemlab/harness-relay:<version>` or `:latest` (`:<version>-offline` or `:offline` for the offline image), instead of building it from the repository (`relay`, the `Dockerfile`'s own stage; `offline` for the offline image's) ([The image on Docker Hub](#the-image-on-docker-hub)) |
| `RELAY_UID`, `RELAY_GID` | `1000` | The ids of the user the container runs as (*build*) |
| `RELAY_ALLOWED_HOSTS` | | Other names the server answers to, comma-separated: a tailnet name, or your HTTPS reverse proxy's ([From another computer](#from-another-computer)) |
| `RELAY_APPARMOR` | `unconfined` | The container's AppArmor profile: `harness-relay` on Ubuntu 23.10 and later, once it is loaded ([The sandboxes in the container](#the-sandboxes-in-the-container)) |
| `RELAY_PACKAGES` | | Packages to add to the image, space-separated, as Wolfi names them (*build*): `chromium` for the [browser tools](user-guide.md#common-apps), which Settings cannot install in the container: their own Chromium, Chrome for Testing at the version Harness Relay's end-to-end tests run (158 for this release), with the libraries it loads and fonts for Latin text, for Chinese, Japanese and Korean, and for emoji, in place of Wolfi's chromium package, which is months behind Chromium's releases; `build-base` for a compiler (gcc, make), `openssh-client` for Git over SSH; or what else your projects' commands need. `docker run --rm cgr.dev/chainguard/wolfi-base sh -c 'apk update -q && apk search <name>'` finds one. `RELAY_APT_PACKAGES`, its name before, adds them too; on a Debian base (`RELAY_BASE` an image Docker Hub had before Wolfi), with apt |
| `RELAY_CLIS` | | Agent CLIs the image comes with, for a machine without internet (*build*): `all`, or some of `claude codex copilot opencode goose cline openhands pi` ([Without internet](#without-internet)) |
| `RELAY_IMAGE` | `harness-relay:local` | The image's name, or its name in your registry; Docker Hub's, to run it as it is ([The image on Docker Hub](#the-image-on-docker-hub)) |
| `RELAY_COMPUTER_TOKEN` | | With `compose.computer.yaml`: the token Harness Relay gives the computer beside it (required there; a long random one) ([The computer tools](#the-computer-tools)) |
| `RELAY_COMPUTER_IMAGE` | Cua's `ghcr.io/trycua/linux:24.04`, by its digest | With `compose.computer.yaml`: the computer's desktop image, such as your registry's copy of it ([The computer tools](#the-computer-tools)) |

Any other of the server's variables ([Environment variables](user-guide.md#environment-variables), the [developer guide's list](developer-guide.md#environment-variables)) goes under `environment:` in `compose.override.yaml`:

```yaml
services:
  relay:
    environment:
      ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY}
      RELAY_PREVIEW_DOMAIN: preview.example.net
```

Leave `HOST`, `PORT`, `RELAY_DATA_DIR`, `RELAY_DEFAULT_CWD` and `RELAY_KEYRING` as the image sets them. A key in the environment reaches the container's environment, which `docker inspect` shows to anyone who may use Docker on the machine; a key saved in Settings does not.

**Two on one machine** (the image and the offline image, say): give the second a Compose project of its own (`-p`, which also names its volumes, `<project>_data` and `<project>_home`), a port and a workspace. Values in the shell win over `.env`, which both read:

```bash
mkdir -p "$HOME/relay-offline"
RELAY_BASE=offline RELAY_IMAGE=harness-relay:offline RELAY_PORT=8788 RELAY_WORKSPACE="$HOME/relay-offline" \
  docker compose -p harness-relay-offline up -d --build
docker compose -p harness-relay-offline logs relay
```

Every later command for it takes `-p harness-relay-offline` (and `-f compose.yaml -f compose.computer.yaml` for its computer); those that build or make its container (`build`, `up`) take the same variables again, or Compose makes it from `.env` alone, with the other one's image and port. A browser keeps one sign-in for each host name, whatever the port: open one at `127.0.0.1` and the other at `localhost` (`http://localhost:8788/#code=…`), or signing in to one signs the browser out of the other.

## From another computer

The port is on `127.0.0.1` of the machine only. Never publish it on every address over plain HTTP (`0.0.0.0:8787:8787`): anyone who reached it could try sign-in codes against agents that can write, and read the chat on the way. Instead:

- **An SSH tunnel**, from your own computer: `ssh -N -L 8787:127.0.0.1:8787 you@machine`, then open the sign-in link on your computer as printed (`http://127.0.0.1:8787/#code=…`). Nothing else to set up.
- **Tailscale** on the machine (not in the container), as in [Use it from your phone](remote-access.md#1-share-the-server-with-your-tailnet): `tailscale serve --bg 8787` shares it with your tailnet over HTTPS; put the name it prints in `.env` (`RELAY_ALLOWED_HOSTS=machine.tail1234.ts.net`) and run `docker compose up -d`. Open `https://machine.tail1234.ts.net`, and type the code `docker compose exec relay npm run --silent login` prints on the sign-in page. Settings' **Sign in another device** cannot find Tailscale from inside the container: use that code instead.
- **An HTTPS reverse proxy** on the machine, in front of `127.0.0.1:8787`, keeping the request's `Host` and not buffering Server-Sent Events. With [Caddy](https://caddyserver.com), which does both by itself:

  ```
  relay.example.com {
    reverse_proxy 127.0.0.1:8787
  }
  ```

  Then `RELAY_ALLOWED_HOSTS=relay.example.com`. With nginx, set `proxy_set_header Host $host;` and `proxy_buffering off;`. This puts the sign-in page on the internet: limit who can reach it (a VPN, the provider's firewall, or the proxy's own sign-in) rather than rely on the sign-in codes alone.

## On a cloud machine

Any Linux virtual machine with Docker will do, from any provider: run the same commands there, and reach it from your computer as in [From another computer](#from-another-computer). Some things to know:

- **Size**: the agents run there, each turn a CLI and the commands it runs; 2 CPUs and 4 GB of memory is a start for one or two at a time (not measured).
- **Ubuntu 23.10 and later** (including 24.04, the image of many providers) restrict user namespaces with AppArmor; see [The sandboxes in the container](#the-sandboxes-in-the-container) for what the machine needs.
- **A tool that runs Compose files on your machine** (a self-hosted platform such as Coolify, Dokploy in its Compose mode, or Portainer's stacks) can run `compose.yaml` as long as it keeps its `security_opt`, `devices` and volumes; one that drops them leaves the sandboxes without what they need. Not tried with any of them.
- **Platforms that run a container for you** (Cloud Run, AWS Fargate, Azure Container Apps, Railway, Render and the like) generally do not let a container turn off seccomp and AppArmor or get `/dev/net/tun`, and some have no lasting disk: there the sandboxes cannot work, so only full access would, with the container as the only boundary. Harness Relay was not tried on any of them, and is not meant to be: use a virtual machine.

## The computer tools

The [computer](user-guide.md#the-chats-computer-cua) is a Linux desktop the agents and you use together. Outside a container, Harness Relay makes one for each working directory with the machine's own Docker, which the container does not have ([What works differently](#what-works-differently)). In Docker, Compose runs one desktop beside it instead, which every chat uses: `compose.computer.yaml` adds it, Cua's own Linux desktop image (`ghcr.io/trycua/linux:24.04`, pinned by its digest; about 1.4 GB to download), with no port published. Harness Relay reaches it on Compose's network (`RELAY_COMPUTER=direct:computer:3211`) with a token you make, which both get as a Compose secret.

1. Make the token, once, into `.env`:

   ```bash
   echo "RELAY_COMPUTER_TOKEN=$(openssl rand -hex 32)" >> .env
   ```

2. Start both, with both files (or put `COMPOSE_FILE=compose.yaml:compose.computer.yaml` in `.env`, so that plain `docker compose` takes both):

   ```bash
   docker compose -f compose.yaml -f compose.computer.yaml up -d
   ```

3. Harness Relay still needs Cua's program, which drives the desktop: install it in **Settings → Tools → Development and browsing → Computer (Cua)** (the offline image comes with it), and choose there the members that may use the computer.

Settings' Computer (Cua) row then names **The computer beside Harness Relay** and its address, without a desktop image to download or a computer per folder, and **Check the connection** says whether it answers. In a chat's computer panel it is **Connect** and **Disconnect** rather than Start and Turn off: Harness Relay only connects to it, and never makes, suspends or deletes it; Compose starts and stops it with Harness Relay. What differs from a computer per folder:

- **Every chat shares it**, whatever its working directory: its files, the programs installed in it and what was signed in to there, and who has control (take control in one chat, and the agents of all of them wait).
- **No Cua viewer**: the chat's panel shows it and takes your clicks and keys; Cua's own viewer does not open for it.
- **Its files** live in its container: a new one (`docker compose -f compose.yaml -f compose.computer.yaml up -d --force-recreate computer`, or a newer image) starts empty. Have the members copy what you want to keep into a working directory first (`computer_download`).
- **Its network**: it reaches what the machine's containers reach, the internet included, for its Firefox. On Compose's network it can reach Harness Relay's port too, as anything there can; the server still answers only signed-in browsers that address it by its own names.
- **Its token**: Harness Relay reads it from its file (`RELAY_COMPUTER_TOKEN_FILE`, the secret at `/run/secrets/relay_computer_token`) into Cua's program alone, never into an environment that agents' commands inherit, and below full access the sandboxes keep the file from agents. An agent with full access can read it, and drive the computer with it, as it could through the computer tools anyway.
- **A new token**: put it in `.env` in place of the old one and make both containers again (`docker compose -f compose.yaml -f compose.computer.yaml up -d --force-recreate`): each takes it only when it is made, and the computer's files go with its container.

## Without internet

For a machine that cannot reach the internet, but reaches a model server of yours (vLLM, Ollama, LM Studio, llama.cpp, or any server with an OpenAI-compatible API) and a Docker registry on its network: build the image on a machine that can, on the [offline image](#the-image-on-docker-hub) (voice input's files and Cua) with the agent CLIs added, push it to the registry, and pull it there. Nothing else is downloaded once it runs.

**What runs there**: the CLIs that need no service of their maker's on your own model server ([Model connections](user-guide.md#model-connections)).

| CLI | Without internet | What its model server must serve |
| --- | --- | --- |
| OpenCode, Goose, Cline, OpenHands, Pi | Yes: they run on your model connections only (OpenCode with full access only, as on any Linux: [Open agents → OpenCode](open-agents.md#opencode)) | Chat Completions (`/v1/chat/completions`) |
| Claude Code | Yes, with no sign-in | Anthropic Messages (`/v1/messages`) |
| Codex | Yes, with no sign-in | Responses (`/v1/responses`) |
| Copilot | Yes: on your models it runs offline and never reaches GitHub | Chat Completions |
| Grok | No: it needs its own sign-in to start | |
| Antigravity, Muse Code | No: their models run on their own services only | |

vLLM, Ollama, LM Studio and llama.cpp serve all three. A server that serves Chat Completions only runs Copilot and the open agents.

**1. On a machine with internet**, with the same processor as the one without (x86_64 or arm64), in this repository at the release you take (`latest-release`, or `git checkout <version>`), put in `.env`, with that release's version, one its [tags](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags) list, for `<version>`:

```bash
RELAY_BASE=agenticsystemlab/harness-relay:<version>-offline
RELAY_CLIS=all
RELAY_IMAGE=registry.example.internal/harness-relay:<version>
RELAY_UID=1000
RELAY_GID=1000
```

then build the image and push it (`docker login registry.example.internal` first, if your registry asks):

```bash
docker compose build
docker compose push
```

- `RELAY_BASE`: [Docker Hub's offline image](#the-image-on-docker-hub) of that release, with voice input's engine, models and speaker separation, and Cua. The build adds the CLIs and your ids to it and builds nothing else. `agenticsystemlab/harness-relay:<version>` is the same without them, about 2.9 GB smaller; `offline` builds the offline image from the repository instead.
- `RELAY_CLIS`: `all`, or some of `claude codex copilot opencode goose cline openhands pi`, separated by spaces or commas; `all` adds about 2.7 GB to the image (OpenHands, with its own Python, 0.8 GB of it). Each is installed as Settings installs it, by the base image's own Harness Relay, at the version that release was checked with, into `/opt/relay-clis`, on the `PATH`. They are read-only for the container's user and never update themselves: a newer one comes with the next image. Grok, Antigravity and Muse Code cannot come with it (the build stops and says so).
- `RELAY_UID`, `RELAY_GID`: the ids of the user who owns the workspace on the machine *without* internet (`id -u`, `id -g` there), as the image is built with them ([Start it](#start-it)).
- `RELAY_IMAGE`: the image's name in your registry, with a tag of its own for each build, so that the machine without internet can go back to the one before.
- Without a registry: `docker save registry.example.internal/harness-relay:<version> | gzip > relay.tar.gz`, carry the file over, and `docker load -i relay.tar.gz` there.

For the [computer tools](#the-computer-tools), take Cua's desktop image over too, for the same processor, under a name of your registry's, and add it and the computer's token to `.env` (on both machines):

```bash
docker pull ghcr.io/trycua/linux:24.04@sha256:b5f4912eb32839b2bd86bb37dc8c601e06b6dac0e11888ce7882dae0cec18eed
docker tag ghcr.io/trycua/linux:24.04@sha256:b5f4912eb32839b2bd86bb37dc8c601e06b6dac0e11888ce7882dae0cec18eed registry.example.internal/cua-linux:24.04
docker push registry.example.internal/cua-linux:24.04
```

```bash
COMPOSE_FILE=compose.yaml:compose.computer.yaml
RELAY_COMPUTER_IMAGE=registry.example.internal/cua-linux:24.04
RELAY_COMPUTER_TOKEN=…   # openssl rand -hex 32
```

**2. On the machine without internet**, with a copy of this repository (`compose.yaml`, `compose.computer.yaml` and `docker/` are what it needs) and the same `.env`:

```bash
mkdir -p workspace
docker compose pull
docker compose up -d --no-build
docker compose logs relay
```

Never `--build` there: the build downloads images and packages, and fails without the internet. The rest is as in [Start it](#start-it): the sign-in link in the log, the AppArmor profile on Ubuntu 23.10 and later ([The sandboxes in the container](#the-sandboxes-in-the-container)).

**3. In Settings**, once signed in:

1. **Settings → Members → Model connections → Custom endpoints → ＋ Add endpoint**: your model server's address as the container reaches it, such as `http://10.0.0.5:8000/v1`, then **Load models**, tick them, and **Save**. `localhost` is the container itself, not the machine: for a model server on the same machine, add `host.docker.internal` to the container in `compose.override.yaml`, and have the server listen on more than `127.0.0.1` (Ollama: `OLLAMA_HOST=0.0.0.0`):

   ```yaml
   services:
     relay:
       extra_hosts:
         - host.docker.internal:host-gateway
   ```

   and use `http://host.docker.internal:11434/v1` (Ollama's port).
2. Each member's model, or each CLI's default model in its card, from **Your own endpoints** in the model menu. Claude Code, Codex and Copilot need no sign-in for them, but their cards still say they are not signed in, and so [Auto team](user-guide.md#auto-team) leaves them out and staffs the open agents: give them to members in a team you set yourself, or in a template.
3. The **lead member** (**Settings → Members → Lead member**): once your model server is added, Harness Relay takes the first member ready that can run the lead's turns, which are read-only: Goose, on your server's first model (OpenCode runs on Linux only with full access, and Claude Code, Codex and Copilot count as not signed in). Change it there to another open agent, or to another of your models, if you like.

**What does not work without internet**: whatever reaches a service on the internet. Sharing (GitHub gists), Common apps (mail, calendar, Drive, Slack, GitHub), publishing an app, the browser tools on sites outside your network, the agents' own web search, installing or updating a CLI from Settings, and [app previews](user-guide.md#previewing-an-app) of npm projects, which fetch their packages. On the image without voice input's files, its local engine and models too (they are downloaded; a speech model on your own server works, from Model connections). With the offline image, voice input and meeting notes work as they are, speaker separation included, and the computer tools with its desktop beside it.

**Updating**: on the machine with internet, in the repository at the new release, put its version in `RELAY_BASE` and `RELAY_IMAGE`, build and push (and the desktop image again when `compose.computer.yaml` names a newer one); put the new `RELAY_IMAGE` on the machine without, and run `docker compose pull` and `docker compose up -d --no-build` again. The volumes and your workspace stay.

## The sandboxes in the container

Below full access, the agents' commands run in an OS sandbox, which on Linux is bubblewrap ([OS sandboxes by platform](sandboxing.md#docker-and-dev-containers)). The image has what they need (bubblewrap, socat and ripgrep; slirp4netns, iproute2 and iptables for Copilot's), and `compose.yaml` gives the container what bubblewrap needs, as the [dev container](codespaces.md) does: `seccomp`, `apparmor` and `systempaths` unconfined (user namespaces, and a fresh `/proc`), and `/dev/net/tun` for Copilot's network. Without them, `bwrap` stops with *No permissions to create new namespace*, and every command below full access fails, closed.

To check Harness Relay's own sandbox in the running container:

```bash
docker compose exec relay npx tsx scripts/sandbox-check.ts
```

**On Ubuntu 23.10 and later**, AppArmor keeps programs it does not confine from making user namespaces as they would (`sysctl kernel.apparmor_restrict_unprivileged_userns` is `1`), and `apparmor=unconfined` leaves the container's programs unconfined: there the check fails with *bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted*. Give the container an AppArmor profile of its own, [`docker/harness-relay.apparmor`](../docker/harness-relay.apparmor): as unconfined as `compose.yaml`'s, but allowed to make user namespaces, and only for this container. Load it on the machine (not in the container; it stays loaded across restarts), name it in `.env`, and start the container again:

```bash
sudo install -m 644 docker/harness-relay.apparmor /etc/apparmor.d/harness-relay
sudo apparmor_parser -r /etc/apparmor.d/harness-relay
echo 'RELAY_APPARMOR=harness-relay' >> .env
docker compose up -d
```

The image keeps its bubblewrap at `/usr/local/bin/bwrap` (`/usr/bin/bwrap` is a link to it), because AppArmor matches a program by the path it runs from: a profile the machine has for its own `/usr/bin/bwrap` would apply to a container's too. Newer Ubuntu releases ship one (`bwrap-userns-restrict`, loaded on GitHub's Ubuntu 26.04 runner) that leaves what bwrap starts without capabilities, so the namespace Harness Relay's sandbox makes inside bubblewrap's is refused (*apply-seccomp: … nested userns is capability-restricted*), whatever the container's profile says; and the profile for `/usr/bin/bwrap` that [OS sandboxes by platform → On Linux](sandboxing.md#on-linux) gives would not reach the container. Neither needs changing for the container.

Lifting the restriction for every program instead (`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, until the next restart) was not tried with this image.

**Rather not loosen the container?** Replace those options in `compose.override.yaml` (Compose 2.24.4 or later):

```yaml
services:
  relay:
    security_opt: !override ['no-new-privileges=true']
    devices: !reset []
```

Then no sandbox can start, and only conversations with full access work: the container is the only boundary between the agents and the machine.

## Security

- **Only your browsers**: the port is on `127.0.0.1` of the machine, the server checks each request's `Host` and `Origin`, and takes only browsers signed in with a one-time code ([Architecture → Security](architecture.md#security)).
- **Not root**: everything runs as the image's own user (`node`, with your ids), without `sudo`, with `no-new-privileges`, and Harness Relay's own files in the image (`/app`) belong to root and cannot be changed by it. Claude Code refuses full access as root, and the entrypoint warns when the container is made to run as root.
- **What the container options cost**: with seccomp and AppArmor unconfined, a program in the container may make every system call and user namespaces; that is what bubblewrap needs, and it also leaves more of the kernel within reach of the agents' commands than Docker's defaults do. The container gets no capabilities beyond Docker's defaults, no `privileged`, and not the Docker socket (an agent with it would have the machine). Run it on a machine you use for this, not one that holds other people's data.
- **Full access**: an agent with full access can do anything the container's user can: read and change your workspace, the CLIs' sign-ins in the home volume, the database and `secrets.key` in the data volume (and so your saved API keys), and reach the network. Below full access, the sandboxes keep the data folder and the database from agents ([What agents may not read or write](sandboxing.md#what-agents-may-not-read-or-write)).
- **Your data**: the data volume holds the database and the key its secrets are encrypted with; the home volume holds the CLIs' sign-ins. Anyone who can use Docker on the machine (the `docker` group is root's equal) can read both.
- **Known vulnerabilities**: each release builds the images again with their packages' newest versions. The project scans the published images every day and keeps an issue for their fixable vulnerabilities, one for each place they come from, and lists them in the repository's code scanning alerts too ([developer guide](developer-guide.md#continuous-integration), the security watch); `docker compose pull` (or `--build --pull`) takes a newer release's.
- **The computer beside it** ([The computer tools](#the-computer-tools)): a container of its own with Docker's default options and `no-new-privileges`, no port published, no Docker socket; Harness Relay reaches it only with its token, a file that the sandboxes keep from agents below full access, read into Cua's own processes' environment alone ([Sandboxing](sandboxing.md#the-chats-computer) says what that leaves).

## What works differently

- **No desktop app**: no window, tray menu, open at login, keep awake, **Share with your phone (Tailscale)…** or self-update; [Update](#update-back-up-remove) by building it again, or by pulling a newer one. Settings' version card says `source`, without a commit (the image has no `.git`).
- **No folder dialog**: type the working directory's path in New chat.
- **No administrator rights**: Settings cannot install system packages in the container. What the sandboxes need is in the image already; for the browser tools, build it with `RELAY_PACKAGES=chromium`, and for a compiler (native npm or pip packages without a prebuilt one) or Git over SSH, with `build-base` and `openssh-client`, which the image leaves out to keep what it has to keep patched small.
- **No Docker inside**: what needs a Docker engine does not work in the container, and the Docker socket is not given to it on purpose: [app previews](user-guide.md#previewing-an-app) of npm projects, `Dockerfile`s and Compose files (a static site's preview works), and a [computer](user-guide.md#the-chats-computer-cua) for each folder: [The computer tools](#the-computer-tools) runs one beside it instead.
- **Previews in Safari**: Safari keeps no secure cookie on plain-HTTP `*.localhost`, and the fallback Harness Relay has for it takes only connections from the server's own loopback, which a published port is not, so a preview may not open in Safari (from the code; not tried). Chrome, Edge and Firefox are not affected.
- **Copilot and Antigravity** need another way to sign in ([Add members](#add-members)).

## Update, back up, remove

**Update** to the newest release:

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
```

Each release moves `latest-release` forward. `--pull` takes the newest image the build starts from: Docker Hub's `latest`, when `RELAY_BASE` names it (with a version there, put the new release's in its place first), else Wolfi's and Node.js's images, with the updates they have. Running Docker Hub's image as it is: `docker compose pull`, then `docker compose up -d --no-build`. With the computer tools, each command takes `-f compose.yaml -f compose.computer.yaml` too, unless `COMPOSE_FILE` in `.env` names both. Should `git pull` ever refuse, `git fetch origin latest-release && git reset --hard FETCH_HEAD` takes the release as it is (your `.env` and `compose.override.yaml` are not in git, and stay). The volumes and your workspace stay. Agents at work stop with the old container, and their runs carry on once it is back, as after any restart of the server ([Architecture → Failed turns and a stopped server](architecture.md#failed-turns-and-a-stopped-server)). The CLIs installed from Settings stay in the data volume: update them from their cards.

From the release after 2026-12-11.1 on, the image is built on Wolfi, Chainguard's minimal Linux, with every update it has when it is built, instead of Debian 12's full Node.js image, in which scanners found hundreds of known vulnerabilities. Your conversations, sign-ins and the CLIs Settings installed stay, in their volumes; what changes:

- **Your packages are Wolfi's**, installed with apk: `RELAY_PACKAGES` takes Wolfi's names, mostly Debian's (`openssh-client`, `git-lfs`), not always (`build-base` for `build-essential`). `RELAY_APT_PACKAGES`, its name before, still works, with Wolfi's names.
- **`chromium` is the browser tools' own Chromium**: Chrome for Testing, the version the end-to-end tests run (158), rather than a distribution's package (Debian's was 156, Wolfi's is 149), at `/usr/bin/chromium` as before, for the browser tools and for agents' commands, with fonts for Chinese, Japanese and Korean and for emoji, which Debian's came without (DejaVu alone).
- **Less comes with it**: no compiler (gcc, make), ssh, wget, `file`, `patch`, gpg, Mercurial, Subversion, ImageMagick, `pkg-config` nor libraries' headers, which the full image had. If your agents use them, add them when you update, for example `RELAY_PACKAGES="build-base openssh-client wget file patch gnupg"` in `.env`, then `docker compose up -d --build`.
- **Python is 3.13** (3.11 before): a virtual environment made with the old one (in your workspace, or in the home volume) needs making again; a program installed in the home volume with `npm install -g` or `pip install --user` that loads a library the full image had may need it added, or installing again.

**Back up** the two volumes (stop it first, so that the database is not being written):

```bash
docker compose stop
docker run --rm -v harness-relay_data:/data -v harness-relay_home:/home/node -v "$PWD":/backup debian:bookworm-slim \
  tar czf /backup/relay-backup.tgz /data /home/node
docker compose start
```

The archive holds `secrets.key` with the database it unlocks, and the CLIs' sign-ins: keep it as private as the machine.

**Remove** it: `docker compose down` stops and removes the container and keeps the volumes; `docker compose down -v` deletes the volumes too (the conversations, keys and sign-ins). Your workspace folder stays either way. `docker image rm harness-relay:local` removes the image (and `docker image rm agenticsystemlab/harness-relay:latest` Docker Hub's, `:offline` its offline image). With the computer tools, `docker compose -f compose.yaml -f compose.computer.yaml down` removes the computer's container too, and everything in it.

## What was tested

The image on Wolfi, on 12 December 2026, on macOS (arm64) with OrbStack (Docker Engine 29.8, Compose 5.5):

- Built with `RELAY_PACKAGES=chromium`, `node scripts/docker/check.ts` passed all 23 checks: the image's own checks below, Copilot's sandbox's `iptables` on the nf_tables backend, Chrome for Testing 158.0.8127.18 at `/usr/bin/chromium`, and the browser tools opening a page of their own, following a link, taking a screenshot and opening `https://example.com` through their proxy, as the container's user with Chromium in its own sandbox. Harness Relay's own sandbox check in it passed all 79 of its checks. The image is 869 MB without the browser, 1.6 GB with it.
- Trivy found no known vulnerability in Wolfi's packages, the browser's libraries included; it found 22 High and 6 Medium in the packages npm itself ships (`tar`, `glob`, `minimatch`), fixed only in their new majors, which no npm release takes yet (npm 12.2.3 bundles the same versions). (In the Debian image of 2026-12-11.1: 22 Critical and 775 High.)
- From Settings, all twelve CLIs installed from their cards. On a model server on another machine of the network (Gemma 4 26B on Ollama), the eight that run on a model connection (Claude Code, Codex, Copilot, OpenCode, Goose, Cline, OpenHands, Pi) answered a question, and each, in Edit, wrote a file and ran a command in its sandbox; Grok does not start without its own xAI sign-in. Copilot's sandbox refused every command until its `iptables` was on the nf_tables backend, as the image now has it.
- Voice input's engine and its `small` model installed from Settings, and a recording transcribed in 6 seconds.
- Cua 0.31.7 installed from Settings; with the computer beside it (`compose.computer.yaml`), a chat connected to it in 2 seconds, got its screen and sent a file in and back.

The entries below were tested with the image on Debian, before it moved to Wolfi.

On 10 December 2026, on Linux (x86_64, kernel 6.18) with Docker Engine 29.9 and Compose 5.7:

- `node scripts/docker/check.ts` passed all its checks: the image builds and starts healthy, prints a sign-in link on `127.0.0.1` and the published port, signs a browser in with its code and refuses a request addressed to another name, `npm run login` prints a link without `npm run dev`'s, it runs as the given ids and not root, cannot change `/app` and has no `NODE_ENV`, writes the workspace as its owner, keeps the sign-in across a restart, stops cleanly in under a second, and says how to fix a data folder it cannot write.
- The chat opened in Chromium through the sign-in link, signed in.
- `scripts/sandbox-check.ts` in the container, in `/workspace` as `scripts/docker/check.ts` runs it, passed 72 of its 78 checks, and listed the agent's memory among what it skipped: that machine's kernel has no Yama, so a command reads its agent's memory there in the sandbox or not ([Sandboxing → What the sandboxes do not cover](sandboxing.md#what-the-sandboxes-do-not-cover)). Of the other six, two failed on that machine outside Docker too, because it reaches the internet only through a proxy whose certificate the check does not know, and four needed a direct connection to the internet, which that machine's containers do not have. Run in the container's own `/tmp` instead, on its overlay file system, the slowest project-secrets case took longer than its 20 seconds (20.4 and 22.1 in two runs; 3.3 in `/workspace`).
- Without the container options, `bwrap` stopped with *No permissions to create new namespace*.
- Built with `RELAY_APT_PACKAGES=chromium`, the browser tools' own tests that start a real browser (`test/browser.test.ts`, 21 of them) passed in the container, as its user and with `compose.yaml`'s options, Chromium in its own sandbox.

The image for a machine without internet, on 11 December 2026, on macOS (arm64) with OrbStack (Docker Engine 29.8, Compose 5.5):

- Built with `RELAY_CLIS=all`: each of the eight CLIs at the version this release was checked with, in about four minutes of the build (Goose's and OpenHands' downloads the longest), the image 4.3 GB. In it, each answers `--version` as the container's user, who cannot write `/opt/relay-clis`.
- `node scripts/docker/check.ts --offline` passed all 29 checks: the image's own checks above, then, on a Compose network that reaches nothing else: npm's registry and a bare address refused, the scripted model beside it reached, the eight CLIs on the `PATH`, the model taken as an endpoint, Goose adopted as the lead member, and each of the eight answering a turn on that model within 6 seconds, read-only (OpenCode with full access), the other open agents in Harness Relay's own sandbox.
- With that model replaced by a forwarder to a real OpenAI-compatible server on another machine of the network (Qwen4 35B-A3B), the container still reaching nothing on the internet: the lead member, Goose as adopted, designed a team of three for a question, and they answered on that server.
- `docker compose push` to a registry on the same machine, the image then removed, `docker compose pull` and `docker compose up -d --no-build`: it started healthy, with its CLIs, and printed a sign-in link. (`up --no-build` alone also pulls an image that is missing.)

On GitHub's Ubuntu 26.04 runner (x86_64, its image of 29 November 2026), the [Docker workflow](../.github/workflows/docker.yml) builds the image and runs the same check for each change to what the image is made of. There, with `kernel.apparmor_restrict_unprivileged_userns` at `1` and Ubuntu's own profile for `/usr/bin/bwrap` loaded: with `apparmor=unconfined` the sandbox did not start (*Failed RTM_NEWADDR*); with `RELAY_APPARMOR=harness-relay` it did, also once AppArmor had loaded its profiles again as at a restart, and `scripts/docker/check.ts` passed all 17 checks, the sandbox check's 80 included (the agent's memory refused there, by Yama). Before the image kept bubblewrap at `/usr/local/bin`, its sandbox did not start there with the container's profile nor with the restriction lifted (*nested userns is capability-restricted*), only with Ubuntu's profile replaced.

The image for a machine without internet, on 11 December 2026, on that runner and on GitHub's Arm runner (Ubuntu 24.04, arm64, its image of 7 December 2026, `kernel.apparmor_restrict_unprivileged_userns` at `1` there too): the workflow's second job builds it on the offline image with `RELAY_CLIS=all`, the eight CLIs in 40 to 50 seconds of the build, runs it with `compose.computer.yaml`, and `scripts/docker/check.ts --offline` passed all 40 checks on both, with `RELAY_APPARMOR=harness-relay`:

- the 29 above, Goose adopted as the lead member and the open agents' turns in Harness Relay's own sandbox;
- voice input's engine, its three models and speaker separation provided, a recording transcribed with them (in 5 to 10 seconds on x86_64, 26 to 27 on arm64), an install refused, Cua 0.31.7 at the version Settings installs, and those folders read-only for the container's user;
- the Cua desktop beside it (`ghcr.io/trycua/linux`) connected to in 2 seconds, its screen in the chat's panel, a file sent into it and back unchanged with Cua's `sb cp`, and its token, given in the env file as `.env` gives it, in no process's command line and in no environment but the `cua` processes' (the agents' looked at while they answered; the sandbox's seccomp helper, which keeps itself unreadable until it starts the command it wraps, named rather than read).

Their first run found the folders voice input's engines came in owned by user 1001, as their archives had them, which is the runner's user and so the container's (`RELAY_UID`): it could write them. The image now gives them, and the CLIs' folder, to root before making them read-only. That job runs for the same changes, each push to `main` and by hand.

The publishing jobs are rehearsed there for the same changes, each flavor on its own runner with a registry beside it: built, checked, pushed by digest, put together as GitHub's newest release's tag, published again with that tag kept byte for byte, then its moving tag (`latest`, `offline`) pointed at it, the other flavor's left where it was as that one was not published yet. They passed on 11 December 2026.

The offline image, on 11 December 2026, on Linux (arm64, kernel 7.0) with Docker Engine 29.6 and Compose 5.2:

- The `offline` stage built in 13 minutes, most of it speaker separation's 30 MB engine coming slowly from GitHub there; it adds 2.9 GB to the image. Voice input's arm64 engine, the three models, speaker separation and Cua 0.31.7 installed as Settings installs them.
- `node scripts/docker/publish.ts smoke <image> --flavor offline` passed all its checks: healthy, a sign-in link, Node's own ids, `/app` read-only, no CLI, no `NODE_ENV`, and voice input's engine, three models and speaker separation provided, a recording transcribed with them in 4 seconds, an install refused, Cua 0.31.7 at `/usr/local/bin/cua`, the folders read-only for the container's user.

Not tried: Docker Desktop (for macOS or Windows), a cloud provider's machine, the agent CLIs' own sandboxes in the container (the offline check's turns run no command), signing in to each CLI there, the computer beside Harness Relay outside GitHub's runners (the arm64 machine above could not download its 3.3 GB image from GitHub's registry), and publishing to Docker Hub itself, which the first release after these images does.
