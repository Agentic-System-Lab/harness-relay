# Harness Relay in one container, for redu.cloud's deploy_compose (docs/redu-cloud.md): built on the
# VM from the newest release, served at https://<name>.redu.cloud by redu's edge.
FROM node:24-bookworm-slim

# git for the workspaces; bubblewrap, socat and ripgrep for the sandboxes below full access, and
# slirp4netns, iproute2 and iptables for Copilot's (LINUX_NEEDS in src/server/sandboxSetup.ts); curl
# for the CLIs' installers in Settings.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git procps \
    bubblewrap socat ripgrep slirp4netns iproute2 iptables \
  && rm -rf /var/lib/apt/lists/*

# The newest release, as the Codespaces button opens it (CODESPACES_BRANCH in the Release workflow).
WORKDIR /opt/harness-relay
RUN git clone --depth 1 --branch latest-release https://github.com/Agentic-System-Lab/harness-relay.git . \
  && npm ci --no-audit --no-fund \
  && npm run build

# Claude Code and Codex, signed in from Settings; the other CLIs install from their cards there.
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code @openai/codex

# The node user runs it. Its data, the agents' working folder and its home (the CLIs' sign-ins) are
# volumes (compose.yaml), made here so that they start out the node user's.
RUN install -d -o node -g node /data /work
USER node

# Every address inside the container, for redu's edge to reach through the published port; the public
# name in RELAY_ALLOWED_HOSTS (compose.yaml). A short data folder: the relay sandbox's sockets are in it.
ENV HOST=0.0.0.0 PORT=8787 RELAY_DATA_DIR=/data RELAY_DEFAULT_CWD=/work
EXPOSE 8787
CMD ["npm", "start"]
