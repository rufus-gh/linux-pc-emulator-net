# Third-party software

## Inside the `.sb3` release files

The project files contain:

- the emulator, written for this project
- an emulated hard disk and boot CD made from **Debian 7.11 "wheezy" i386** packages

The Debian packages include the Linux kernel `linux-image-3.2.0-4-486` and the base system. They also include
these packages:

- sudo, curl, ninvaders, cmatrix
- wget, lynx-cur, net-tools, iputils-ping, ifupdown, iproute, netbase
- nano, less, procps

Each package keeps its own licence. Most are GPL, LGPL, BSD or MIT. On the disk, the copyright and licence files are
in `/usr/share/doc/*/copyright`, except where docs were trimmed to save space. The source code for every package is
in Debian's archive:

- http://archive.debian.org/debian/pool/
- http://archive.debian.org/debian/dists/wheezy/

`scratchfetch` and `scratch-clock` on the disk were written for this project.

## Used by the bridge (optional on macOS and Linux)

- **libslirp** (BSD-style licence): https://gitlab.freedesktop.org/slirp/libslirp. It isn't included here: you
  install it with your package manager and link it when you build `slirp_helper`.
