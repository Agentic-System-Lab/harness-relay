# syntax=docker/dockerfile:1
#
# Harness Relay in a container, for your own computer or a cloud machine of yours: the server and its
# built UI, with what the agents' sandboxes need on Linux. compose.yaml runs it with the volumes, the
# port and the container options it needs; docs/docker.md says how, and what works differently there.
#
# Not the desktop app's way: no tray menu, no updates of its own (build it again on a newer release), no
# folder dialog. Two ways to the same image:
#   - built from this checkout (RELAY_BASE unset): the `relay` stage below, then the last stage on it;
#     with RELAY_BASE=offline, on the `offline` stage, which adds voice input's files and Cua;
#   - on Harness Relay's image from Docker Hub (RELAY_BASE=agenticsystemlab/harness-relay:<version>, or
#     :<version>-offline), which is the `relay` (or `offline`) stage as the Release workflow built it
#     (.github/workflows/docker-publish.yml): only the last stage is built, in seconds.
# The last stage adds what you choose: your own ids (RELAY_UID, RELAY_GID), Debian packages
# (RELAY_APT_PACKAGES) and, for a machine without internet, agent CLIs (RELAY_CLIS). The image has no
# agent CLI otherwise: install them from their cards in Settings, which puts each in the data volume
# (/data/clis), or in the container's shell, into the home volume.

ARG NODE_VERSION=24
# The image the last stage starts from: `relay` or `offline`, the stages below, built from this checkout;
# or Harness Relay's image from a registry (agenticsystemlab/harness-relay:<version>[-offline];
# docs/docker.md).
ARG RELAY_BASE=relay

# --- The UI, built ---------------------------------------------------------------------------------
# With every package: Vite and its plugins are development dependencies. The build also reads the
# website's OAuth setup guides (vite.config.ts, scripts/oauth-guides.ts), so it takes the whole context.
FROM node:${NODE_VERSION}-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# --- The server's packages, without those only the build and the tests use ---------------------------
FROM node:${NODE_VERSION}-bookworm AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# --- Harness Relay: the image Docker Hub has (docker-publish.yml builds this stage, --target relay) ---
# Debian's full Node image, as the dev container's: git, curl, Python and a compiler for the agents'
# own commands. Added: what the sandboxes below full access need on Linux (bubblewrap, socat and
# ripgrep for Claude Code's, Codex's and Harness Relay's own; slirp4netns, iproute2 and iptables for
# Copilot's), and tini, which passes Docker's stop on to the server and reaps what agents leave behind.
# bubblewrap is kept at /usr/local/bin/bwrap, with /usr/bin/bwrap a link to it: AppArmor matches a
# program by the path it runs from, and newer Ubuntu machines confine their own /usr/bin/bwrap with a
# profile (bwrap-userns-restrict) that a container's /usr/bin/bwrap would run under too, which keeps
# the namespace Harness Relay's sandbox makes inside bwrap's from being made (docs/docker.md).
FROM node:${NODE_VERSION}-bookworm AS relay
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap socat ripgrep slirp4netns iproute2 iptables tini \
  && rm -rf /var/lib/apt/lists/* \
  && mv /usr/bin/bwrap /usr/local/bin/bwrap \
  && ln -s /usr/local/bin/bwrap /usr/bin/bwrap

# The user everything runs as: Node's own `node` (1000:1000 here; the last stage gives it your ids),
# never root (Claude Code refuses full access as root, and agents with full access get no more than
# this user may do). /opt/relay-clis/bin, on the PATH, is where the last stage links the CLIs RELAY_CLIS
# names.
RUN install -d -o node -g node /data /workspace /home/node/.local/bin /home/node/.npm-global \
  && install -d /opt/relay-clis/bin \
  && chown -R node:node /home/node

# Harness Relay itself, owned by root and read-only for the user it runs as: no agent can change it.
WORKDIR /app
COPY package.json package-lock.json tsconfig.json LICENSE ./
COPY --from=packages /app/node_modules ./node_modules
COPY src ./src
COPY scripts ./scripts
COPY --from=build /app/dist/web ./dist/web
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/relay-entrypoint

# Listening on every address of the container, which only compose.yaml's port (127.0.0.1 on the host)
# reaches; the server still takes only requests addressed to localhost or RELAY_ALLOWED_HOSTS, from a
# signed-in browser. The data folder (the database, secrets.key, the CLIs Settings installs) and the
# home folder (the CLIs' sign-ins and settings) are volumes; /workspace is where your projects go. No
# system keyring in a container: API keys are kept in the database, encrypted with /data/secrets.key.
# A CLI installed in the container's shell (`npm install -g`, a maker's installer) goes into the home
# volume and is on the PATH, before those the image comes with (RELAY_CLIS); npm says nothing of its own
# updates. NODE_ENV is left unset: agents' commands inherit the environment, and their projects'
# `npm install` would leave out development tools.
ENV HOST=0.0.0.0 \
    PORT=8787 \
    RELAY_DATA_DIR=/data \
    RELAY_DEFAULT_CWD=/workspace \
    RELAY_KEYRING=off \
    NPM_CONFIG_PREFIX=/home/node/.npm-global \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PATH=/home/node/.local/bin:/home/node/.npm-global/bin:/opt/relay-clis/bin:$PATH

USER node
EXPOSE 8787
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/api/auth" || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/relay-entrypoint"]
CMD ["node", "--import", "tsx", "src/server/index.ts"]

# --- The offline image (Docker Hub's `<version>-offline` and `offline` tags) -------------------------
# The `relay` stage with what a machine without internet cannot download from Settings (docs/docker.md,
# "The offline image"): voice input's engine, its three models and speaker separation (about 2.7 GB),
# and Cua's program for the computer tools, each installed as Settings installs it, by the same code
# (scripts/docker-offline.ts), checked on this processor, and read-only for the user it runs as.
# Root's, whatever owner their archives carry (speaker separation's: GitHub's runner's 1001, which the
# user it runs as can be), and read-only for every other user.
# Harness Relay uses those files as they are (RELAY_VOICE_PROVIDED) and offers to download or remove
# none of them; Cua it finds on the PATH. What the installs write besides goes to a scratch folder,
# never the image's /data. Built from this checkout with RELAY_BASE=offline, or pulled as the
# `-offline` tags (docker-publish.yml builds this stage, --target offline).
FROM relay AS offline
USER root
RUN set -eu; \
  scratch=$(mktemp -d); \
  RELAY_DATA_DIR="$scratch/data" TMPDIR="$scratch" HOME="$scratch/home" \
    node --import tsx scripts/docker-offline.ts /opt/relay-voice /opt/relay-cua /usr/local/bin/cua; \
  rm -rf "$scratch"; \
  chown -R root:root /opt/relay-voice /opt/relay-cua; \
  chmod -R go-w,a+rX /opt/relay-voice /opt/relay-cua
ENV RELAY_VOICE_DIR=/opt/relay-voice \
    RELAY_VOICE_PROVIDED=on
USER node

# --- The agent CLIs the image comes with (RELAY_CLIS), for a machine without internet ---------------
# None unless RELAY_CLIS names some: claude, codex, copilot, opencode, goose, cline, openhands, pi, or
# all. Each installed as Settings installs it (scripts/docker-clis.ts, from the base image itself), at
# the version that image was checked with, into /opt/relay-clis/<cli>, with its program linked in
# /opt/relay-clis/bin. In a stage of its own, so that only that folder reaches the image, not the
# installers' downloads and caches. They stay as the image has them, read-only for the user it runs as
# (uv's lock files, which it makes writable by all, too): a newer one comes with an image built again.
# Python's compiled files are written now, as they cannot be at run time.
FROM ${RELAY_BASE} AS clis
USER root
ARG RELAY_CLIS=""
RUN if [ -n "$RELAY_CLIS" ]; then UV_COMPILE_BYTECODE=1 node --import tsx scripts/docker-clis.ts /opt/relay-clis $RELAY_CLIS; fi \
  && chown -R root:root /opt/relay-clis \
  && chmod -R go-w /opt/relay-clis

# --- What runs: RELAY_BASE, with your ids, packages and CLIs -----------------------------------------
# RELAY_UID and RELAY_GID: the ids `node` gets, which can match the owner of the folders you mount
# (compose.yaml), so that agents' files are yours on the host; never root's. RELAY_APT_PACKAGES adds
# Debian packages of your choice (compose.yaml passes it on): `chromium` for the browser tools, which
# Settings cannot install in the container (no administrator rights there), or what your projects'
# commands need; bubblewrap is put back at /usr/local/bin should one of them have replaced it.
FROM ${RELAY_BASE}
USER root
ARG RELAY_UID=1000
ARG RELAY_GID=1000
ARG RELAY_APT_PACKAGES=""
RUN set -eu; \
  if [ "$RELAY_UID" = 0 ] || [ "$RELAY_GID" = 0 ]; then echo "RELAY_UID and RELAY_GID may not be 0 (root)." >&2; exit 1; fi; \
  if [ -n "$RELAY_APT_PACKAGES" ]; then \
    apt-get update; \
    apt-get install -y --no-install-recommends $RELAY_APT_PACKAGES; \
    rm -rf /var/lib/apt/lists/*; \
    if [ ! -L /usr/bin/bwrap ]; then mv /usr/bin/bwrap /usr/local/bin/bwrap; ln -s /usr/local/bin/bwrap /usr/bin/bwrap; fi; \
  fi; \
  if [ "$(id -u node)" != "$RELAY_UID" ] || [ "$(id -g node)" != "$RELAY_GID" ]; then \
    groupmod -o -g "$RELAY_GID" node; \
    usermod -o -u "$RELAY_UID" -g "$RELAY_GID" node; \
    chown -R node:node /home/node /data /workspace; \
  fi
COPY --from=clis /opt/relay-clis /opt/relay-clis
USER node
