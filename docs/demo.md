# The public demo

The [live demo](https://demo.disksprawl.drdonoso.com) is the real DiskSprawl interface running
entirely in the browser: no server, no database and nothing saved. Its data is synthetic and
starts over on every reload.

## Contents

- [Using the demo](#using-the-demo)
- [The data](#the-data)
- [What differs from a real server](#what-differs-from-a-real-server)
- [Running it locally](#running-it-locally)
- [Updating the screenshots](#updating-the-screenshots)
- [How it works](#how-it-works)
- [Deploying to Cloudflare](#deploying-to-cloudflare)

## Using the demo

Choose **Explore** on the welcome dialog to open **Home**. Media and Photos share one volume and
forecast. Backups is critical and has a partial scan. Documents shows a failed attempt separately
from its last successful result. Open a change to compare the two scans, or go to **History**
when the maps have expired. The **Home** link in the menu brings you back from any directory.

The welcome dialog also offers shortcuts to changes in Media and issues in Backups. Dismiss it
once per tab, or reopen it from **Demo guide** in the bottom bar. The reminder that the data is
synthetic and the link to the source code stay visible. Reloading still resets the data. There
is no password. The version at the bottom of the directories menu opens **What's new**. The
demo uses its build date as an example version and shows it as up to date without contacting
GitHub. Everything else works as in a real installation:

- browse the four directories and their shared volumes, treemaps (including earlier scans),
  searchable folder lists and interactive history;
- try the five palettes in **Settings → Appearance** in light or dark mode. Unlike the sample
  data, the browser's appearance preferences survive a reload;
- compare two kept scans on the **Changes** map or choose **Bars** to rank folders by change;
- download the log of each scan, written as a real server writes it;
- add, edit, reorder and delete directories, choosing folders in a fictional `/data`;
- change the schedules (the next runs are computed in the browser), engines, threads, pace and
  every other option, and the general settings;
- press **Scan now**: the scan is queued, shows a few seconds of progress and adds a new scan with
  some changes, so the **Changes** view and the history update.

## The data

The demo describes a fictional home server with four directories, generated deterministically and
relative to the current date, so it always looks recent, whatever the day and the hour:

| Directory | Engine and schedule | What it shows |
| --- | --- | --- |
| **Media** (`/data/media`) | gdu, 4 threads, daily | Series and movies growing, downloads that come and go, a recycle bin that gets emptied, and a film added since the previous scan. |
| **Photos** (`/data/photos`) | Native, 2 threads, gentle, daily | A folder per year, growing steadily; same volume as Media. |
| **Backups** (`/data/backups`) | ncdu, 1 thread, weekly | A volume above the critical threshold and scans with read errors. |
| **Documents** (`/data/documents`) | du, every 6 hours | A small volume, and a last attempt that failed because the folder was not mounted. |

The demo starts with a year of scans and capacity measurements every 15 minutes. Its example
[retention policy](configuration.md#scan-retention) keeps the latest 30 maps, one per closed
week for 13 weeks and one per closed month for 12 months. The extra rules are off by default
on a real server. Every name is invented.

In **Documents → History → Pinned scans**, compare **Before reorganizing the NAS** with
the latest scan. It is older than the most recent 500 attempts. **Show more scans** in History
shows both retained and summary-only scans. Try pinning another date or shortening a window in
**⚙ Settings → General** to see the number of maps that would be lost before confirming.

In **Media**, open **Music** and select the empty star next to its name. Return to
**Home → Favorites** and select **Music** to go straight back to the folder. On **Home**,
**Movies** already has a card: over 90 days it grows from 860 to 976 GiB (**+116 GiB**)
while Media shrinks. Select the clock on that card to open its history. Move the slider to an
older summary-only reading to see a size without a map, then open a recent point. Remove Movies
from favorites to see only the sizes its remaining maps provide. Reloading resets the demo's
[favorites](configuration.md#folder-history-and-favorites) too.

Try **[Inspect files](configuration.md#inspect-files)** in the folder list for **Media → Downloads**,
then **Photos → Inbox** for all three limits. **Media → Movies** has subfolders but no direct
files. Under **Backups → server**, `configs` shows partial results and `databases/postgres-data`
shows a permission error. The demo generates file metadata in memory on request, in the same
English and Spanish interface. It never inspects the visitor's device.

Open **History** in **Media** or **Photos** for the same [volume forecast](configuration.md#volume-forecast).
Their synthetic 9 TiB volume is 84% used and grows by 8.4 GiB per day. Change the thresholds under
**⚙ Settings → General** to see the estimates change. In **Backups**, use is already critical but
has not grown over the observation period, so there is no projected date for running out of space.

Open **⚙ Settings → Notifications** to preview a [growth alert](configuration.md#growth-alerts)
for **Media → Movies**. The extra 31 GiB exceeds the suggested 25 GiB rule. Try 31 instead,
open **View changes** to inspect the pair, or save and edit a rule. **Backups** shows why a
scan with read errors cannot be used. The preview and controls work in English and Spanish.

## What differs from a real server

- Scans are simulated: they take about seven seconds, whatever the engine, and change a few
  folders at random.
- The folder picker browses an invented `/data` with the four directories and a couple of other
  folders.
- The server's time zone is the browser's.
- The demo never registers a device or sends a notification. Rules and previews use the
  in-memory API; only the push subscription operations are unavailable.

## Running it locally

In `frontend/` (no backend needed):

| Command | What it does |
| --- | --- |
| `npm run dev:demo` | Vite development server in demo mode. |
| `npm run build:demo` | Type-checks and builds the demo into `dist-demo/` (never touches `dist/`). |
| `npm run preview:demo` | Serves `dist-demo/` with the demo's security headers. |
| `npm run e2e:demo` | Playwright tests of the **built** demo on port 4183 (`DEMO_E2E_PORT`): the welcome dialog, banner and security headers, every screen in English and Spanish with accessibility (axe) checks, earlier scans opened from the history, downloading a scan's log, a scan, adding, editing and deleting a directory, the language and theme menus with a browser in Spanish, the phone layout and windows 1920, 2560 and 3440 px wide. They fail on any request the demo does not answer and on any console error. Run `npm run build:demo` first. |
| `npx vitest run src/demo` | Unit tests of the demo's API and data. |

`DEMO_E2E_BASE_URL=https://demo.disksprawl.drdonoso.com npm run e2e:demo` checks the deployed
demo instead of a local build.

The demo relies on a service worker, which browsers allow only in secure contexts: `localhost`,
`127.0.0.1` and HTTPS. Elsewhere, and in browsers or private windows without service workers, the
demo explains why it cannot start.

## Updating the screenshots

The screenshots of the [README](../README.md) come from the demo. To capture them again, in
`frontend/`:

```bash
npm run build:demo
npm run screenshots
```

[`scripts/capture-screenshots.mjs`](../frontend/scripts/capture-screenshots.mjs) serves
`dist-demo/` on port 4183, unless something already answers on `SCREENSHOT_BASE_URL`, and writes
`docs/screenshots/*.png` with Playwright's Chromium: in English, with the light theme, at 1440×900
(1240 high for Home, 1200 for history) and on a 390×844 phone, without the demo banner. The clock is fixed at 17:30 UTC of the day of
the capture. The script fails if a page logs an error; `SCREENSHOT_ONLY=overview,mobile` captures
only some images. Optimize them losslessly before committing them, for example with
`docker run --rm -v "$PWD/../docs/screenshots:/work" ghcr.io/shssoichiro/oxipng -o 4 --strip safe --recursive /work`.

## How it works

- The demo is the normal frontend built with `vite build --mode demo`, which loads
  `frontend/.env.demo` (`VITE_DEMO=1`) and writes `dist-demo/`.
- [Mock Service Worker](https://mswjs.io) answers every `/api` request in the browser from an
  in-memory store (`frontend/src/demo/`). The handlers use the generated API types and mirror the
  backend's validation and error codes. A request nobody handles gets a `501` and a console
  error, and a unit test fails if an API operation has neither a handler nor an explicit "not
  available in the demo" answer (`UNAVAILABLE_IN_DEMO` in `handlers.ts`, with the reason).
- Production builds contain no demo code: `main.tsx` loads it only behind a build-time check, and
  `mockServiceWorker.js` is removed from `dist/`. The demo, in turn, ships without the service
  worker of the notifications (`sw.js`).
- The static host gets a `_headers` file with the backend's security headers and Content Security
  Policy, plus `worker-src 'self'` for the service worker.

## Deploying to Cloudflare

The demo is served by Cloudflare Workers as static assets, configured in
[`frontend/wrangler.jsonc`](../frontend/wrangler.jsonc): a Worker named `disksprawl-demo` that
serves `dist-demo/` with a single-page-application fallback, on the custom domain
`demo.disksprawl.drdonoso.com`. There is no Worker script and no secret.

With **Workers Builds** (Cloudflare dashboard, **Workers & Pages**, create an application by
importing the `DrDonoso/disksprawl` repository):

| Setting | Value |
| --- | --- |
| Root directory | `/frontend` |
| Build command | `npm run build:demo` |
| Deploy command | `npx wrangler@4 deploy` |
| Preview command (non-production branches) | `npx wrangler@4 preview` |
| Environment variable | `NODE_VERSION=24` |

The empty `previews` block in `wrangler.jsonc` enables branch previews; the static demo needs no
preview-specific bindings. Keep `wrangler deploy` for production; `wrangler preview` publishes an
isolated preview of a branch instead.

The custom domain comes from `wrangler.jsonc` and needs the domain's zone in the same Cloudflare
account; otherwise, add the domain in the Worker's **Domains & Routes** settings and remove
`routes` from the file. From a terminal, run `npx wrangler@4 login` once, then
`npm run build:demo && npx wrangler@4 deploy`.

To publish your own copy, change `name` and `routes` in `wrangler.jsonc`.
