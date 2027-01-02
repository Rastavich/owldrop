# Changelog

All notable changes to Owldrop are documented here. Versions follow
[Semantic Versioning](https://semver.org); the format is based on
[Keep a Changelog](https://keepachangelog.com).

The `release` workflow turns the newest section below into the GitHub release
notes and publishes this file to the public install repository, where
<https://owldrop.app/changelog> renders it. Keep the newest entry on top.

## [0.15.0]

### Added

- **Request files** — on Drop links, list what you need ("Passport scan",
  "Signed lease") and send one link. The page has a slot for each item, and you
  see what has arrived and what is missing. *Ask again* reopens an item when a
  scan is unreadable. People with the link see that something was received, but
  can't see its file name or download it. Requests last up to 7 days; agents can
  create them too.
- **Send to this machine** — the Send page now lists the computer Owldrop runs
  on, so a phone or laptop with Owldrop open in its browser can put files in
  that inbox without a drop link. Auto-save applies as usual.
- **Send folders** — drop a folder on the Send page or use *Choose folder…*.
  It arrives as a zip with its structure intact.
- **Sends wait for offline devices** — a file for a device that is asleep or
  switched off stays in Owldrop and goes out when the device is back, even if
  you close the page or restart. The Send page shows what is waiting, with
  *Try now* and *Cancel*. Owldrop keeps trying for 7 days and holds up to
  20 GiB.
- **Retry for failed sends** — one click hands the file to the same queue.
- **Mullvad favourites and country filter** — star a server to keep it at the
  top of the Mullvad page, and pick a country from the list to see only its
  servers.

### Fixed

- **Paths and addresses use the right font** in the desktop app on Linux,
  instead of a serif one.
- **A custom global shortcut survives a restart.** It was saved but not loaded.
- **Mullvad servers stay in order** instead of swapping places on each refresh.
- **A send to a device that stopped responding** ends with an error after two
  minutes instead of staying at 0% forever.
- **Drop link uploads auto-save right away** instead of up to 30 seconds later.
- **Opening Owldrop while it is already running** no longer offers Owldrop's own
  program file for sending.
- **Drop links stay in order**, newest first, instead of changing places.
- **A drop link upload that fails partway** no longer leaves some of its files
  in the inbox.

## [0.14.0]

### Changed

- **New look** — the app, its icon, the drop link page and owldrop.app share
  one redesign: graphite and pine green instead of purple, with a typeface
  that looks the same on every system. Colour now has a meaning: green is an
  action or a success, gold is waiting for you, red is a failure.
- **Light theme** — switch between light and dark from the sidebar, or follow
  the system in Settings. Each device keeps its own choice.
- **Sidebar navigation** — every page is one click away with its counts, and
  the tailnet status stays in view. On a phone it becomes a tab bar.
- **Pick devices without opening a menu** — the Send page lists your devices
  with their connection, and shows who a dropped file goes to.
- **The macOS disk image carries Owldrop's own icon and background.**

## [0.13.0]

### Changed

- **The app works on a phone screen** — file names get the full width with the
  buttons below, and nothing runs off the side any more.
- **Deleting a file asks first** — so do clearing the history, clearing the
  Sync board and replacing the agent token.
- **Clearer screens** — Settings is regrouped, with addresses you can copy
  and a hidden agent token. The inbox shows its tools only when there are
  files. Lists say when they are loading, failed to load (with Retry) or have
  no matches.
- **Drop links explain who can open them**, and list the public address first.
- **Keyboard and screen readers** — dialogs close with Escape and hold the
  focus, the focused control is visible, and controls are labelled.

### Fixed

- **Ctrl+D and Ctrl+S no longer act on the selected file** — bookmarking the
  page permanently deleted it.
- **Files from drop links save and delete everywhere** — keyboard shortcuts,
  *Save to…* and *Save all* failed on them.
- **Dropping a folder on a drop link page works** — it ended in "network
  error". The page also shows the expiry in the visitor's time zone, and no
  longer names the sender as the recipient.
- **A cleared device selection stays cleared** on the Send tab, instead of
  coming back with the next refresh.
- **Failed sends stay listed** until you dismiss them, and a send reports once
  instead of twice.
- **Links to other sites open** from the desktop app, and on the device you are
  using when Owldrop is open in a browser.
- **Copy on the Sync board** works over plain http://.

## [0.12.1]

### Changed

- **Anonymous usage stats count days in use, not launches** — an app that
  stays in the tray now reports one heartbeat per day, and events from the
  last minute are sent on quit instead of being lost. Builds from source
  (version `dev`) no longer report anything.

### Security

- **Quitting on macOS stops "Send to anyone" shares** — the app exited
  before ending its shares, so a share link could keep working after Owldrop
  was closed.
- **Go 1.27.5 and `golang.org/x/net` 0.64.0** — fix six reachable
  vulnerabilities in HTTP, upload and JSON handling. The bundled tailcat is
  rebuilt with both, plus `pkg/sftp` 1.13.13, which stops the recipient of a
  share from crashing it.

### Fixed

- **Opting out of usage stats takes effect immediately** — events recorded
  in the minute before switching them off were still sent.

## [0.12.0]

### Changed

- **Wails 3.1.0** (from 3.0.0-beta.5) — the desktop framework's first stable
  line. Picks up 3.0.0's fix for GHSA-2p5f-2gx8-mh8m (cross-origin frames
  sending reserved `wails:` messages on Linux) and a safer self-updater that
  validates an update and rolls back a damaged one. The Ubuntu 24.04
  (GTK3 / WebKit2GTK 4.1) build is still supported.
- **Vite 8, @vitejs/plugin-react 6, TypeScript 7** for the UI build (TS 7's
  native compiler typechecks in under a second).

### Fixed

- **Linux deb/rpm packages now include tailcat** — the GTK4 packages
  (Ubuntu 24.10+, Debian 13+, Fedora, Arch) in 0.11.0 and 0.11.1 were missing
  the bundled tailcat and the `owldrop://` link handler, so *Send to anyone*
  and *Receive via tailcat* needed a separate tailcat install and share links
  didn't open in Owldrop. The release tooling now checks the packaging before
  every release.
- **Ubuntu 24.04 packages show the right version** — the GTK3 deb/rpm were
  labeled 0.7.3 regardless of the actual release.

## [0.11.1]

This is the first published 0.11 release: 0.11.0's macOS build never ran,
so it got no GitHub release or self-update. Everything listed under 0.11.0
below ships here: **Send to anyone** and **Receive via tailcat** (share files
with people outside your tailnet, open share links straight in Owldrop),
tailcat bundled in every package, and the 0.11.0 security updates.

### Fixed

- **macOS release build** — moved to GitHub's `macos-15` runner; the retired
  `macos-14` image cancelled the 0.11.0 macOS job before it started.

## [0.11.0]

### Added

- **Send to anyone (tailcat)** — share files with people who aren't on your
  tailnet. In the Send tab, *Send to anyone → Share files…* starts a
  read-only [tailcat](https://github.com/tailscale/tailcat) file server for
  just those files and copies a share link. Transfers are WireGuard-encrypted
  end to end and usually peer-to-peer; neither side needs a Tailscale
  account. Each share gets a fresh address and stops after 15 minutes,
  1 hour or 24 hours, or when you press *Stop* or quit Owldrop. Files shared
  from the OS can go out the same way (*Send via tailcat*).
- **Receive via tailcat** — Inbox → *Receive via tailcat…*: paste the link,
  address or `tailcat cp` command, preview the files, and download them into
  a folder with progress. No terminal needed. Received files show up in
  History.
- **Share links open in Owldrop** — a share link (`owldrop.app/r#…`) has an
  *Open in Owldrop* button that hands the share to the app (new `owldrop://`
  URL scheme on Windows, macOS and Linux). Recipients without Owldrop see the
  tailcat command instead. The key stays in the link's `#fragment`, which is
  never sent to owldrop.app.
- **tailcat comes with Owldrop** — the macOS app, Windows installer, deb/rpm
  packages, Docker image and Nix package now include tailcat, so nothing
  extra needs installing.

### Security

- **Go 1.27.4** — fixes a reachable `net/http` vulnerability
  (GO-2026-6859) in every build: desktop, Docker, Nix.
- **Dependency updates** — `klauspost/compress` 1.20.2 (GO-2026-6865),
  `tailscale.com` 1.104.7, `golang.org/x/crypto` 0.59.0; web UI npm packages
  updated within their ranges (clears a moderate `seroval` advisory); site
  `wrangler` 4.162.0. `govulncheck` and `npm audit` report nothing.
- **Bundled tailcat is patched** — tailcat 0.7.0 is built with its
  vulnerable dependencies (`golang.org/x/net`, `golang.org/x/crypto`,
  `klauspost/compress`) raised to fixed versions and on Go 1.27.4;
  `govulncheck` on the shipped binary is clean.
- **tailcat downloads are bounded** — a share can't send more data than it
  listed for a file, and a download is refused if the share grew after you
  previewed it.

## [0.10.4]

### Added

- **Update popup** — when a newer release is out, Owldrop says so on startup
  and updates from the popup itself: *Update now* replaces the app in place and
  restarts into the new version, or *Download the latest version* opens
  owldrop.app/#downloads for builds that cannot update themselves (Linux
  packages, Docker, Nix, Store installs). *Later* hides it until the next
  start — it asks again on every launch, and the banner above the tabs stays
  up meanwhile.

### Fixed

- **Mullvad exit nodes no longer clutter the send picker** — the Send tab
  dropdown listed hundreds of Mullvad VPN servers as unusable devices. They
  can never receive Taildrop and are now omitted from the Send tab, tray
  quick-send, MCP `list_devices`, and Settings visibility list. Self-hosted
  exit nodes still appear.
- **Version checks never found a new release** — the poll asked the GitHub
  releases API, but the install repo publishes its binaries as feed files and
  has no GitHub releases, so every check got a 404 and stayed silent. It now
  reads the same release manifest the desktop updater installs from.
- **Desktop builds never showed the update banner** — `/api/update` reported
  only the Wails updater's state, which stays idle until someone opens Settings
  and checks. It now answers from the version poll until the updater has
  checked for itself.
- **Linux desktop builds could not check for updates at all** — the feed has no
  Linux artifact, so every check failed with "no artifact for linux/amd64" and
  the popup only ever had an error to show. Linux now skips the in-place
  updater entirely and uses the version poll, so the popup and Settings point
  at the download page.
- **"Download from GitHub" opened an empty releases page** — the install repo
  has no GitHub releases. The buttons and the install error message now point
  at owldrop.app/#downloads.
- **"Update installed" toasted before the update was installed** — it fired
  when the download finished, before verification and the binary swap. It now
  fires once the update is ready to restart into.

## [0.10.3]

### Security

- **LAN mode docs no longer say tailnet-only** — the Settings checkbox said
  LAN mode let devices on your tailnet open the app. The README did not say
  the app listens on every interface or warn about public Wi-Fi, where any
  device that reaches the app can use it. Both now warn to
  enable LAN mode only on a network you trust. No behavior change (#4).

## [0.10.2]

### Security

- **Mutating routes require POST** — the session-token check only ran on
  non-GET requests, so a GET carrying a JSON body could reach `/api/open`,
  `/api/save`, `/api/delete`, `/api/mkdir` and `/api/devices/hidden` without
  the token. Those routes now accept POST only.
- **`GET /api/mcp` requires the session token** — it returned the MCP bearer
  token to any peer that could reach the app.
- **Funnel gate fails closed** — when the daemon's serve-config had never been
  read, the gate assumed Funnel was off and let public Funnel traffic reach
  the full app. An unknown state now gates the same as an active Funnel.
- **Release workflow passes `github.ref_name` through an environment
  variable** instead of interpolating it into the shell script.
- **Dependency advisories** — Go stdlib findings fixed in Go 1.27.3 and
  `golang.org/x/net` v0.60.0 (both reachable from this code per govulncheck);
  `web/` vite 7.3.7 (high advisory in 7.0.0–7.3.6); `site/` wrangler 4.152.0
  (up from 4.147.0, which npm audit flagged).

### Fixed

- **Blank window on Linux with mesa 26.2.4** — WebKitGTK 2.52.5, the version
  the Nix package was built against, aborts in its sandboxed web process when
  the host's EGL vendor is mesa 26.2.4 (`Could not create default EGL display:
  EGL_BAD_PARAMETER. Aborting...`), leaving the desktop window empty. The
  flake's nixpkgs input moves from 2026-07-30 to 2026-10-06 (WebKitGTK 2.54.1,
  GTK 4.22.4, mesa 26.2.4), which renders correctly against the current driver
  stack.

- **Infinite loop on unreadable save targets** — `conflictFreeName` retried
  forever on any `os.Stat` error other than not-exist (e.g. permission
  denied in the target folder); it now returns the error.

- **macOS menu-bar icon renders as a solid square** — the tray used the app
  icon, an opaque rounded square. macOS tints template images from their alpha
  channel alone, so the owl vanished and the menu bar showed a plain square.
  The darwin tray now uses a black-on-transparent owl silhouette generated by
  `tools/genicon` (`tray_template.png`). Windows and Linux keep the colour icon.

### Changed

- **Go 1.27.3 toolchain** — `go.mod`, the Dockerfile and the Nix package build
  with Go 1.27.3. nixpkgs' `go_1_27` still ships 1.27.1, so the flake
  overrides its version and source.

## [0.10.1]

### Security

- **Dependency & security refresh** — `tailscale.com` v1.102.3 → v1.104.0,
  `golang.org/x/crypto` v0.55 → v0.57, `x/net` v0.58 → v0.59, `x/mod` v0.40 →
  v0.41, plus `x/sys`, `x/text`, `x/sync`, `x/term`, `x/time`, `x/oauth2` and
  transitive bumps (wireguard-go, gvisor, klauspost/compress, mdlayher/netlink,
  pires/go-proxyproto). `govulncheck` reports no reachable vulnerabilities on
  both the server (`-tags server`) and Windows desktop builds.
- **npm advisories fixed** — `web/` had picked up a critical `seroval`
  advisory (via `@tanstack/router-core`) and a high `source-map-js` one (via
  `postcss`); `site/` moves to `wrangler` 4.147.0, dropping the vulnerable
  `undici`/`miniflare` pair. Both npm audits are clean.

### Changed

- **Go 1.27.1 toolchain** — required by tailscale v1.104.0. `go.mod`, the Nix
  package, and both Dockerfiles build with Go 1.27.1 (nixpkgs only ships
  1.26.5/1.27rc2, so the flake keeps its pinned from-source toolchain).
- **Frontend dependencies refreshed** — React 19.2.8 → 19.3.0, TanStack
  Router 1.170.18 → 1.170.41 and Query 5.101.4 → 5.104.1 within the pinned
  majors.
- **`scripts/vulncheck.sh` always installs a current `govulncheck`** — an older
  ambient analyzer refuses a module whose `go` directive is newer than its
  toolchain, failing the release preflight for the wrong reason.

## [0.10.0]

### Added

- **Mullvad VPN tab** — manage your Mullvad VPN connection straight from the
  UI: every Mullvad exit node your tailnet offers, grouped by country with a
  filter, one-click connect, live connection status and an allow-LAN-access
  toggle. Mullvad servers are exit-node peers in the tailnet, so switching
  goes through the same LocalAPI machinery as `tailscale set --exit-node` —
  no shell-outs, works in tsnet mode too. Requires the Mullvad add-on enabled
  on your tailnet; the tab shows setup guidance when no Mullvad nodes are
  available.

### Fixed

- **Release builds reported the wrong version** — the platform build
  Taskfiles hardcoded `appVersion=0.8.0`, so 0.9.0 and 0.9.1 shipped claiming
  to be 0.8.0: usage stats never saw a 0.9 install, and the in-app updater
  kept offering an update that was already installed. The version is now read
  from `build/config.yml` (the single source of truth) at build time, and the
  release preflight fails if a Taskfile hardcodes it again.
- **Stats page hid newly shipped versions** — the "Versions in the wild"
  table listed only the eight most-installed versions, so a fresh release
  with a single early adopter was invisible; it now lists every version with
  a last-seen date.

## [0.9.1]

### Security

- **Dependency & security refresh** — `tailscale.com` v1.98.9 → v1.102.3,
  `golang.org/x/mod` v0.37 → v0.40 (fixes GO-2026-6179 / GO-2026-6180:
  `x/mod/sumdb` transparency-log tile verification bypass and unauthenticated
  hash handling in Lookup), `golang.org/x/crypto` v0.53 → v0.55,
  `golang.org/x/net` v0.56 → v0.58, plus `x/sys`, `x/text`, `x/sync`,
  `x/term`, `x/time` and transitive bumps (wireguard-go, klauspost/compress,
  rtnetlink). `govulncheck` reports no reachable vulnerabilities on both the
  server (`-tags server`) and Windows desktop builds; npm audits for `web/`
  and `site/` are clean.

## [0.9.0]

### Added

- **Agent MCP (tailnet)** — Streamable HTTP MCP on `/mcp` for tailnet agents:
  inbox, send, Sync, and drop links via a dedicated bearer token (off by
  default). Public Funnel URLs do not expose MCP.

### Fixed

- **Global shortcut no longer hijacks Ctrl+Shift+T** — every browser uses
  Ctrl+Shift+T to reopen a closed tab, and Owldrop registering it globally
  stole that key system-wide (reported on Linux Mint: Vivaldi and Edge both
  opened Owldrop instead). The default is now **Ctrl+Alt+O**, and the
  shortcut is configurable in Settings → Shortcuts — it re-registers live,
  no restart needed.
- **Release pipeline on Go 1.26.6** — govulncheck-clean builds (stdlib
  security fixes + `x/net` bump); server/Docker builds no longer link the
  desktop updater; the Nix package and Docker image build with the fixed
  toolchain.

## [0.8.0]

### Added

- **Activation scoreboard** — telemetry now records `sync_item_added`,
  `drop_link_used`, and `drop_link_failed`. The stats page tracks download →
  install → first successful transfer (file, Sync, or drop-link upload) and
  14-day repeat, instead of treating daily opens as the product metric.
- **Empty inbox onboarding** — an empty inbox is a first-run, not a calm
  empty state: drop a test file, copy a drop link, paste on Sync, or scan a
  phone QR (HTTPS Serve or LAN).
- **Household drop box** — landing page and first-run copy position Owldrop
  as one always-on receive node. Tagged devices in Send explain why Taildrop
  cannot reach them and offer a drop link to *this* machine.
- **OS share / Open With** — files handed to the app (second instance, argv,
  Linux `%F`, macOS document types, Windows Send to / context menu) land on
  the Send tab to pick a device.
- **tsnet Funnel** — a tsnet node now serves public `/drop/*` links on
  `:443` when Funnel is allowed (still no Taildrop inbox).
- **Runnable builds** — CI ships a universal Mac zip (amd64 + arm64) and a
  GTK3 / WebKit2GTK 4.1 Linux package that runs on Ubuntu 24.04 LTS.

### Changed

- Creating a drop link copies the URL a recipient can actually open (Funnel
  public URL when Public access is on).
- Sync is on the marketing site as a phone→desktop scratchpad, not clipboard
  sync.
- Docker/NAS docs state the tagged-node gap and that host-socket is the
  path with a real inbox.

### Fixed

- Privacy policy wording now matches the opt-out toggle (it previously said
  opt-in in the body).

## [0.7.3]

### Added

- **Session token now persists in the config file** instead of being minted
  per process start. On Docker/NAS installs (config in the `/data` volume)
  an already-open UI keeps working across container rebuilds and updates —
  no more 403s (and re-auth) on every image update. Covers the lost-volume
  case too: the UI reloads once to pick up a freshly-embedded token when a
  mutation is refused.
- **Hidden devices** — Settings → Hidden devices lets you remove a device
  from the Send picker and the tray's quick-send menu. Hidden devices can
  still receive files; the setting persists in the config file.
- **Trusted domains for reverse proxies** — Settings → Trusted domains
  lets you serve the app at your own hostname through a reverse proxy
  (e.g. `drop.example.com`, subdomains included) while keeping the default
  DNS-rebinding protection for everything else.
- **tsnet mode now reads status from the embedded node** — with
  `OWLDROP_TSNET=1` (no host Tailscale) the app's local API client talks
  to the in-process node instead of a missing host socket, so the
  tailnet-state indicator and self MagicDNS name reflect the node itself.
  Taildrop inbox/send still need a tailscaled daemon and remain unavailable
  in tsnet mode.

### Security

- `index.html` is served with `Cache-Control: no-store` so a stale cached
  page can never keep sending a dead session token.

## [0.7.2]

### Fixed

- Windows headless builds (`GOOS=windows -tags server`) failed to compile against
  Wails v3 beta.2 (`undefined: windowsWebviewWindow`). Bumped Wails to
  `v3.0.0-beta.5`, which correctly excludes Windows webview code from server
  builds.
- Serve/Funnel LocalAPI client no longer hardcodes the Linux Tailscale socket
  path; it uses the same cross-platform `local.Client` as the rest of the app
  (fixes Serve/Funnel on Windows and other non-Linux hosts).

### Added

- `scripts/vulncheck.sh`: fails on high/critical npm advisories in `web/` and
  `site/`, and on reachable Go/Wails vulns via `govulncheck`.
- CI workflow on PRs and `main`, plus a required `vuln` job in the release
  pipeline; `scripts/bump-release.sh` runs the same check locally before
  bumping.
- Marketing site now pins `wrangler` in `site/package.json` so deploys and
  audits use a lockfile instead of floating `npx wrangler`.
- `buildWindows.sh` for a quick headless Windows cross-compile.

### Security

- Bumped `nanoid` (web transitive) and `golang.org/x/text` to clear high
  advisories caught by the new vuln gate.

### Changed

- Release packaging installs Wails CLI `v3.0.0-beta.5` to match `go.mod`.
- Stopped tracking Cloudflare Wrangler cache/state under `site/.wrangler`.

## [0.7.1]

### Added

- Update to new release banner
- Fixed last release issue

## [0.7.0]

### Added

- Tailscale Serve integration: toggle tailnet-only HTTPS on your MagicDNS name
  with automatic Let's Encrypt certificates, managed through the daemon's
  serve-config API (no CLI needed). Funnel moved onto the same config manager
  so CLI-configured funnels and the in-app toggle can never disagree.
- Per-drop-link auto-save: each link can route its uploads into a specific
  folder, even when global auto-save is off. Configured via the link row.
- Peer transport badges in the Send picker: each device shows whether the
  connection is direct or relayed, with the relay region when applicable.
- tsnet mode for headless server builds (`OWLDROP_TSNET=1`): the container
  joins the tailnet as its own node when no host `tailscaled` exists. UI, drop
  links, and Sync work without a host daemon.
- Per-drop-link upload rate limiting: each link can cap uploads per minute
  (token bucket). Rate-limited uploads return 429 with a `Retry-After` header.
  Configurable in the create-link form or via `ratePerMin` in the API.
- tsnet state persistence: the embedded node stores its state under the config
  directory so auth keys survive container restarts.
- Server build now checks save-directory writability at startup and logs a
  warning when the folder isn't usable.
- `build.sh` and updated `run.sh`: one-command build (frontend + Go).

### Fixed

- Serve-config writes use POST with `If-Match` etag (the daemon rejects PUT)
  and refetch the etag before every write so CLI-made changes aren't silently
  clobbered.

### Changed

- In-app header logo is now the owl-eyes mark, matching the tray and app icons.
- Drop-link creation API now accepts `ratePerMin` (0 = unlimited).
- MagicDNS hostnames appear in LAN URL listings for stable cross-device access.

## [0.6.5] - 2026-08-08

### Added 

- Added CI for windows build to have a signing for downloading via the microsoft store - still awaiting certificiation in Microsoft Partner Center.
- Added a new sync tab for easily copying links to and from machines (main use case is for mobile -> desktop text syncing while there is no mobile app)
- Cleaned up some old docs

## [0.6.4] - 2026-08-08

### Fixed

- Release pipeline: the changelog is no longer required for the publish step,
  so a missing file can never block a release (no user-facing changes).

## [0.6.3] - 2026-08-08

### Added

- Privacy policy and legal pages on the public site.

### Fixed

- Send tab: dropping or selecting a file did nothing — the client threw
  `ReferenceError: uuid is not defined` before any transfer started. A missing
  import, introduced by the 0.5.10 security refactor, broke file
  drop/picker/paste on every platform (report: #1).
- Frontend builds now run `tsc --noEmit` before bundling, so a missing import
  can never silently ship again.

### Changed

- Public site: the version pill is fetched from the live update manifest
  instead of being baked in, so it can no longer go stale.

## [0.6.2] - 2026-08-08

### Changed

- Docker image (`ghcr.io/rastavich/owldrop`) — the NAS/self-hosted story — is
  now the release focus alongside the desktop apps.
- CI: release artifact downloads are scoped to the expected patterns and the
  docker build-record artifact is disabled, so release housekeeping no longer
  breaks artifact downloads.

## [0.6.1] - 2026-08-08

### Security

- Trivy scan: updated vulnerable packages in the Docker image.

### Changed

- CI: dropped the `type=gha` docker cache (its cache artifact broke catch-all
  artifact downloads).

## [0.6.0] - 2026-08-08

### Added

- Headless server mode and a Docker image for NAS/self-hosted setups (mount
  `tailscaled`'s socket, open the UI from any device on your tailnet).
- Public site demo video.

### Changed

- CI builds and pushes the `ghcr.io/rastavich/owldrop` container image on every
  release.

## [0.5.10] - 2026-08-07

### Security

- Hardened local API path handling and updater checks; stricter treatment of
  risky file extensions when opening saved files.

## [0.5.9] - 2026-08-07

### Changed

- Project rename and packaging cleanup.

## [0.5.8] - 2026-08-07

### Removed

- The relay/billing integration (retired).

## [0.5.7] - 2026-08-07

No user-facing changes (build/version maintenance).

## [0.5.6] - 2026-08-05

### Fixed

- Send picker: target checkbox no longer flex-grows to half the row.

### Added

- One-command release scripting (`scripts/bump-release.sh`) for the maintainer.

## [0.5.5] - 2026-08-05

### Added

- ntfy phone notifications: ping your phone when a file is sent to it.
- Send UX: delivery confirmation and where-it-landed hints per target OS.
- Tailscale setup guidance: if the client is missing, a banner offers to
  download Tailscale.

### Changed

- Funnel ingress node hidden from the send picker.
- Relay infra updates (Railway relay URL).

## [0.5.4] - 2026-08-04

### Fixed

- Windows installer now stops a running instance first — a locked exe was
  blocking installs.

## [0.5.3] - 2026-08-04

### Added

- Self-updater: check for + install updates from Settings (Windows/macOS,
  public update feed).

## [0.5.2] - 2026-08-04

### Changed

- Relay mode enabled by default in release builds.

## [0.5.1] - 2026-08-04

### Added

- Relay mode with server-enforced premium drops + billing.

### Changed

- CI smoke-tests Windows and macOS binaries on their native runners.
- CI publishes artifacts to the public install repository.
- Regenerated platform assets (fixed bad defaults); desktop `Exec` entry fixed.

## [0.5.0] - 2026-08-03

### Added

- Single-instance lock: launching a second copy binds to the running instance
  instead of clobbering the port.

### Removed

- The AppImage release artifact (broken with bundled WebKit; .deb/.rpm and the
  Nix package remain the supported Linux options).

## [0.4.0] - 2026-08-03

Initial release.

### Added

- A desktop inbox for Tailscale's Taildrop: incoming files appear the instant
  they arrive, with one-click save/delete, auto-save to a folder, and
  drag-and-drop replying.
- Multi-device send and LAN mode (no Tailscale account needed).
- Paste-to-send (images and text), tray quick-send, keyboard shortcuts and
  hotkeys, type filters.
- Full local history with export; inbox search; batch save.
- Public drop links: short-lived upload URLs so anyone can drop files into
  your inbox; upload multiple files at once; folders arrive as one zip; funnel
  management (public URL + enable/disable toggle).
- File dialogs for saving, open-with-warning for risky files, notification
  preferences.
- Packaging for Windows, macOS, and Linux; `nix run .#tailscale-drop` on
  NixOS.
