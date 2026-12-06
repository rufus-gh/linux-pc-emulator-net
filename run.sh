#!/usr/bin/env bash
# One-step start for the Linux PC emulator (Scratch 486) with internet on turbowarp.org (macOS and Linux).
#   1. builds the network helper (asks before installing libslirp if it's missing)
#   2. downloads the project file from this repo's latest release (once)
#   3. starts the bridge
#   4. opens the project on turbowarp.org in your browser
# usage: ./run.sh            (tries port 9082, then the next free one; PORT=9100 ./run.sh to start elsewhere, NO_OPEN=1 to skip opening the browser,
#                             SB3=path/to/file.sb3 to use your own project file)
set -euo pipefail
cd "$(dirname "$0")/bridge"

REPO="rufus-gh/linux-pc-emulator-net"
FILE="scratch486_debian_v2_login.sb3"
PORT="${PORT:-9082}"
SB3="${SB3:-$FILE}"

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }
ask() { local a; read -r -p "$1 [y/N] " a; [[ "$a" =~ ^[Yy] ]]; }

# --- Node.js ---
command -v node >/dev/null || die "Node.js is needed: install it from https://nodejs.org/ and run this again."

# --- 1. network helper ---
if [[ ! -x slirp_helper || slirp_helper.c -nt slirp_helper ]]; then
  if ! pkg-config --exists slirp 2>/dev/null; then
    if [[ "$(uname)" == Darwin ]]; then
      command -v brew >/dev/null || die "libslirp is needed. Install Homebrew (https://brew.sh/), then run this again."
      ask "libslirp and pkg-config are needed. Install them with Homebrew now?" || die "Install them with: brew install libslirp pkg-config"
      brew install libslirp pkg-config
    elif command -v apt-get >/dev/null; then
      ask "libslirp-dev, pkg-config and a C compiler are needed. Install them with apt (uses sudo)?" || die "Install them with: sudo apt install build-essential pkg-config libslirp-dev"
      sudo apt-get install -y build-essential pkg-config libslirp-dev
    else
      die "Install libslirp (development files), pkg-config and a C compiler with your package manager, then run this again."
    fi
  fi
  say "Building the network helper"
  cc -O2 -o slirp_helper slirp_helper.c $(pkg-config --cflags --libs slirp)
fi

# --- 2. project file ---
if [[ ! -f "$SB3" ]]; then
  say "Downloading $FILE (about 115 MB, only the first time)"
  if command -v gh >/dev/null && gh release download -R "$REPO" -p "$FILE" -O "$FILE.part" 2>/dev/null; then :
  elif curl -fL --progress-bar -o "$FILE.part" "https://github.com/$REPO/releases/latest/download/$FILE"; then :
  else
    rm -f "$FILE.part"
    die "Couldn't download $FILE. Download it from https://github.com/$REPO/releases and put it in the bridge folder."
  fi
  mv "$FILE.part" "$FILE"
fi

# --- 3 and 4. bridge + browser ---
# if the port is taken (something answers on it), try the next one, up to 100 ports on
FIRST_PORT="$PORT"
while (echo > "/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; do
  PORT=$((PORT + 1))
  (( PORT < FIRST_PORT + 100 )) || die "Ports $FIRST_PORT to $((PORT - 1)) are all in use. Try: PORT=20000 ./run.sh"
done
if (( PORT == FIRST_PORT + 1 )); then say "Port $FIRST_PORT is in use, so using port $PORT"
elif (( PORT > FIRST_PORT )); then say "Ports $FIRST_PORT to $((PORT - 1)) are in use, so using port $PORT"; fi
URL="https://turbowarp.org/1?project_url=http://localhost:$PORT/project.sb3&cloud_host=ws://localhost:$PORT"

open_browser() {
  # wait until the bridge answers, then open Chrome (the browser this is tested in), else the default browser
  for _ in $(seq 1 50); do (echo > "/dev/tcp/127.0.0.1/$PORT") 2>/dev/null && break; sleep 0.2; done
  if [[ "$(uname)" == Darwin ]]; then
    open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
  elif command -v google-chrome >/dev/null; then google-chrome "$URL" >/dev/null 2>&1 &
  elif command -v chromium >/dev/null; then chromium "$URL" >/dev/null 2>&1 &
  elif command -v xdg-open >/dev/null; then xdg-open "$URL" >/dev/null 2>&1
  fi
}

say "Starting the bridge on port $PORT (press Ctrl+C to stop)"
cat <<EOF

  In the browser:
    - if Chrome asks to let turbowarp.org access your local network or this device, click Allow
    - wait for the project to load, click the green flag, then type root and press Enter (no password)
    - try: ping -c 3 example.com

  Browser didn't open? Go to:
    $URL

EOF
[[ -z "${NO_OPEN:-}" ]] && open_browser &
exec node cloud_bridge.mjs "$PORT" "$SB3"
