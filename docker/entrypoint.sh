#!/bin/sh
# The Docker image's entrypoint (Dockerfile, docs/docker.md): checks the folders the server writes in
# before it starts, so that a volume or a bind mount it cannot write in says how to fix it, instead of
# failing later in the server's log. Then runs the command (the server, unless another one is given).
# tini, before it, passes Docker's stop on and reaps what agents leave behind.
set -eu

uid="$(id -u)"
gid="$(id -g)"
failed=0

# Whether this user can write in the folder $1, by writing there: a shell's own `[ -w ]` can go by the
# permission bits alone (BusyBox's does), which say yes on a read-only mount.
writable() {
  probe="$1/.relay-write-check.$$"
  if (: >"$probe") 2>/dev/null; then
    rm -f "$probe"
    return 0
  fi
  return 1
}

if [ "$uid" = 0 ]; then
  echo "[docker] Running as root: Claude Code refuses full access as root, and agents with full access could do anything in the container. Run the image as its own user (the default), not with --user root." >&2
fi

# The data folder (the database, secrets.key, the CLIs Settings installs) and the home folder (the
# CLIs' sign-ins): the server cannot run without writing in both.
for dir in "${RELAY_DATA_DIR:-/data}" "${HOME:-/home/node}"; do
  mkdir -p "$dir" 2>/dev/null || true
  if [ ! -d "$dir" ] || ! writable "$dir"; then
    echo "[docker] $dir is not writable by this container's user (uid $uid, gid $gid). If it is a folder of your computer mounted there, give it to that user (sudo chown -R $uid:$gid <folder>), or build the image with your own ids: RELAY_UID=\$(id -u) RELAY_GID=\$(id -g) docker compose up -d --build" >&2
    failed=1
  fi
done
if [ "$failed" = 1 ]; then
  exit 1
fi

# The default working directory: the agents need to write there in edit mode, but the server runs
# without it (another folder can be chosen in New chat).
cwd="${RELAY_DEFAULT_CWD:-}"
if [ -n "$cwd" ]; then
  if [ ! -d "$cwd" ]; then
    echo "[docker] The default working directory $cwd does not exist: mount a folder there (compose.yaml mounts RELAY_WORKSPACE, ./workspace by default)." >&2
  elif ! writable "$cwd"; then
    echo "[docker] The default working directory $cwd is not writable by this container's user (uid $uid, gid $gid), so agents cannot change files there. Docker made the folder as root when it was not there: give it to that user (sudo chown $uid:$gid <folder>), or build the image with your own ids (RELAY_UID, RELAY_GID)." >&2
  fi
fi

exec "$@"
