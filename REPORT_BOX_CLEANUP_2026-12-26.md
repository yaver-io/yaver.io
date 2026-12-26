# Yaver Box clean-up and the work after it: report (26.12.2026)

Written as the work goes, by the session on the Mac mini that owns all remaining Yaver work since
26.12. Code is the source of truth; every claim here names the commit or the check behind it.

## Still needed from the owner

a. **Yaver's own Cloudflare account for boxes**, plus an API token limited to tunnels and DNS for
   the box domain. Nothing can be reached from outside the home until it exists.
b. **Android:** Yaver's upload keystore and the Play service-account file, or a Play upload-key
   reset. The keystore is on neither Mac; the only known copy is in GitHub's secrets.
c. **Size and cost approval** for the one always-on coordination server (Hetzner).

## Settings and servers to switch off (not in the repository; not touched by this session)

- Backend deployment settings: cloud provider tokens (Hetzner, AWS, Azure, GCP), the payment
  webhook secret, `TEST_MODE_ENABLED`.
- Outside timers that call `/crons/run` (cloud lifecycle jobs): find and stop.
- The old relay server that still answers at its old address: find and stop.
- Cloudflare Workers of the old product (`access-channel`, `gateway`): their code is deleted
  here (B2); whether they are still deployed was not checked.
- Published packages of the old product (npm `yaver-cli`, feedback SDKs, `yaver-sdk`, pub.dev,
  PyPI, MCP registry entries): their source is deleted; the published copies are untouched.

## State at a glance

| Step | What | State |
|---|---|---|
| A | Box starts none of the old product (`runServe` guard + test) | written, test run queued |
| B | Build output, strays, old folders, `sdk/`, old docs and notes | done, 9 commits below |
| C | Old GitHub workflows, store listing scripts | done |
| D | Website | not started |
| E | Go agent, group by group | not started |
| F | Backend (routes, files, tables) | not started |
| G | Phone app and native surfaces; relay | waiting: the release session is still running (rule 2) |
| H | CLAUDE.md rewrite | not started |

## How the checks run

This Mac is shared with Talos (Talos first) and with the release session. Every build and test
goes through `~/talos-jobs/job run`, one at a time, Go cache and temp files on the external disk
(`GOCACHE`, `GOTMPDIR` on `/Volumes/Mini-Samsung/yaver-cleanup-1226/`, `GOGC=50`, `-p=2`). The
worktree is sparse; `signin`, `cloudflare`, `electron`, `.github` and the whole of `backend` were
added to it (per-worktree setting).

Agent check after every agent step: `go build ./...`, `go vet .`, the box tests
(`TestBox|TestOpenBoxSealed|TestAutoTunnel|TestOutsideABox|TestKvm|TestKVM|TestCapture|TestAuth|TestRecover|TestPower|TestKeepUp|TestAI`),
and a `GOOS=linux GOARCH=arm64` build.

## Step A: a box starts none of the old product

`runServe` (`desktop/agent/main.go`) now wraps every old start-up in `if !isYaverBox() { … }`:
model ledger, screen-log install and resume, dev-child reaper, editor MCP setup, git CLI probe,
runner auto-detect (it could even prompt on stdin), project discovery and mobile prewarm, task
retention, tmux install and adoption, Chrome download, cloud-workspace defaults, model-defaults
refresh, git credential hydration, CI runner resume, provision post-claim, package registry warm-up,
relay password smoke, relay bus, LAN bus (UDP), access channel (WebSocket), MQTT, access request
consumer, peer heartbeat, scheduler, Convex state sync, feedback and design-reference managers,
containers, todo list and autopilot, companion reconcile, mesh (WireGuard, default-on before),
morning summary, chat bot, SSH control channel, peer heartbeat watcher, job queue, relay source
worker, feedback work worker, and the relay manager's relay list and loops.

Still started on a box, on purpose: device registration and heartbeat, metrics sampler (rides the
heartbeat), auto-update, resource watchdog, custodian (disk hygiene), TLS cert, HTTP server, LAN
beacon (the phone finds a box at home through it), Cloudflare auto-tunnel (already off on a box),
the box's own tunnel, disk health, the flight recorder, and the box watchers (`watchBox`,
`boxScreen.follow`, `boxKeep.watch`). The relay manager object is still created (other code holds
it) but connects to nothing on a box. Guests who used the relay ticket path therefore cannot reach
a box any more; that path was already refused by the new backend (hand-off of 26.12) and moves to
grants in step 8.

Test: `desktop/agent/box_serve_guard_test.go`, `TestBoxServeStartsNoOldProduct`. It parses
`runServe` and fails when any of 50 old start-up calls sits outside an `if !isYaverBox()` block.
Guard broken once on purpose (the `chatBot.Start` guard removed): result pending.

## Step B: things nothing compiles against

| Commit | What | Files | Lines |
|---|---|---|---|
| 208f7ef8 | B1 build output and strays: Swift SDK build cache, relay binary, terminal smoke binary, old CLI tarball, voice recordings, `.codex-tmp/`, `demo-videos/`, old store screenshots | 1,468 | 14,953 |
| 1c32e102 | B2 31 top-level folders: `demo`, `embedded`, `testing`, `tasks`, `mobile-headless`, `web-headless`, `mcp`, `access-channel`, `gateway`, `mentra-miniapp`, `yaver-tests`, `apple`, `cloud`, `infra`, `cloud-image`, `pi-image`, `firmware`, `plugins`, `tests`, `examples`, `ci`, `e2e`, `desktop/app`, `desktop/installer`, `desktop/vsr-runtime`, `opencode-plugins`, `android-shared`, `.agents`, `.autorun`, `.opencode`, `.yaver` | 886 | 145,974 |
| 028f4f55 | B3 `sdk/` except `sdk/feedback/react-native` | 195 | 46,729 |
| 6155d39d | B4a old root notes, plans and root config (MCP registry entries, GitHub Action, Vercel, Nix, workspace file) | 42 | 9,530 |
| 599537fe | B4b old `docs/` | 548 | 173,544 |

Checked before each deletion: `git grep` of the kept code (agent, web, phone app, backend,
`signin`, box gate, electron, box scripts, deploy) for imports, build paths and file reads of each
folder. The only hits were words in old code and comments, except:

- `sdk/feedback/react-native` is imported by the phone app (`DogfoodOverlayContext.tsx`, loaded
  by `_layout.tsx`) and watched by `metro.config.js`. Kept until the phone-app step.
- `web/lib/totpSecurityParity.test.ts` reads `desktop/app/src/renderer/index.html` (deleted);
  fixed in the web step. `mobile/src/lib/clientSessionSurfaceContract.test.mjs` names
  `desktop/app` and `desktop/installer`; it goes with the phone-app step.
- `docs/architecture/FAILURE_SIGNALS.json` is read by `web/lib/failureSignalParity.test.ts`; kept
  until the web step.
- Kept docs: `BOX_FIRST_TEST`, `BOX_REMOTE_PATH`, `BOX_UNUSED_STACK_AUDIT`, `CAR_BOX_PLAN`,
  `architecture/HARDWARE_KVM_REMOTE_PC_TODO.md` (the stick), `planning/LICENSING.md` (README links
  it), and four harness docs that `hardware/yaver-harness-jig` links to.
- `download/` (a Worker for Android install files) kept: Android is the owner's.
- `hardware/` kept whole (rule); its folders other than the box and the stick are the owner's
  call (audit F2).

## Step C: what fires by itself

| Commit | What | Files |
|---|---|---|
| 32f25af8 | C1 workflows on a timer (6) | 6 |
| 9cf4e3b4 | C2 workflows on every push to main (18), including the cloud and sandbox image builds | 18 |
| eff9a288 | C3 old tag releases (`cli/v*`, `relay/v*`, `pi-image/v*`, SDKs, installer) and old manual workflows | 58 |
| e8156268 | C4 `scripts/set-appstore-info.py`, `set-playstore-info.py`, `scripts/screenshots/`, `upload-playstore-screenshots.py` | 13 |

Kept workflows (11), all manual or on the box tag `hardware-kvm/v*` only, none on push or timer:
`release-physical-kvm`, `release-apple-surfaces`, `release-mobile`, `release-android-all`,
`release-android-tv`, `verify-android-keystore`, `release-gui`, `microsoft-store-release`,
`xbox-store-package`, `release-web`, `release-backend`. The Android ones stay because Yaver's
upload key exists only in GitHub's secrets.

## For the next session, if this one stops

- Worktree `~/yaver-cleanup-1226` (sparse; see "How the checks run"). Scripts on the external
  disk: `agent-check.sh` (the agent check above), `break-a.sh` (step A guard break).
- The release session (`yaver-box-release-1225`) holds the build slot with its iPhone signing
  proof; do not touch `mobile/`, `tvos/`, `watch/`, `visionos/` or mobile scripts until its report
  says it is done.
