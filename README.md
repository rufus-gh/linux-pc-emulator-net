# Linux PC Emulator with Network: Debian on a 486, built in Scratch

A 486 PC emulator built in Scratch, running Debian 7 "wheezy" (Linux 3.2, 486 kernel). The PC has an emulated
NE2000 network card. Its Ethernet frames travel through two cloud variables, `☁ net_tx` and `☁ net_rx`, to a small
bridge on your own computer, which connects them to the internet. Nothing goes through Scratch's servers.

```
Debian (NE2000 card) → Scratch cloud variables → bridge on your computer (localhost:9082) → internet
```

This guide sets it up on **turbowarp.org**, the regular TurboWarp website. You don't need a special HTML player.

## What you need

- A computer running Windows, macOS or Linux.
- [Node.js](https://nodejs.org/) 18 or newer. On Windows, the quick start can install it for you.
- On macOS and Linux, libslirp (the user-mode network code QEMU uses) and a C compiler are optional. Without them,
  the bridge uses its built-in Node.js network.
- Google Chrome or another Chromium browser. Firefox and Safari aren't tested yet.
- The project file. Download `scratch486_debian_v2_login.sb3` from this repo's **Releases** page.
  - That version starts at the login prompt.
  - `scratch486_debian_v2.sb3` boots from power-on instead. That takes about 10 minutes.

## Quick start on Windows (no WSL needed)

1. On this repo's page, click **Code → Download ZIP**, then unzip it. If you have Git, you can clone it instead.
2. Double-click **`run.cmd`** in the unzipped folder. If Windows SmartScreen warns about it, click
   **More info → Run anyway**.
3. The window does the rest:
   - It offers to install Node.js with winget if it's missing.
   - It downloads the project file the first time, about 115 MB.
   - It starts the bridge on port 9082, or on the next free port if that one is taken.
   - It opens the project on turbowarp.org in Chrome, or in Edge or your default browser if Chrome isn't installed.
4. In the browser:
   1. Click **Allow** if it asks about local network access.
   2. Click the green flag.
   3. Log in as `root`.

Close the window to stop. Windows uses the bridge's built-in Node.js network (`bridge/netstack.mjs`), so nothing
needs compiling. I haven't been able to try `run.cmd` on a real Windows PC yet. Its PowerShell script ran on macOS,
and the Node.js network passed the tests below.

## Quick start on macOS and Linux: one command

```bash
git clone https://github.com/rufus-gh/linux-pc-emulator-net.git
cd linux-pc-emulator-net
./run.sh
```

`run.sh` does steps 1 to 3 below for you, then opens step 4's link in Chrome:

- It builds the libslirp network helper. If libslirp is missing, it asks before installing it with Homebrew or apt.
  If you say no, or it can't build, it uses the built-in Node.js network instead.
- It downloads the project file from the latest release. This happens only the first time, about 115 MB.
- It starts the bridge.

In the browser:

1. Click **Allow** if Chrome asks about local network access.
2. Wait for the project to load, then click the green flag.
3. Log in as `root`.

Press Ctrl+C in the terminal to stop.

Options:

- If port 9082 is taken, for example by a bridge that's already running, it uses the next free port and prints the
  link for that port.
- `PORT=9100 ./run.sh`: start looking from another port.
- `NO_OPEN=1 ./run.sh`: don't open the browser.
- `SB3=my.sb3 ./run.sh`: use your own project file.

If the download fails, get the `.sb3` from the Releases page and put it in the `bridge` folder.

## Setup, step by step

### 1. Get the code and build the network helper

```bash
git clone https://github.com/rufus-gh/linux-pc-emulator-net.git
cd linux-pc-emulator-net/bridge
```

On macOS (with [Homebrew](https://brew.sh/)):

```bash
brew install libslirp pkg-config
cc -O2 -o slirp_helper slirp_helper.c $(pkg-config --cflags --libs slirp)
```

On Debian or Ubuntu:

```bash
sudo apt install build-essential pkg-config libslirp-dev
cc -O2 -o slirp_helper slirp_helper.c $(pkg-config --cflags --libs slirp)
```

### 2. Start the bridge

Put the downloaded `.sb3` in the `bridge` folder, then run:

```bash
node cloud_bridge.mjs 9082 scratch486_debian_v2_login.sb3
```

Leave it running. It prints the link to open:

```
Scratch 486 network bridge on ws://localhost:9082 (only this computer can connect)
Open: https://turbowarp.org/1?project_url=http://localhost:9082/project.sb3&cloud_host=ws://localhost:9082
slirp helper ready (guest 10.0.2.15, gateway 10.0.2.2, DNS 10.0.2.3)
```

### 3. Open the project on turbowarp.org

1. Open this link in Chrome:

   **https://turbowarp.org/1?project_url=http://localhost:9082/project.sb3&cloud_host=ws://localhost:9082**

2. If Chrome asks whether turbowarp.org may access apps and services on your device, or your local network,
   click **Allow**. That permission lets the page reach the bridge on `localhost`.
3. Wait for the project to load. It's about 115 MB, served from your own computer.
4. Click the green flag. Below the stage, TurboWarp should say
   "Using a custom cloud variable server: ws://localhost:9082". The bridge's terminal should say `Scratch connected`.
5. Click the stage, type `root` and press Enter. There's no password.

Then try:

```bash
ping -c 3 example.com
lynx http://example.com/
wget -O /dev/null http://archive.debian.org/debian/dists/wheezy/Release
apt-get install -y --force-yes telnet
```

`--force-yes` is needed because Debian 7's archive signing keys have expired.

## The two network engines

The bridge passes the PC's network traffic to one of two engines:

- **`slirp_helper`** is built from `slirp_helper.c` with libslirp, the same network code QEMU uses. The bridge
  uses it when it has been built (macOS and Linux).
- **`netstack.mjs`** is plain Node.js, so it works anywhere Node does, including Windows. The bridge uses it when
  `slirp_helper` isn't there. `NET=node` or `NET=slirp` picks one.

`netstack.mjs` does the following:

- **DNS:** answered with your computer's own name lookup.
- **TCP:** each connection Linux makes becomes a normal connection from your computer.
- **UDP:** relayed.
- **ping:** your computer's own `ping` command runs once for each echo request, and Linux gets a reply only if that
  ping got one. The times Linux shows include starting that command.

Tested with `netstack.mjs`:

- **Python version of the emulator:** `ping -c 3 example.com` got 3/3 replies. `wget` of a 191,130-byte file
  completed. `curl -I https://archive.debian.org/` returned the headers. `lynx -dump http://example.com/` showed
  the page.
- **Scratch on turbowarp.org:** `ping -c 3 example.com` got 3/3 replies, and `lynx -dump http://example.com/` showed
  the page.

`curl https://example.com/` gave "Empty reply from server". That's probably the site refusing Debian 7's old TLS,
because other https sites worked. It wasn't compared with libslirp.

## Why the link looks like that

- **`project_url=`**: TurboWarp only connects cloud variables for a project opened by link. It doesn't connect
  for a project loaded with *File → Load from your computer*. So the bridge also serves the `.sb3`, at
  `http://localhost:9082/project.sb3`.
- **`/1`**: TurboWarp also only connects for a project that has a project number. The `1` gives it one. The project
  still comes from `project_url`, and the box under the stage just shows `scratch.mit.edu/projects/1`.
- **`cloud_host=`**: this points TurboWarp's cloud variables at your bridge instead of TurboWarp's own server.
  TurboWarp's server wouldn't work here anyway, because the network data is far bigger than it's meant for.

## What works where

| Where | Network |
|---|---|
| turbowarp.org, opened with the link above | ✅ tested on macOS: `ping` with libslirp, and `ping` and `lynx` with the Node.js network |
| turbowarp.org, project loaded from a file | ❌ TurboWarp doesn't connect cloud variables for file loads |
| TurboWarp Desktop app | ❌ its cloud variables only link the app's own windows, with no setting for a server |
| scratch.mit.edu | ❌ Scratch's cloud server only takes numbers up to 256 digits, a few updates a second, from Scratchers, and the project is far too big to upload |

Without the bridge the project still runs. It just has no network.

## Safety

- The bridge listens only on `127.0.0.1`, so other computers can't use it.
- It only accepts web pages from `https://turbowarp.org` and local files. Other websites you visit can't connect
  to it or download from it. To allow another origin, set `ORIGINS`, for example
  `ORIGINS=https://turbowarp.org,https://example.org node cloud_bridge.mjs …`.
- Linux in Scratch can reach the internet and your local network the way any program on your computer can.
  It can't reach your computer's own `localhost` services.
- The guest network is QEMU's usual one: guest `10.0.2.15`, gateway `10.0.2.2`, DNS `10.0.2.3`.

## Speed

Measured in headless Chrome on one Mac, with the packaged TurboWarp player:

- `wget` of a 191,130-byte file, two runs: 28.3 KB/s and 185 KB/s, as Debian reported them.
- `ping scratch.mit.edu`: 2/2 replies, 331 and 364 ms.

For comparison, 56k dial-up tops out near 7 KB/s. Your results will depend on your computer.

## Troubleshooting

- **"Oops! Something went wrong. TypeError: Failed to fetch"**: the page couldn't download the project from the
  bridge. Check that the bridge is running with the `.sb3` path, and that you allowed the local network permission.
  You can manage that permission in Chrome's site settings for turbowarp.org.
- **No "custom cloud variable server" line under the stage**: the link is missing `/1` or `cloud_host`.
- **`ping: unknown host`**: the project isn't connected to the bridge. Check the bridge's terminal for
  `Scratch connected` or `refused a connection from …`.
- **Run the bridge with `TRACE=1`** to log each batch of network data.

## Files

- `bridge/cloud_bridge.mjs`: the cloud-variable server. It's plain Node.js with no npm packages.
- `bridge/slirp_helper.c`: joins Ethernet frames to the internet through libslirp.
- `bridge/netstack.mjs`: the same job in plain Node.js (used on Windows, or when `slirp_helper` isn't built).
- `run.sh`: one-step start for macOS and Linux. `run.cmd` and `run.ps1` do the same on Windows.
- `THIRD_PARTY.md`: what's inside the `.sb3` and where its sources are.
