# Tandem

One clean, beginner-friendly web interface for **Proxmox VE** and **TrueNAS**, in a single
Docker container. Give it each server's address and an API key; it shows both side by side
and lets you do the everyday jobs without hunting through two very different web UIs.

> Status: early (0.1). It covers the everyday tasks listed below, not yet everything the
> native UIs can do. See "Not yet" for what still needs the native UI.

## What it does today

**Overview**: both servers at a glance, a plain-English "needs attention" list, and which
Proxmox machines keep their disks on the TrueNAS (so you know what freezes if the NAS restarts).

**Proxmox**
- Virtual machines and containers: **create new ones** (guided form, sensible defaults for Linux
  and Windows), start, shut down, restart, force stop, delete, open console in Proxmox
- **Script library**: browse the Proxmox VE Community Scripts catalog (read live from their
  GitHub repository) and deploy an app: Tandem opens a terminal on the Proxmox host, runs the
  installer, and you answer its questions there (needs `ENABLE_SHELL=true`; otherwise it gives
  you the command to copy)
- Snapshots: take, roll back, delete. Backups: list, back up now
- Hardware (VMs) / Resources (containers): memory, processors (sockets, cores, type, limit),
  firmware, display, machine, disk controller; hard disks (grow, move, add, detach, delete),
  CD/DVD drives (insert or change a disc), network cards (bridge, type, VLAN, firewall, and for
  containers DHCP or a fixed address); passed-through USB, PCI and serial devices are listed
- Network tab: every card with bridge, VLAN, MAC, firewall, cable state; for containers the
  IPv4 and IPv6 address mode (DHCP, SLAAC or fixed), gateway, MTU, speed limit, and DNS
- Notes on every VM and container, written in Markdown
- Options: start at boot, start order and delay, protection, container features (nesting,
  keyctl, FUSE), guest agent, system type, tags, notes
- Storage and its contents, backup schedules (on/off), activity log with full task output
- Host: load, pending updates with their changelogs, one click into Proxmox's upgrade console,
  a reminder when a restart is needed to finish a kernel update, services, restart / shut down

**TrueNAS** (25.04 and newer, including 27)
- Pools with health, usage, what is using the space, and a drive-bay view; scrub now, expand
  to fill bigger disks, export / disconnect (never destroys data)
- **Disk health (SMART) is back**: a plain verdict per disk, age, bad-sector counts, self-test
  history, and buttons to run a short or long self-test. TrueNAS removed this from its own UI and
  API, so Tandem reads it with `smartctl` through the TrueNAS shell (the API key's user must be
  root or have passwordless sudo)
- Datasets: create, delete, snapshot, and browse the plain folders inside each one, with
  datasets and folders clearly told apart. Each dataset shows how it is shared (SMB, NFS,
  iSCSI), its details, and its permissions (owner, group, read/write/open, or its access list),
  which you can edit. Snapshots: list, roll back, delete
- Files: browse pools, datasets and folders; create folders
- SMB and NFS shares: create, switch on/off, remove
- Data protection: snapshot schedules, replication, cloud sync, scrubs (status, run now, on/off)
- **Apps: one page for catalog apps and every other container on the server.** Grouped by compose
  stack, with live processor and memory trends, logs, details, start / stop / restart for one
  container or a whole stack, and remove. Works with Dockge, Portainer, plain compose, `docker run`.
- Virtual machines and LXC containers that TrueNAS runs: see, start, restart, shut down, edit
  cores / memory / autostart, and open a shell or serial console
  (works with the VM, Instances and Containers features of 25.04 through 27)
- Scheduled tasks (cron jobs): add, edit, run now, switch on/off, delete
- Network: name, gateway and DNS (editable), every port with link speed and addresses, live
  traffic. Port, bridge and bond changes stay in TrueNAS on purpose
- Services (start/stop, start at boot), alerts (dismiss/restore)
- System info, **install TrueNAS updates** (download, apply, restart, with live progress),
  read release notes, choose the update profile,
  recent jobs, restart / shut down

Glass-style interface with live charts (ring gauges, history graphs, storage breakdowns,
drive bays), in light and dark themes (follows your system, or pick one). No external fonts, scripts or
trackers: it works on an offline LAN.

## Quick start

```yaml
services:
  tandem:
    image: tandem:dev          # build it yourself for now: docker compose build
    build: .
    ports: ["3040:8080"]
    restart: unless-stopped
    environment:
      PROXMOX_URL: https://192.168.1.10:8006
      PROXMOX_API_TOKEN: root@pam!tandem=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      TRUENAS_URL: https://192.168.1.20
      TRUENAS_API_KEY: 1-xxxxxxxxxxxxxxxxxxxxxxxx
      TRUENAS_USERNAME: truenas_admin
```

Then open `http://<docker-host-ip>:3040`. Just want to look first? Set `DEMO_MODE: "true"`
and nothing else: you get realistic sample data and nothing real is touched.

### Getting the keys

- **Proxmox**: Datacenter, Permissions, API Tokens, Add. For full control pick user
  `root@pam` and untick "Privilege Separation". Copy the token as `user@realm!name=secret`.
- **TrueNAS**: Credentials, Users, pick an admin user, API Keys, Add. Put that user's name in
  `TRUENAS_USERNAME`. `TRUENAS_URL` **must be https**: TrueNAS revokes any key it sees
  over plain http.

Either server is optional; configure one and only its pages appear.

## Settings

| Variable | Meaning |
|---|---|
| `PROXMOX_URL`, `PROXMOX_API_TOKEN` | Proxmox address (with `:8006`) and API token |
| `TRUENAS_URL`, `TRUENAS_API_KEY` | TrueNAS https address and API key |
| `TRUENAS_USERNAME` | User the key belongs to. Optional through TrueNAS 27, needed from 28 |
| `DOCKER_HOST` | Where the Docker engine is. Empty = use `/var/run/docker.sock` if it is mounted. Also accepts `tcp://host:2375` (for a socket proxy) |
| `DOCKER_ENABLED` | `false` = ignore Docker even if the socket is mounted |
| `DEMO_MODE` | `true` = sample data only |
| `ENABLE_SHELL` | `true` = allow terminals from the browser: TrueNAS host, any Docker container, Proxmox host and containers. Off by default; see Security |
| `READ_ONLY` | `true` = every change is refused by the server, not just hidden |
| `ALLOWED_HOSTS` | Hostnames Tandem may be reached by (comma separated). Needed behind a reverse proxy |
| `PROXMOX_VERIFY_TLS`, `TRUENAS_VERIFY_TLS` | `true` = require a trusted certificate (default `false`, for self-signed) |
| `COMMUNITY_SCRIPTS` | `false` = hide the script library and never contact GitHub for it |
| `UPDATE_CHECK` | `false` = never ask GitHub whether a newer Tandem exists (default: checks every 12 hours, sends nothing about you) |
| `PORT` | Port inside the container (default 8080) |

Every secret also accepts a `_FILE` form (`TRUENAS_API_KEY_FILE=/run/secrets/...`).

## Security: read this

**Tandem has no login.** Anyone who can open the page can do anything the API keys can,
which with root-level keys is everything. Run it only on a network you trust, never publish
its port to the internet, and if you reach it through a reverse proxy put authentication in
front (Authelia, Authentik, Cloudflare Access, basic auth).

What Tandem does do:
- The keys stay in the server process and are never sent to the browser.
- Requests for an unexpected hostname are refused (blocks DNS-rebinding), and API calls
  need a same-origin header other websites cannot send (blocks cross-site requests).
- Destructive actions ask first; the worst ones make you type the name.
- Every change is written as one JSON line to the container log (`docker logs tandem | grep audit`),
  without parameters, so secrets never land there.
- `READ_ONLY=true` is enforced in the server. Scoped keys are respected too: give Tandem a
  `PVEAuditor` token or a TrueNAS read-only admin and it simply cannot change things.

### Shells

With `ENABLE_SHELL=true` Tandem can open a terminal in the browser on the TrueNAS host (as the
user the API key belongs to), inside any running Docker container, and on the Proxmox host or
in a Proxmox container. That is a root shell handed to **anyone who can open Tandem**, and
Tandem has no login. Only turn it on behind real authentication. It is always off in
read-only mode. Every shell that is opened is written to the audit log (not what is typed).

Proxmox note: Proxmox does not always let API tokens open consoles. If the Proxmox shells are
refused, use the "Screen in Proxmox" button instead.

### The Docker socket

TrueNAS's own API only knows about catalog apps, so the Docker apps page talks to the Docker
engine directly, like Dockge and Portainer do. That means running Tandem **on the TrueNAS box**
with `/var/run/docker.sock` mounted (and `user: "0"`, because the socket belongs to root).
Access to that socket is root on the host. Tandem limits what can be done through it: only
list, details, logs, stats, start, stop, restart and remove are exposed, plus a shell inside a
container when `ENABLE_SHELL=true`. There is no way to create a container through Tandem, and environment variable values
are never sent to the browser (names only). Container logs are shown as they are, so treat
anyone who can open Tandem as someone who can read them.

## How it talks to the servers

- Proxmox: the REST API (`/api2/json`) with an API token.
- TrueNAS: the JSON-RPC 2.0 websocket (`wss://host/api/current`). The old REST API is removed
  in TrueNAS 27, so Tandem never uses it. Methods retired in 27 (`service.start/stop`) are
  avoided in favour of ones present on both (`service.control`).

## Not yet

Restoring backups, graphical VM consoles (Tandem links to the Proxmox one), shrinking or removing disks, network card edits, installing Proxmox updates without leaving Tandem (Proxmox has no API
for it, only its upgrade console), installing apps, editing compose files and updating container images, creating TrueNAS VMs/containers, users and permissions, pool creation and disk
replacement, certificates, network settings. Use the native UI for those for now.

## Trademarks

Proxmox and TrueNAS, and their logos, are trademarks of Proxmox Server Solutions GmbH and
iXsystems, Inc. Tandem is an independent project, not affiliated with or endorsed by either.
The logos appear only to show which product a section of the interface controls.

## Development

`server/` is a small dependency-light Node service (only `ws`). `web/` is React + Vite with
hand-written CSS and hand-drawn SVG charts (no UI or chart library). `docker compose up --build` with `DEMO_MODE=true` is the fastest loop.
