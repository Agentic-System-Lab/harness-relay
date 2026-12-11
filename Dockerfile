# syntax=docker/dockerfile:1
#
# Harness Relay in a container, for your own computer or a cloud machine of yours: the server and its
# built UI, with what the agents' sandboxes need on Linux. compose.yaml runs it with the volumes, the
# port and the container options it needs; docs/docker.md says how, and what works differently there.
#
# Not the desktop app's way: no tray menu, no updates of its own (rebuild it on a newer release), no
# folder dialog. The agent CLIs are not in the image: install them from their cards in Settings, which
# puts each in the data volume (/data/clis), or in the container's shell, into the home volume. For a
# machine without internet, RELAY_CLIS builds an image that comes with them (docs/docker.md, "Without
# internet").

ARG NODE_VERSION=24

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

# --- The agent CLIs the image comes with (RELAY_CLIS), for a machine without internet ---------------
# None unless RELAY_CLIS names some: claude, codex, copilot, opencode, goose, cline, openhands, pi, or
# all. Each installed as Settings installs it (scripts/docker-clis.ts), at the version Harness Relay was
# checked with, into /opt/relay-clis/<cli>, with its program linked in /opt/relay-clis/bin, on the
# PATH. They stay as the image has them, read-only for the user it runs as (uv's lock files, which it
# makes writable by all, too): a newer one comes with an image built again. Python's compiled files are
# written now, as they cannot be at run time.
FROM node:${NODE_VERSION}-bookworm AS clis
ARG RELAY_CLIS=""
ENV UV_COMPILE_BYTECODE=1
WORKDIR /app
COPY package.json tsconfig.json ./
COPY --from=packages /app/node_modules ./node_modules
COPY src ./src
COPY scripts/docker-clis.ts ./scripts/
RUN mkdir -p /opt/relay-clis/bin \
  && if [ -n "$RELAY_CLIS" ]; then node --import tsx scripts/docker-clis.ts /opt/relay-clis $RELAY_CLIS; fi \
  && chmod -R go-w /opt/relay-clis

# --- What runs ---------------------------------------------------------------------------------------
# Debian's full Node image, as the dev container's: git, curl, Python and a compiler for the agents'
# own commands. Added: what the sandboxes below full access need on Linux (bubblewrap, socat and
# ripgrep for Claude Code's, Codex's and Harness Relay's own; slirp4netns, iproute2 and iptables for
# Copilot's), and tini, which passes Docker's stop on to the server and reaps what agents leave behind.
# RELAY_APT_PACKAGES adds Debian packages of your choice (compose.yaml passes it on): `chromium` for
# the browser tools, which Settings cannot install in the container (no administrator rights there),
# or what your projects' commands need.
# bubblewrap is kept at /usr/local/bin/bwrap, with /usr/bin/bwrap a link to it: AppArmor matches a
# program by the path it runs from, and newer Ubuntu machines confine their own /usr/bin/bwrap with a
# profile (bwrap-userns-restrict) that a container's /usr/bin/bwrap would run under too, which keeps
# the namespace Harness Relay's sandbox makes inside bwrap's from being made (docs/docker.md).
FROM node:${NODE_VERSION}-bookworm
ARG RELAY_APT_PACKAGES=""
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap socat ripgrep slirp4netns iproute2 iptables tini $RELAY_APT_PACKAGES \
  && rm -rf /var/lib/apt/lists/* \
  && mv /usr/bin/bwrap /usr/local/bin/bwrap \
  && ln -s /usr/local/bin/bwrap /usr/bin/bwrap

# The user everything runs as: Node's own `node`, never root (Claude Code refuses full access as root,
# and agents with full access get no more than this user may do). Its ids can match the owner of the
# folders you mount (RELAY_UID and RELAY_GID in compose.yaml), so that agents' files are yours on the host.
ARG RELAY_UID=1000
ARG RELAY_GID=1000
RUN if [ "$RELAY_UID" = 0 ] || [ "$RELAY_GID" = 0 ]; then echo "RELAY_UID and RELAY_GID may not be 0 (root)." >&2; exit 1; fi \
  && groupmod -o -g "$RELAY_GID" node \
  && usermod -o -u "$RELAY_UID" -g "$RELAY_GID" node \
  && install -d -o node -g node /data /workspace /home/node/.local/bin /home/node/.npm-global \
  && chown -R node:node /home/node

# Harness Relay itself, owned by root and read-only for the user it runs as: no agent can change it.
WORKDIR /app
COPY package.json package-lock.json tsconfig.json LICENSE ./
COPY --from=packages /app/node_modules ./node_modules
COPY src ./src
COPY scripts ./scripts
COPY --from=build /app/dist/web ./dist/web
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/relay-entrypoint
COPY --from=clis /opt/relay-clis /opt/relay-clis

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
