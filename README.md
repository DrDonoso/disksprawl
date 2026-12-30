<p align="center">
  <img src="frontend/public/icon.svg" alt="DiskSprawl logo" width="96" height="96">
</p>

<h1 align="center">DiskSprawl</h1>

<p align="center">
  <b>The self-hosted disk usage analyzer for your NAS and folders: scheduled scans gentle enough to leave your storage alone, a treemap of what takes up the space, its history and what changed between scans.</b>
</p>

<p align="center">
  <a href="https://github.com/DrDonoso/disksprawl/actions/workflows/docker-deploy.yml"><img src="https://github.com/DrDonoso/disksprawl/actions/workflows/docker-deploy.yml/badge.svg" alt="Build and publish status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="https://hub.docker.com/r/drdonoso/disksprawl"><img src="https://img.shields.io/docker/v/drdonoso/disksprawl?sort=date&label=image" alt="Latest Docker image tag"></a>
  <a href="https://hub.docker.com/r/drdonoso/disksprawl"><img src="https://img.shields.io/docker/pulls/drdonoso/disksprawl" alt="Docker pulls"></a>
</p>

<p align="center">
  <a href="https://demo.disksprawl.drdonoso.com"><b>Try the live demo →</b> demo.disksprawl.drdonoso.com</a><br>
  <sub>It runs entirely in your browser with synthetic data: a fictional home server with four directories and a year of scans.
  You can change any setting and run scans. Nothing is saved: a reload starts over.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/overview.png" alt="DiskSprawl: the Media directory, its size and change, shared volume, next scan, folder map and searchable table" width="900">
</p>

<p align="center">
  <sub><b>A directory</b>: when it was last updated, its volume, size and schedule, and a treemap of its folders.<br>
  <b>All the data in this and every other screenshot is synthetic, taken from the demo: no real server, folder or file is shown.</b></sub>
</p>

---

## Contents

- [Why DiskSprawl](#why-disksprawl)
- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Deploy with Docker](#deploy-with-docker)
- [Updating and backups](#updating-and-backups)
- [Configuration](#configuration)
- [Scan engines](#scan-engines)
- [Development](#development)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)
- [Credits](#credits)

## Why DiskSprawl

A NAS fills up slowly and then all at once, and the question is always the same: what grew, and
since when? Desktop disk analyzers answer it once, by walking every folder as fast as they can,
which over a network share can keep the NAS busy for an hour and slow everything else down.

DiskSprawl runs next to your storage instead. Each directory you add is scanned on its own
schedule, with the method and the pace you choose, from a light single thread with pauses to a
fast parallel walk. It keeps the results, so you can see how a directory and its volume evolve
and exactly which folders grew or shrank between two scans. It only ever reads your folders.

## Features

**Scanning without saturating your storage**

- **Four scan engines**, each explained by a tooltip in the settings: the built-in **Native**
  engine (Python, multi-threaded, with live progress), **du** from GNU coreutils, **ncdu** 2 and
  **gdu**. All of them give the same totals: CI checks it on the same tree.
- **Threads**, **pace** (*Maximum*, *Balanced* rests a quarter of the time, *Gentle* half of it)
  and **low priority** (`nice` and `ionice`) for every directory. du, ncdu and gdu are paused by
  freezing the process at intervals, so even they can go gently.
- **A schedule per directory**: presets or any cron expression, checked as you type, with its next
  runs. One queue for all directories, so two scans never compete for the same disks; a scheduled
  scan missed by less than an hour, during a restart for example, still runs.
- **Live progress** of the running scan: folders, files and bytes read, the folder being read, and
  an estimated percentage and time left that compare the folders and files read with the previous
  scan. Scans can be cancelled. On completion, a summary links to what changed.
- Apparent size or space on disk, hard links counted once, symbolic links not followed, an option
  to stay on one file system (`du -x`) and exclusion patterns. Snapshot folders (`.snapshot`,
  `#snapshot`, `.zfs`) are excluded by default so nothing is counted twice; recycle bins count.

**Seeing where the space goes**

- **Home** shows which volumes need attention, the latest scan issues, the queue and upcoming
  scans. Each volume appears once, with its freshest reading and, when available, an estimate
  of when it could reach the next threshold. Opening Home never starts a scan.
- **Directory changes** shows up to five increases and five decreases on Home, with paths and
  dates. Both of a directory's latest completed scans must have started since its last edit,
  with matching measurement settings and no read errors. A newer failed attempt is flagged
  separately. Nested directories are never added together.
- **"Updated 3 hours ago"** on every directory, and a clear notice when the last scan failed, with
  the data of the last successful one still shown.
- A navigable **treemap** with stable folder colors (the DiskSprawl logo colors by default), breadcrumbs
  and a searchable, sortable table at each level. Choose a scan to see the folders as they were
  then. On a phone, switch between the map and the list without losing your place.
- **[Inspect files](docs/configuration.md#inspect-files)** on the latest map to see the largest
  20, 50 or 100 files directly in a folder and copy a mounted path. This reads live metadata
  only when you ask. Scans do not keep a file inventory.
- **Changes** opens a treemap comparing two scans. Each tile uses the larger of the folder's two
  sizes and shows how much it grew (coral) or shrank (teal). Choose **Bars** to rank folders by
  the size of the change. Percentages in the table always use the final scan. A missing folder is
  not proof of deletion; read errors or different scan options can affect the comparison.
- **Volume capacity** of every folder (like `df`), measured every 15 minutes without walking any
  folder, with warning and critical thresholds. Directories on the same volume are recognized.
- **History** charts of each directory's size and of its volume's use over 30, 90 or 365 days,
  and the latest scans with their engine, duration and errors. A point of the size chart or the
  date of a scan opens that scan in the treemap. Inspect either chart with the pointer or
  slider, and filter the list to scans with issues.
- **[Scan retention](docs/configuration.md#scan-retention)** keeps the latest 30 maps per
  directory by default. Keep one map per week or month as well, or name and pin a scan in
  History to compare it with a later scan, even after it leaves the chart.
- **[Folder history and favorites](docs/configuration.md#folder-history-and-favorites)**: star a
  subfolder to see its size and 90-day trend on **Home**. Open the folder directly or choose the
  clock for its history. Its recorded sizes survive map expiry without an extra scan.
- **[Volume forecast](docs/configuration.md#volume-forecast)** below the charts: how fast the
  volume is filling up and when it could reach warning, critical and full. If recent readings
  don't support an estimate, History explains why. No scan or external service is needed.
- **A log file of every scan**: its options, its progress every 10 seconds with the folder it was
  reading, every folder it could not read, how it ended and where its time went (with the Native
  engine, the folders that took longest), downloaded from the latest scans and kept 30 days (or as
  many as you choose) in the data volume.
- **Notifications** on your phone or computer, even with DiskSprawl closed: when a scan finishes
  (with its size and how much it changed) or fails, and when a volume reaches the warning or the
  critical threshold. Each device can also ask for [advance notice](docs/configuration.md#notifications)
  of the next limit. Notifications need DiskSprawl opened over HTTPS; on an iPhone or iPad, added
  to the Home Screen.
- **[Growth alerts](docs/configuration.md#growth-alerts)** for a directory or stored subfolder,
  even if everything around it shrinks. Set a size limit or compare growth in bytes or percent
  against the previous scan or a week earlier. Open the alert to see the scans behind it.
- The whole width of the window, from a phone to an ultrawide screen: on wide screens the treemap
  grows and its table and the latest scans move beside it.

**Self-hosted and read-only**

- One Docker image for amd64 and arm64, with SQLite: no other service to run.
- Read-only by design: folders mounted read-only, a read-only container without Linux
  capabilities, running as an unprivileged user.
- An optional single password, signed HttpOnly cookies, throttled sign-in, cross-site request
  forgery and DNS rebinding protection, and a strict Content Security Policy. See the
  [security model](docs/security-model.md).
- English (the default) and Spanish, and **five color palettes** for the interface and size map.
  Each works in light, dark or automatic mode (follow the system). Each browser keeps its own choices.

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="Home: scan issues, favorite folders with size trends, three volumes, directory changes and next scans" width="900">
</p>

| Changes between scans | History |
| :--: | :--: |
| <img src="docs/screenshots/changes.png" alt="Changes in Media: a treemap showing growth and reductions by folder, net change, final percentages and the biggest changes by path"> | <img src="docs/screenshots/history.png" alt="Media history: measured size and use, estimated dates for the critical threshold and full capacity, and recent scans"> |
| What grew (coral) and what shrank (teal) since an earlier scan. | Actual readings, the volume forecast and the result of each scan. |

| Scan settings, with their explanations | Adding a directory |
| :--: | :--: |
| <img src="docs/screenshots/settings.png" alt="Settings of the Media directory: schedule with its next runs, the four engines with the gdu tooltip open, threads, pace, low priority, measure and exclusions"> | <img src="docs/screenshots/folder-picker.png" alt="Add a directory form with the folder picker browsing /data/downloads"> |
| Schedule, engine, threads, pace and more for each directory; every option has a tooltip. | A folder picker browses the folders mounted under `/data`. |

| A scan in progress | The directories menu |
| :--: | :--: |
| <img src="docs/screenshots/scanning.png" alt="Photos directory while it is scanned: progress bar at 54 percent, time left, folders, files and bytes read and the folder being read"> | <img src="docs/screenshots/sidebar.png" alt="Directories menu with scan progress, volume bars and the installed version with a green dot at the bottom"> |
| Live counters and an estimate based on the previous scan. | Scan issues and volume use at a glance. Select the version at the bottom for **What's new**. |

<p align="center">
  <img src="docs/screenshots/mobile.png" alt="DiskSprawl on a phone" width="320"><br>
  <sub>The same interface on a phone, where the menu opens over the page.</sub>
</p>

> **Every screenshot shows synthetic data from the [demo](https://demo.disksprawl.drdonoso.com).**

## How it works

```mermaid
flowchart LR
  browser["Browser"] -- "port 7780" --> app["DiskSprawl container<br/>FastAPI API + React app<br/>scheduler and scan queue"]
  app -- "one scan at a time:<br/>Native, du, ncdu or gdu" --> folders[("Your folders<br/>mounted read-only under /data")]
  app --> db[("SQLite<br/>data volume")]
  app -. "latest release tag" .-> github["GitHub API"]
  app -. "notifications, encrypted<br/>(only if a device turns them on)" .-> push["The browsers'<br/>push services"]
```

- The container serves the web interface and its API, schedules the scans and runs them one at a
  time. Each scan is a separate low-priority process, so it can be paused, cancelled and kept
  from slowing down the interface, whatever the engine.
- The engine's output is reduced to the folders worth keeping (1 MiB or more by default) and
  stored in SQLite with the totals, so the treemap, the changes and the history are queries, not
  new scans. Each scan also writes a log file, with its progress, every folder it could not read
  and where its time went.
- The server checks GitHub for the latest release without sending your installed version or scan
  data. Its only other outgoing connections are Web Push notifications, encrypted for the device
  that asked for them and sent through its browser's push service (Apple, Google, Mozilla or Microsoft).
- **Backend**: Python 3.14, FastAPI, SQLAlchemy 2 and Alembic, SQLite, APScheduler, ijson and
  cryptography.
- **Frontend**: React 19, TypeScript, Vite, TanStack Query and React Aria Components; the treemap
  is drawn with the squarified algorithm, without chart libraries.
- **Engines**: GNU du from the Debian base image, and the official static builds of ncdu 2.9.1 and
  gdu 5.39.0, pinned by version and checksum.

## Deploy with Docker

You need a Linux machine with Docker Engine and the Compose plugin, amd64 or arm64, where the
folders to analyze are reachable: local disks, or network shares mounted on the host. To run it in
a Proxmox LXC container next to a NAS, follow the
[NAS and Proxmox guide](docs/deployment.md#proxmox-lxc-and-a-nas).

1. **Download the Compose file and the settings** into a new folder:

   ```bash
   mkdir disksprawl && cd disksprawl
   curl -fsSLO https://raw.githubusercontent.com/DrDonoso/disksprawl/main/docker-compose.yml
   curl -fsSL -o .env https://raw.githubusercontent.com/DrDonoso/disksprawl/main/.env.example
   ```

2. **Mount the folders to analyze** read-only under `/data`, one line each, in the `volumes` of
   `docker-compose.yml`:

   ```yaml
       volumes:
         - data:/app/data
         - /mnt/storage:/data/storage:ro
         - /srv/media:/data/media:ro
   ```

   The container runs as user 1000, which must be able to list them; see
   [permissions](docs/deployment.md#permissions). Optionally, set `TZ` (the time zone of the
   schedules) and `AUTH_PASSWORD` (a password of at least 12 characters) in `.env`.

3. **Start it** and wait until it is `healthy`:

   ```bash
   docker compose up -d
   docker compose ps
   ```

4. **First steps**: open `http://<host>:7780`, press **⚙** at the top right, then
   **Add directory**. Pick a folder such as `/data/storage`, choose its schedule and scan method
   (by default, daily at 03:00 with the Native engine, the *Balanced* pace and low priority) and
   press **Add directory**. Then press **Scan now** to see it right away.

To try it from the source code with a synthetic sample tree instead, see
[`docker-compose.local.yml`](docker-compose.local.yml). The [deployment guide](docs/deployment.md)
covers reverse proxies and HTTPS, network shares, permissions and troubleshooting.

## Updating and backups

At the bottom of the directories menu, the dot next to **Version** is green when you're up to
date, orange when an update is available and gray while checking or if the version can't be
compared. Select the version to see **What's new**. After you update, only unread notes open
automatically. DiskSprawl never installs updates for you.

```bash
docker compose pull
docker compose up -d
```

Releases are published as `latest` and as a CalVer tag such as `20261115` (see the
[releases](https://github.com/DrDonoso/disksprawl/releases)). To update only when you decide, set
`IMAGE_TAG` in `.env` to a release. Database migrations run on start.

Everything DiskSprawl stores is in the `data` volume: the database with the scan history, the
scans' log files and the session key. To back it up, copy the volume while the app is stopped:

```bash
docker compose stop
docker run --rm -v disksprawl_data:/data:ro -v "$PWD":/backup alpine tar -czf /backup/disksprawl-data.tar.gz -C /data .
docker compose start
```

Your folders are never written, so they are not part of the backup. See
[backup and restore](docs/deployment.md#backup-and-restore).

## Configuration

Set these in `.env`; all of them are optional. [docs/configuration.md](docs/configuration.md)
describes each one.

| Variable | Default | Purpose |
| --- | --- | --- |
| `IMAGE_TAG` | `latest` | Image tag to run, such as a CalVer release. |
| `APP_BIND_ADDRESS` | `0.0.0.0` | Host address the port is published on; `127.0.0.1` behind a local reverse proxy. |
| `APP_PORT` | `7780` | Host port. |
| `TZ` | `Etc/UTC` | Time zone of schedules and scan retention, such as `Europe/Madrid`. |
| `AUTH_PASSWORD` | empty | Single password (at least 12 characters); empty leaves the interface open. |
| `AUTH_SECRET` | generated | Key that signs session cookies and notifications (at least 32 characters). |
| `AUTH_COOKIE_SECURE` | `false` | `true` when served over HTTPS. |
| `SESSION_HOURS` | `168` | How long a sign-in lasts. |
| `ALLOWED_HOSTS` | empty | Extra host names, such as a reverse proxy's domain; IP addresses and local names always work. |
| `TRUSTED_PROXY_IPS` | `127.0.0.1` | Reverse proxies whose forwarded headers are trusted. |

The schedules and scan methods of each directory, the capacity measurement interval, how many
scans keep their folders (the latest 30 per directory by default), the smallest folder stored (1 MiB), the volume
thresholds (80 % and 90 %) and how many days the scans' logs are kept (30) are set in the
interface, under **⚙ Settings**, and so are the notifications of each device
(**⚙ Settings → Notifications**; see [notifications](docs/configuration.md#notifications) for what
they need). Preview the palettes in **[⚙ Settings → Appearance](docs/configuration.md#language-and-theme)**.
The top bar, next to **⚙**, has the language menu and a shortcut to the light, dark or automatic mode.

## Scan engines

Every directory picks its engine; [docs/engines.md](docs/engines.md) explains how each one is
run, paced and measured.

| Engine | What it runs | Threads | Progress while scanning | Counts files | Good for |
| --- | --- | --- | --- | --- | --- |
| **Native** | The built-in engine (Python `os.scandir`) | 1–16 | Live: folders, files, bytes and the folder being read | Yes | Any storage; the easiest to throttle. |
| **du** | `du -0 -b` from GNU coreutils | 1 | Finished folders | No | A steady, light load with little CPU and memory. |
| **ncdu** | `ncdu -0 -o-` (2.9.1) | 1–16 | Live; approximate with several threads | Yes | As light as du with 1 thread; faster with more. |
| **gdu** | `gdu -n -p -o-` (5.39.0) | 1–8 | Only when it finishes | Yes | SSDs and NFS, where reading in parallel pays off. |

All engines share the pace, low priority, measure, file system and exclusion settings. For a NAS
over SMB, start with 1 to 4 threads and the *Balanced* or *Gentle* pace.

## Development

The backend uses [uv](https://docs.astral.sh/uv/) and the frontend npm. In short:

```bash
uv sync
python3 scripts/make_sample_tree.py sample
DATA_DIR=data SCAN_ROOT="$PWD/sample" uv run uvicorn --factory disksprawl.app:app --port 7780 --reload
cd frontend && npm ci && npm run dev   # http://127.0.0.1:5173
```

[docs/development.md](docs/development.md) covers the checks, tests, the API contract, migrations,
translations, the demo and releases.

## Contributing

Contributions are welcome! Read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md), and open an issue first for larger changes.

## Security

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md), never in a public
issue. The [security model](docs/security-model.md) explains how DiskSprawl is protected and how to
harden a deployment.

## License

[MIT](LICENSE) © 2026 DrDonoso.

## Credits

The image includes, unmodified and under their own licenses:

- [ncdu](https://dev.yorhel.nl/ncdu) by Yorhel, MIT license.
- [gdu](https://github.com/dundee/gdu) by Daniel Milde, MIT license.
- du from [GNU coreutils](https://www.gnu.org/software/coreutils/), GPL 3.0 or later, as packaged
  by Debian.

Their notices are in [`licenses/`](licenses/), also copied into the image as `/app/licenses`. The
treemap follows the squarified layout of Bruls, Huizing and van Wijk (2000), and the demo answers
its API with [Mock Service Worker](https://mswjs.io).
