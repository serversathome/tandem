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
- Virtual machines and containers: start, shut down, restart, force stop, delete
- Snapshots: take, roll back, delete. Backups: list, back up now
- Settings: name, cores, memory, swap, start at boot
- Storage and its contents, backup schedules (on/off), activity log with full task output
- Host: load, pending updates, services, restart / shut down

**TrueNAS** (25.04 and newer, including 27)
- Pools with health, usage, disk groups, scrub now; disks with temperatures
- Datasets: create, delete, snapshot. Snapshots: list, roll back, delete
- SMB and NFS shares: create, switch on/off, remove
- Data protection: snapshot schedules, replication, cloud sync, scrubs (status, run now, on/off)
- Apps (start/stop), services (start/stop, start at boot), alerts (dismiss/restore)
- System info, update availability, recent jobs, restart / shut down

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
| `DEMO_MODE` | `true` = sample data only |
| `READ_ONLY` | `true` = every change is refused by the server, not just hidden |
| `ALLOWED_HOSTS` | Hostnames Tandem may be reached by (comma separated). Needed behind a reverse proxy |
| `PROXMOX_VERIFY_TLS`, `TRUENAS_VERIFY_TLS` | `true` = require a trusted certificate (default `false`, for self-signed) |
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

## How it talks to the servers

- Proxmox: the REST API (`/api2/json`) with an API token.
- TrueNAS: the JSON-RPC 2.0 websocket (`wss://host/api/current`). The old REST API is removed
  in TrueNAS 27, so Tandem never uses it. Methods retired in 27 (`service.start/stop`) are
  avoided in favour of ones present on both (`service.control`).

## Not yet

Creating VMs/containers, restoring backups, consoles, disk/network edits, installing updates,
installing apps, TrueNAS VMs/containers, users and permissions, pool creation and disk
replacement, certificates, network settings. Use the native UI for those for now.

## Development

`server/` is a small dependency-light Node service (only `ws`). `web/` is React + Vite with
hand-written CSS and hand-drawn SVG charts (no UI or chart library). `docker compose up --build` with `DEMO_MODE=true` is the fastest loop.
