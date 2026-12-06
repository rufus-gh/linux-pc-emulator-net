/* Joins the Scratch 486 PC's emulated network card to the internet through libslirp (the user-mode network code
 * QEMU uses). Ethernet frames come in on stdin and go out on stdout, each as a 2-byte big-endian length + the frame.
 * The guest network is QEMU's usual one: guest 10.0.2.15, gateway 10.0.2.2, DNS 10.0.2.3.
 * The guest cannot reach this computer's own localhost services (disable_host_loopback).
 * build: cc -O2 -o slirp_helper slirp_helper.c $(pkg-config --cflags --libs slirp) */
#include <libslirp.h>
#include <arpa/inet.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <errno.h>

static struct pollfd pfds[1024];
static int npfds;

typedef struct Timer { SlirpTimerId id; void *cb_opaque; int64_t expire; struct Timer *next; } Timer;
static Timer *timers;
static Slirp *slirp;

static int64_t now_ns(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec; }

static int write_all(int fd, const void *buf, size_t n) {
    const uint8_t *p = buf;
    while (n) { ssize_t w = write(fd, p, n); if (w < 0) { if (errno == EINTR) continue; return -1; } p += w; n -= w; }
    return 0;
}

static slirp_ssize_t send_packet(const void *buf, size_t len, void *opaque) {
    uint8_t h[2] = { (uint8_t)(len >> 8), (uint8_t)len };
    if (write_all(1, h, 2) < 0 || write_all(1, buf, len) < 0) exit(0);
    return (slirp_ssize_t)len;
}
static void guest_error(const char *msg, void *opaque) { fprintf(stderr, "slirp guest error: %s\n", msg); }
static int64_t clock_get_ns(void *opaque) { return now_ns(); }
static void *timer_new_opaque(SlirpTimerId id, void *cb_opaque, void *opaque) {
    Timer *t = calloc(1, sizeof *t); t->id = id; t->cb_opaque = cb_opaque; t->expire = -1; t->next = timers; timers = t; return t;
}
static void timer_free(void *timer, void *opaque) {
    for (Timer **p = &timers; *p; p = &(*p)->next) if (*p == timer) { *p = ((Timer *)timer)->next; free(timer); return; }
}
static void timer_mod(void *timer, int64_t expire_ms, void *opaque) { ((Timer *)timer)->expire = expire_ms; }
static void reg_fd(int fd, void *opaque) {}
static void notify(void *opaque) {}

static int add_poll(int fd, int events, void *opaque) {
    short ev = 0;
    if (events & SLIRP_POLL_IN) ev |= POLLIN;
    if (events & SLIRP_POLL_OUT) ev |= POLLOUT;
    if (events & SLIRP_POLL_PRI) ev |= POLLPRI;
    pfds[npfds].fd = fd; pfds[npfds].events = ev; pfds[npfds].revents = 0;
    return npfds++;
}
static int get_revents(int idx, void *opaque) {
    int r = 0, ev = pfds[idx].revents;
    if (ev & POLLIN) r |= SLIRP_POLL_IN;
    if (ev & POLLOUT) r |= SLIRP_POLL_OUT;
    if (ev & POLLPRI) r |= SLIRP_POLL_PRI;
    if (ev & POLLERR) r |= SLIRP_POLL_ERR;
    if (ev & POLLHUP) r |= SLIRP_POLL_HUP;
    return r;
}

static uint8_t inbuf[70000];
static size_t inlen;

int main(void) {
    SlirpConfig cfg; memset(&cfg, 0, sizeof cfg);
    cfg.version = 4;
    cfg.in_enabled = true;
    inet_pton(AF_INET, "10.0.2.0", &cfg.vnetwork);
    inet_pton(AF_INET, "255.255.255.0", &cfg.vnetmask);
    inet_pton(AF_INET, "10.0.2.2", &cfg.vhost);
    inet_pton(AF_INET, "10.0.2.15", &cfg.vdhcp_start);
    inet_pton(AF_INET, "10.0.2.3", &cfg.vnameserver);
    cfg.vhostname = "scratch486";
    cfg.disable_host_loopback = true;
    static SlirpCb cb;
    cb.send_packet = send_packet; cb.guest_error = guest_error; cb.clock_get_ns = clock_get_ns;
    cb.timer_free = timer_free; cb.timer_mod = timer_mod; cb.register_poll_fd = reg_fd; cb.unregister_poll_fd = reg_fd;
    cb.notify = notify; cb.timer_new_opaque = timer_new_opaque;
    slirp = slirp_new(&cfg, &cb, NULL);
    if (!slirp) { fprintf(stderr, "slirp_new failed\n"); return 1; }
    fprintf(stderr, "slirp helper ready (guest 10.0.2.15, gateway 10.0.2.2, DNS 10.0.2.3)\n");
    for (;;) {
        uint32_t timeout = 100;
        npfds = 0;
        add_poll(0, SLIRP_POLL_IN, NULL);
        slirp_pollfds_fill(slirp, &timeout, add_poll, NULL);
        int64_t nms = now_ns() / 1000000;
        for (Timer *t = timers; t; t = t->next)
            if (t->expire >= 0) { int64_t d = t->expire - nms; if (d < 0) d = 0; if (d < timeout) timeout = (uint32_t)d; }
        int r = poll(pfds, npfds, (int)timeout);
        if (r >= 0 && (pfds[0].revents & (POLLIN | POLLHUP))) {
            ssize_t n = read(0, inbuf + inlen, sizeof inbuf - inlen);
            if (n <= 0) return 0;
            inlen += n;
            size_t off = 0;
            while (inlen - off >= 2) {
                size_t len = ((size_t)inbuf[off] << 8) | inbuf[off + 1];
                if (inlen - off < 2 + len) break;
                slirp_input(slirp, inbuf + off + 2, (int)len);
                off += 2 + len;
            }
            memmove(inbuf, inbuf + off, inlen - off); inlen -= off;
        }
        slirp_pollfds_poll(slirp, r < 0, get_revents, NULL);
        nms = now_ns() / 1000000;
        for (Timer *t = timers; t; t = t->next)
            if (t->expire >= 0 && t->expire <= nms) { t->expire = -1; slirp_handle_timer(slirp, t->id, t->cb_opaque); }
    }
}
