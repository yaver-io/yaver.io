# What the Yaver Box does not use: audit of the whole repository

Date: 2026-12-26. Read from `main` at `19cdd623`. Nothing was built, run, tested, deleted or
deployed for this audit; every number comes from reading files and from `git`.

The product is the box: a Raspberry Pi, a USB stick that acts as keyboard and mouse, and an HDMI
capture card next to a PC. This file lists everything in the repository that the box product does
not reach, so the owner can decide what to delete.

## How "used by the box" was decided

1. **Go agent.** Start from what a box serves: the table `boxServedRoutes` in
   `desktop/agent/box_routes.go` (`/health`, `/info`, `/identity/prove`, `/auth/pair/`,
   `/auth/recover`, `/auth/status`, `/auth/factory-reset`, `/agent/status`, `/agent/update`,
   `/agent/self-heal`, `/kvm/`, `/capture/frame.jpg`, `/box/`, `/mcp`), plus every file named
   `box_*`, `kvm*`, `physical_kvm*`, `capture*`. From the handlers of those routes a script
   followed every name they mention, declaration by declaration, across the package. The route
   registration function, `main`, `runServe` and the old MCP tool list were not followed (they
   mention everything). This is a name match, not a compiler: it finds too much rather than too
   little. Files were then grouped by the first word of the file name.
2. **Phone app and website.** Start from the screens that are allowed
   (`mobile/src/lib/appRoutes.ts`; for the web: front page, `/pcs`, sign-in pages, `/api/box`,
   legal, download) and follow `import` lines file by file.
3. **Backend.** Tables touched by `boxes.ts`, `boxPolicy.ts`, `ownership.ts`, the sign-in files
   and the device files; HTTP routes matched against the text of the reached phone, web, agent,
   TV, watch and `signin/` code.
4. **Everything else** (native apps, scripts, docs, workflows): by file name and by the two box
   reports of 25.12. Where nothing was traced, the "I could not verify" list says so.

Verdicts:

- **KEEP**: the box needs it.
- **KEEP FOR NOW**: old shared code that box code still imports. It has to be untangled first.
- **REMOVE**: nothing in the box product reaches it.
- **DECIDE**: a product call for the owner; the call is named.

## Summary

Whole repository: **8,571 files, about 1,769,000 lines of text** (binary files have no lines).

| # | Group | Verdict | Files | Lines |
|---|---|---|---|---|
| A01 | Agent: box, stick, picture (`box_*`, `kvm*`, `physical_kvm*`, `capture*`) | KEEP | 38 | 12,198 |
| A03 | Agent: sign-in, pairing, device identity, config | KEEP | 70 | 17,781 |
| A02 | Agent: `main*.go`, `httpserver*.go` (entry points, router) | KEEP FOR NOW | 7 | 33,845 |
| A04 | Agent: self-update, self-heal, restart | KEEP FOR NOW | 44 | 8,364 |
| A05 | Agent: vault and local secrets | KEEP FOR NOW | 16 | 4,858 |
| A06a | Agent: relay client, QUIC, tunnels, beacon, recovery | KEEP FOR NOW | 71 | 11,341 |
| A06b | Agent: mesh, message bus, SSH, Tailscale, egress, access channel | REMOVE | 102 | 25,877 |
| A07 | Agent: coding runners, tasks, tmux, terminal, autorun | REMOVE | 374 | 108,743 |
| A08 | Agent: dev server, hot reload, Hermes, native builds, cable push | REMOVE | 232 | 63,279 |
| A09 | Agent: remote runtime, old screen streaming, remote desktop, screen log | REMOVE | 139 | 36,890 |
| A10 | Agent: old MCP tools and the `ops` grand tool | REMOVE | 273 | 82,285 |
| A11 | Agent: build, deploy, publish, store, CI, doctor | REMOVE | 196 | 52,566 |
| A12 | Agent: cloud machines, managed boxes, billing, launch | REMOVE | 116 | 29,357 |
| A13 | Agent: projects, git, workspace, templates, switch engine | REMOVE | 153 | 48,487 |
| A14 | Agent: phone mini backend and bundled app services | REMOVE | 85 | 35,157 |
| A15 | Agent: browser automation, QA, test harnesses | REMOVE | 61 | 16,554 |
| A16 | Agent: feedback, black box, incidents, diagnostics | REMOVE | 101 | 25,340 |
| A17 | Agent: voice, companion, TV, glass helpers | REMOVE | 48 | 11,585 |
| A18 | Agent: Apple TV, Android TV, IR, EV, home, gateway, sandbox | REMOVE | 90 | 21,685 |
| A19 | Agent: Dockerfiles, probes, one committed binary | REMOVE | 14 | 3,417 |
| A20 | Agent: not classified by name (OAuth wizard, infra, node install) | DECIDE | 19 | 4,967 |
| A21 | Agent sub-packages (`testkit`, `mesh`, `arm`, `ghost`, `studio`, `robot`, `machine`, `netcapture`, `circuit`, `printer`, `cell`, and 11 more) | REMOVE | 284 | 48,463 |
| B1 | `relay/` (the old relay server) | REMOVE | 83 | 12,976 |
| C1 | Backend: sign-in, devices, box sharing | KEEP | 41 | 11,575 |
| C2 | Backend: `http.ts`, `schema.ts`, `userSettings.ts` | KEEP FOR NOW | 5 | 17,598 |
| C3 | Backend: old product functions | REMOVE | 123 | 29,316 |
| C4 | Backend: admin, push, hand-off, provisioning, survey, seed | DECIDE | 9 | 2,694 |
| D1 | Web: box pages, sign-in, legal, download and what they import | KEEP | 85 | 24,384 |
| D2 | Web: old dashboard, guides, blog, headset pages, old libs | REMOVE | 355 | 114,372 |
| D3 | Web: tests (most belong to old libs) | DECIDE | 107 | 10,505 |
| E1 | Phone app: box screens, sign-in and what they import | KEEP | 171 | 47,357 |
| E2 | Phone app: old screens, components and libs | REMOVE | 505 | 151,644 |
| E3 | Phone app: old native modules, Hermes loader, manifests, speech model | REMOVE | 97 | 17,116 |
| E4 | Phone app: tests | DECIDE | 66 | 5,987 |
| F1 | `signin/`, `cloudflare/box-gate/`, `hardware/yaver-box`, `hardware/yaver-physical-kvm` | KEEP | 45 | about 8,100 |
| F2 | `hardware/` other folders (connector box, edge Pi, harness jig, kits, lite v0) | DECIDE | 33 | about 1,700 |
| G1 | `sdk/` (feedback SDKs and client SDKs) | REMOVE | 1,646 | 89,467 |
| G2 | `cli/` (the npm package) | DECIDE | 42 | 7,842 |
| G3 | `electron/` (desktop app) | KEEP | 65 | 10,683 |
| G4 | `desktop/app`, `desktop/installer`, `desktop/vsr-runtime` | REMOVE | 23 | 17,303 |
| H1 | TV, watch, headset, Xbox: old screens kept out of navigation (by name) | REMOVE | 82 | 20,698 |
| H2 | TV, watch, headset, Xbox: the rest | KEEP | 164 | 25,243 |
| I1 | `demo/` | REMOVE | 345 | 48,088 |
| I2 | `e2e/` | REMOVE | 166 | 25,215 |
| I3 | `ci/` | REMOVE | 30 | 2,832 |
| I4 | `scripts/`: old product and relay | REMOVE | 192 | 27,530 |
| I5 | `scripts/`: box image, firmware, store and release lanes | KEEP | 71 | 10,536 |
| I6 | Small top-level folders of the old product (29 folders) | REMOVE | 413 | 66,179 |
| I7 | `shared/` (source of the `_core` copies in web and phone app) | KEEP FOR NOW | 28 | 2,657 |
| J1 | `.github/workflows` (93 workflows) | DECIDE | 94 | 13,396 |
| J2 | `docs/` except the three box documents | DECIDE | 555 | about 175,000 |
| J3 | Root notes and plans of the old product (about 30 files) | REMOVE | 30 | about 10,000 |
| J4 | Store texts and assets (`yaver-store-assets`, `electron/store`, `steam`, `playstation`, `submissions`) | DECIDE | 48 | about 2,800 |

### Totals

| | Files | Lines | Share of lines |
|---|---|---|---|
| REMOVE | about 6,350 | about 1,240,000 | about 70 % |
| DECIDE (docs, workflows, tests, `cli/`, store texts, a few backend files) | about 970 | about 224,000 | about 13 % |
| KEEP FOR NOW | about 170 | about 79,000 | about 4 % |
| KEEP | about 750 | about 168,000 | about 9 % |
| Not sorted (lock files, config, images) | rest | rest | rest |

In the Go agent alone: 2,533 files; 2,268 of them (about 610,000 of about 703,000 lines) are in
REMOVE groups. The name trace reached about 23,800 lines of non-test code from the box routes,
out of about 500,000 lines of non-test code: under 5 %.

The KEEP numbers are upper bounds. `mobile/src/lib/quic.ts` (13,286 lines),
`mobile/src/context/DeviceContext.tsx` (4,485), `web/lib/agent-client.ts` (10,370),
`desktop/agent/httpserver.go` (20,218) and `main.go` (13,090) are counted as kept because box
code imports them, but most of each file is old product.

## Things that cost money or carry risk while they stay

1. **A box still starts the whole old product inside its process.** `boxOnly` closes the HTTP
   routes and `serveOldTaskListener` closes the QUIC task listener, but `runServe` in
   `desktop/agent/main.go` has no box check around: the task manager, tmux manager, scheduler,
   chat bot, job queue, feedback and black-box managers, dev-server and browser managers, a
   download of a browser (`EnsureChromeInstalled`), the relay message bus, the LAN message bus on
   UDP, the hosted access channel over WebSocket, the MQTT transport, the LAN beacon, the relay
   manager with its health loop, the relay source worker and the feedback work worker. They run
   on the Pi, use memory, open outbound connections and listen on UDP for a product that no
   longer exists.
2. **The desktop app runs the full old agent on the user's PC.** `electron/src/agent-manager.js`
   starts `yaver serve` without `YAVER_BOX=1`. On that machine all of the old routes are served
   (about 880 `mux.Handle` lines), including the ones the box audit of 25.12 called out as
   needing no sign-in (`/dev/`, `/dev-web/`, bundle downloads).
3. **146 old public routes in `backend/convex/http.ts`** (of 260 paths). Largest families:
   `/billing` 21, `/admin` 18, `/devices` 15 (old ones), `/dogfood` 13, `/connections` 9,
   `/access-channel` 7, `/gateway` 7, `/machine` 7, `/mesh` 6, `/publish-jobs` 5, plus `/byo`,
   `/managed`, `/tasks`, `/whatsapp`, `/sdk`, `/relay`, `/crons/run`,
   `/webhooks/lemonsqueezy`. Among them:
   - `/webhooks/lemonsqueezy` and `/whatsapp/webhook`: called by outside services, no user.
   - `/billing/*/dev-activate`, `dev-adopt`, `dev-deprovision`: development shortcuts for paid
     plans.
   - `/auth/test/oauth-signin`: a test sign-in that creates a session without a provider. It
     answers 404 unless `TEST_MODE_ENABLED` is set on the deployment. Delete it rather than
     depend on a setting.
   - `/crons/run`: runs cloud lifecycle jobs (trial reaper, idle sweep, meter) when called with
     a shared secret. `crons.ts` itself schedules nothing; the comment says timers on an outside
     server call this route. Whether those timers still run was not checked.
   - `/billing/yaver-cloud/*`, `/byo/*`, `/machine/*`: create, start, stop and bill cloud
     servers. The provider files (`cloudProviders/hetzner.ts`, `aws.ts`, `azure.ts`, `gcp.ts`)
     read provider tokens from the deployment's settings. As long as the route and the token
     both exist, the backend can still rent servers.
4. **GitHub workflows that still fire.** The owner ruled out GitHub Actions, yet:
   - On a timer: one workflow every day at 04:00 UTC that logs in to a test server over SSH and
     builds a Hermes bundle of a third-party app; one local-model workflow every day at 04:00
     UTC; `tailscale-key-rotation.yml` every Monday; `rotate-money-token-reminder.yml` every
     month.
   - On every push that touches `desktop/agent/**`: `build-yaver-cloud-image.yml` and
     `build-yaver-sandbox-slim.yml` build and publish container images of the old agent;
     `autodev-smoke.yml`, `bento-e2e.yml`, `runner-integrations.yml`, `vibe-preview.yml`,
     `web-headless.yml`, `feedback-sdk-relay-smoke.yml` and two relay smoke workflows run too.
     Recent commits carry `[skip ci]`, which is the only thing holding them back.
   - On a tag: `cli/v*` publishes the npm package and the MCP registry entry; `relay/v*` builds
     and deploys the relay; `mobile/v*`, `web/v*`, `gui/v*`, `gui-store/v*`, `pi-image/v*` (the
     old Pi image) release the old product. `hardware-kvm/v*` is the only box one.
5. **Cloudflare Workers besides the website and the box gate:** `access-channel/` (a Worker
   with a durable object), `gateway/`, `download/` (serves Android files from a storage bucket).
   Whether they are deployed was not checked.
6. **Published packages that describe the old product:** npm `yaver-cli` (1.99.478),
   `yaver-feedback-react-native` (0.9.22), `yaver-feedback-web` (0.6.0), `yaver-sdk`,
   `yaver-errors`, `yaver-mobile-headless`, `yaver-web-headless`; pub.dev `yaver_feedback` and
   `yaver`; PyPI `yaver`; the Swift package; MCP registry entries (`server.json`,
   `smithery.yaml`, `glama.json`); the GitHub Action in `action.yml` ("Run AI coding agent
   tasks"). Whether each is really published was not checked.
7. **Files served by the website for the old product:** `web/public/install.sh`, `install.ps1`,
   `install`, `install-relay.sh`, `infra/cloudformation/*`, `infra/gcp/*` (templates that start
   cloud servers), `.mcp.json`, `.well-known/mcp*`, two demo videos (6 MB). Routes still live:
   `/dashboard` and its eleven sub-pages, `/admin/*`, `/docs/*` and `/manuals/*` (shown with an
   "earlier version" banner), `/api/mcp` (an MCP endpoint, 465 lines), `/api/mobile-config`,
   `/ssh`, `/render`, `/workspace`, `/shortcut`, `/sandbox-test`, `/badge`, `/licensing`. The
   blog, `/launch`, `/coding`, `/vibing`, `/studio`, `/spatial` are redirected to the front page
   in `next.config.ts`, but their code is still built into the Worker.
8. **Phone app permissions the box does not need** (`mobile/android/app/src/main/AndroidManifest.xml`):
   contacts read and write, calendar read and write, location, record audio, draw over other
   apps, change system settings, two foreground services (`SandboxService`,
   `RemotelessTaskService`). iOS background modes `fetch` and `audio`. Store reviewers read
   these. The box needs Bluetooth, camera (QR label), local network and notifications.
9. **Store texts:** `scripts/set-appstore-info.py` and `scripts/set-playstore-info.py` still
   hold "Run AI coding agents on your dev machine"; running either one overwrites the listing
   with old text. `electron/store/listing-en.txt` and
   `microsoft-store-certification-notes.md` describe a local coding agent.
10. **Private data in tracked files:** `desktop/app/package.json` and
    `desktop/installer/package.json` each carry a personal e-mail address in `author`;
    `web/wrangler.toml` carries the backend's address. Both go away with G4 or need a look.
11. **Committed build output and unrelated files:** `sdk/feedback/swift/.build/` (1,340 files,
    about 70 MB of compiler cache), `relay/relay` (13 MB binary),
    `desktop/agent/hostshare-terminal-smoke` (8 MB binary), `cli/yaver-cli-1.99.16.tgz`,
    `mobile/assets/models/ggml-whisper-tiny.bin` (32 MB speech model), three `hermesc` binaries
    under `desktop/agent/hermesc/` and two under `cli/hermesc/`, six voice recordings under
    `desktop/agent/voice-input/`, and `.codex-tmp/` (66 files, 13,140 lines of an unrelated game
    project).

## Detail per layer

### 1. Go agent (`desktop/agent`, one `package main`)

2,249 files at the top level (688,749 lines, 909 of the files are tests) and 284 files in
sub-packages. The right-hand column is what the name trace reached from the box routes; a low
number in a big group means "almost nothing here is needed".

| Group | Files | Lines | Reached by box | Verdict and why |
|---|---|---|---|---|
| A01 box, stick, picture | 38 | 12,198 | 6,769 | KEEP. The product. |
| A02 `main.go`, `httpserver.go` and their splits | 7 | 33,845 | 1,804 | KEEP FOR NOW. `main.go` has about 167 command names, of which the box uses `serve`, `auth`, `kvm`, `status`, `config`, `update`, `doctor`, `version`. `httpserver.go` registers 784 of the about 880 routes. Both shrink to a fraction once the groups below are gone. |
| A03 sign-in, pairing, identity, config | 70 | 17,781 | 3,008 | KEEP. Reached: `auth_recover.go`, `config.go`, `auth.go`, `auth_pair.go`, `ratelimit.go`, `hwid.go`, `auth_owner_claim.go`, `devicecode.go`, `auth_bootstrap.go`, `identity_proof.go`, `device_keys.go`. Not reached and worth a second look: `two_factor_cmd.go`, `accounts*.go`, `account_cmd.go` (account linking from the command line), `platform.go`. |
| A04 update, self-heal | 44 | 8,364 | 606 | KEEP FOR NOW. Reached: `binary_discovery.go`, `agent_version_source.go`, `update_http.go`, `agent_update_stream.go`, `agent_update_idle.go`. The rest (`uninstall_*`, `reboot_*`, `power_*`, `flags`, `setup_*`) was not reached. |
| A05 vault | 16 | 4,858 | 592 | KEEP FOR NOW. Only `vault.go` and `vault_rekey.go` were reached, through the token store. No box file calls the vault by name. If the box does not need a secret store, this is REMOVE. |
| A06a relay client, QUIC, tunnels, beacon | 71 | 11,341 | 481 | KEEP FOR NOW. `recovery_transport.go`, `broadcast.go`, `conn_status.go` reached. `relay_*` (26 files), `quic_*`, `expose_*`, `tunnel_*` are used by today's guest path and web path (see B1) and go when those switch to grants. `cf_autotunnel.go` is already off on a box. |
| A06b mesh, bus, SSH, Tailscale, egress, access channel, Wi-Fi tools | 102 | 25,877 | 437 | REMOVE. Reached lines are in `egress.go` and `tailscale*.go`, called from `/info`. Started on a box today (see risk 1). |
| A07 runners, tasks, tmux, terminal, autorun | 374 | 108,743 | 419 | REMOVE. Largest group. `runner_*` 83 files, `task_*` and `tasks*` 62, `autorun_*` 42, `code_*` 16, `tmux_*` 14, `agent_*` (questions, mesh, schedule) 28. The 419 reached lines are `ListTasks` in `/info` and a few helpers. |
| A08 dev server, hot reload, Hermes, native builds, cable push | 232 | 63,279 | 538 | REMOVE. `devserver_*` 51 files, `vibe*` 37, `mobile_*` 17, `native_*` 14, `build*` 20, `wire*` and `wireless*` 11, `hermes*` and `hbc_*` 13, `android_*`, `swift_*`, `expo_*`, `flutter_*`. Includes `dev_bundle_sig.go`, which already refuses on a box. |
| A09 remote runtime, streaming, remote desktop, screen log | 139 | 36,890 | 551 | REMOVE, with five files to keep first: `box_live.go` uses `remote_runtime_video_track.go`, `h264_extract.go`, `remote_runtime_dims.go`, `ghost_stream.go` and `remote_runtime_physical_kvm.go`. Move what the box needs into `box_*` files, then delete the group. |
| A10 old MCP tools and `ops` | 273 | 82,285 | 894 | REMOVE. `ops*.go` is 165 files and 46,375 lines; `mcp_*.go` 87 files and 30,192 lines with about 970 tool names. On a box the tool list and every call go to `box_mcp.go` (`getMCPToolsList`, `handleMCPToolCallWithAddr`). Keep the small protocol part of `handleMCP`, `mcp_instructions.go` and the owner check; `ops_physical_kvm.go` is the old way to the stick and is replaced by `box_mcp.go`. |
| A11 build, deploy, publish, store, CI, doctor | 196 | 52,566 | 1,472 | REMOVE. The reached lines (`doctor_build*.go`, `deploy_capabilities*.go`) come in through `yaver doctor` and capability reporting, not through a box route. Keep the box lines of `doctor` (`boxRemoteDoctor`). |
| A12 cloud machines, managed, billing, launch | 116 | 29,357 | 122 | REMOVE. Only `machine_wol.go` was reached (waking a PC over the network); decide whether the box uses it. `launch_aws.go`, `launch_azure.go`, `launch_gcp.go`, `hcloud_*`, `lemonsqueezy_*`, `stripe.go`, `gpu_*` can rent or bill. |
| A13 projects, git, workspace, templates, switch | 153 | 48,487 | 2,770 | REMOVE after untangling. The highest reach of the old groups: `discovery.go`, `template.go`, `projectstore*.go`, `workspace.go`, `classify.go` are pulled in by `config.go` and `/info`. Cut those calls first. |
| A14 phone mini backend, bundled services | 85 | 35,157 | 1,353 | REMOVE. `services.go` (872 reached lines) is most likely a name collision of the trace; check before trusting it. |
| A15 browser automation, QA, tests | 61 | 16,554 | 7 | REMOVE. |
| A16 feedback, black box, incidents, diagnostics | 101 | 25,340 | 1,215 | REMOVE, keeping `hardware_profile.go`, `diaglog.go`, `flightrecorder.go`, `reason_codes.go` if the box still writes its event log through them. |
| A17 voice, companion, TV, glass | 48 | 11,585 | 0 | REMOVE. Nothing reached. |
| A18 Apple TV, Android TV, IR, EV, home, gateway, sandbox | 90 | 21,685 | 366 | REMOVE. `gateway_*` 40 files. `process_*` and `wsl*` are in this group by name and are used by process handling; move them to A04 before deleting. |
| A19 non-Go files | 14 | 3,417 | 0 | REMOVE: six Dockerfiles for cloud, sandbox and trial images, two browser probes, `sdk-manifest.json`, `container_arch.md`, one 8 MB binary. `go.mod` and `go.sum` stay. |
| A20 not classified | 19 | 4,967 | 404 | DECIDE. `oauth_wizard.go`, `oauth_provider.go`, `oauth_mcp.go` (sign-in for an outside AI client that calls `/mcp`: needed if the owner's AI tool is to reach the box from far away), `infra_*`, `node_install.go`, `auto_public_ip.go`, `netcapture_http.go`. |
| A21 sub-packages | 284 | 48,463 | n/a | REMOVE. `testkit` 60 files, `mesh` 30, `arm` 30, `ghost` 24, `studio` 21, `robot` 21, `machine` 19, `netcapture` 18, `circuit` 17, `cmd` 8, `printer` 7, `cell` 7, `e2ee` 4, plus `appletv`, `androidtv`, `ir`, `ac` (Python bridges), `screenread`, `console_static`, `hermesc`, `voice-input`, `deploy`. No box file imports any of them. `ghost` is imported by `ghost_stream.go`, which `box_live.go` touches (see A09). `e2ee` and `screenread` are imported by no file at all. |

Why deleting is not free: it is one package, so a deleted file breaks the build wherever
`main.go`, `httpserver.go`, `NewHTTPServer` or the `HTTPServer` struct still names it. Each
group needs its route lines, its manager field and its start-up lines removed in the same
commit.

### 2. Relay (`relay/`)

83 files, 12,976 lines, one 13 MB binary, deployment files for a server, a TURN server and
watchdog timers. Verdict **REMOVE** (owner's decision of 25.12 and 26.12: boxes do not use it).

Before it can go, three callers must switch to the grant path:

- `mobile/src/lib/boxAccess.ts`: a guest's way to a shared box is "always through our relay"
  with a ticket.
- `web/components/box/boxWay.ts`: the web's way is the same-origin `/d/<id>` proxy
  (`web/app/d/[deviceId]/[[...path]]/route.ts`), then the relays with the account's relay
  password.
- `desktop/agent/box_guest.go` and `backend/convex/boxes.ts` (`newTicket`, `checkTicket`,
  `relayTicket`) with the tables `boxTickets` and the relay part of `boxUse`.

Goes with it: `scripts/*relay*` (20 files, 2,817 lines), seven relay workflows, the relay tables
and routes in the backend (`managedRelays`, `relayPoolHosts`, `provisionRelay.ts`,
`relayPool.ts`, `/relay/*`, `/settings/repair-relay`), `web/public/install-relay.sh`.
The hand-off of 26.12 says a relay still answers at its old address and the server that runs it
was not found; that is a cost to find and stop, outside this repository.

### 3. Backend (`backend/convex`)

168 files in the folder; 112 tables in `schema.ts`; 287 routes in `http.ts`. The production
database was emptied on 26.12, so empty tables can be dropped without moving data.

**Files**

- KEEP (41 files, 11,575 lines): `auth.ts`, `deviceCode.ts`, `devices.ts`, `boxes.ts`,
  `boxPolicy.ts`, `ownership.ts`, `passkeys.ts`, `passkeysDb.ts`, `totp.ts`, `email.ts`,
  `pendingDeviceClaims.ts`, `deviceIdentityMerge.ts`, `deviceRemoval.ts`,
  `deviceFootprintPurge.ts`, `devicePresence.ts`, `deviceLabels.ts`, `rateLimiter.ts`,
  `platformConfig.ts`, `downloads.ts`, `cleanup.ts`, `crons.ts`, `cronSecret.ts`,
  `authLogs.ts`, `authPasswordPolicy.ts`, `aliasShadowing.ts`, `ownerAllowlist.ts`,
  `settingsSecretPolicy.ts`, `validators.ts`, and their tests.
- KEEP FOR NOW (5 files, 17,598 lines): `http.ts` (11,247 lines; imports 41 old files),
  `schema.ts` (3,981), `userSettings.ts` (1,925; mostly runner, relay and cloud settings).
- Untangle inside the kept files: `auth.ts` writes dogfood, guest, host-share, team,
  subscription and infra-grant tables and imports `access.ts` and `dogfoodEnrollmentPolicy.ts`;
  `devices.ts` imports `cloudMachines.ts` and `edgePlacement.ts` and writes `publishJobs`,
  `agentRescueCommands`, `userProjects`, `userServices`, `userDeployments`, `meshNodes`,
  `sdkTokens`; `crons.ts` names `cloudLifecycle` and `trials` in comments only.
- REMOVE (123 files, 29,316 lines). Largest: `cloudMachines.ts` 3,534, `cloudLifecycle.ts`
  3,258, `taskPlacement.ts` 859, `provisionRelay.ts` 806, `packages.ts` 777,
  `feedbackWorkItems.ts` 685, `companyAIOptions.ts` 557, `mesh.ts` 519, `projectArtifacts.ts`
  510, `relayPool.ts` 452, `relaySourceIntents.ts` 429, `connections.ts` 392, `publishJobs.ts`
  378, `agentSync.ts` 352, `accessChannel.ts` 348, `wakeRuns.ts` 339, `userDomains.ts` 336,
  `providerCatalog.ts` 331, `subscriptions.ts` 307, `trials.ts` 306, `unitEconomics.ts` 304,
  `taskDispatchIntents.ts` 292, `tmuxSessions.ts` 288, the folder `cloudProviders/` (12 files),
  and about 60 smaller files.
- DECIDE (9 files, 2,694 lines): `admin.ts` (1,438; the `/admin` pages), `pushNotifications.ts`
  (does the box send a push when the PC goes down?), `credentialHandoffDevices.ts` and its
  policy (the "approve this device" screen is still allowed in the phone app),
  `provisioning.ts` (factory-made device identities; useful if boxes are sold with a QR label),
  `agentRescue.ts` (queue an update for an agent that cannot be reached; the phone's shared code
  still calls it), `survey.ts`, `seed.ts`.

**Tables** (112)

| | Tables |
|---|---|
| KEEP, read or written by the box product (20) | `users`, `authIdentities`, `oauthLinkIntents`, `accountMergeIntents`, `passwordResets`, `pendingAuth`, `passkeys`, `passkeyChallenges`, `emailVerifications`, `sessions`, `devices`, `deviceCodes`, `rateLimits`, `pendingDeviceClaims`, `boxShares`, `boxTickets`, `boxUse`, `boxPacks`, `platformConfig`, `securityEvents` |
| KEEP FOR NOW (6) | `userSettings` (most fields are old), `authLogs`, `downloads`, `pushTokens`, `deviceEvents`, `deviceMetrics` |
| DECIDE (11) | `teams`, `teamMembers`, `orgPolicy`, `oidcConfig`, `oidcAuthAttempts` (company sign-in and admin), `provisionedDevices`, `deviceProducts`, `credentialHandoffDevices`, `agentRescueCommands`, `developerSurveys`, `realDevices` |
| REMOVE (75) | Coding and tasks: `aiRunners`, `aiModels`, `runnerUsage`, `dailyTaskCounts`, `taskRuns`, `agentTaskSnapshots`, `taskPlacements`, `taskDispatchIntents`, `relaySourceIntents`, `wakeRuns`, `tmuxRunnerSessions`, `taskPackages`, `packageAllocations`, `packageRegistry`, `companyAIOptions`, `openrouterKeys`, `developerLogs`, `mobileStreamLogs`, `deviceFlightEvents`. Projects: `userProjects`, `projectProfiles`, `projectShares`, `projectMemberships`, `projectArtifacts`, `projectArtifactUploadIntents`, `publishJobs`, `userShortcuts`, `userServices`, `userDeployments`, `userActivity`, `companionProjects`, `gitConnections`. Cloud and billing: `cloudMachines`, `cloudAccess`, `cloudWorkspaces`, `workloadCredentials`, `byoMachines`, `gpuRentals`, `userDomains`, `subscriptions`, `prepaidCredits`, `creditUsage`, `creditTopups`, `includedAllowance`, `managedUsage`, `gatewayPolicy`, `gatewayTokens`. Relay, mesh, access: `managedRelays`, `relayPoolHosts`, `meshNodes`, `meshAcls`, `meshTags`, `accessBrokers`, `accessBrokerDevices`, `connections`. Old sharing: `guestInvitations`, `guestAccess`, `guestConversions`, `guestUsage`, `infraAccessGrants`, `infraAccessGrantDevices`, `infraAccessGrantMachines`, `supportInvites`, `hostShareInvites`, `hostShareSessions`. Feedback and dogfood: `feedbackWorkItems`, `sdkTokens`, `dogfoodApps`, `dogfoodAppTesters`, `dogfoodInstallations`, `dogfoodControlDevices`. WhatsApp: `whatsappInvites`, `whatsappContacts`, `whatsappCommandReceipts`. |

`guestConversions`, `supportInvites` and `projectMemberships` are named by no function file at
all. `boxTickets` and the relay half of `boxUse` go when the relay goes; the 10 GB rule in
`boxPolicy.ts` counts relay traffic today.

**Routes.** About 114 of the 260 paths are named somewhere in box-side code, but most of those
hits are inside the big shared client files, not the box screens. Routes the box screens need:
`/auth/*` (about 50), `/devices/list`, `/devices/heartbeat`, `/devices/register`,
`/devices/remove`, `/devices/alias`, `/devices/pending-claim`, `/devices/owner-by-hardware`,
`/devices/request-update`, `/box`, `/config`, `/settings` (read), `/downloads/list`,
`/push/register`. Everything else is in risk 3.

### 4. Website (`web/`)

579 files; 542 code files with 148,727 lines.

- KEEP (85 files, 24,384 lines): `app/page.tsx`, `app/pcs/*`, `app/api/box`, `app/auth/*`,
  `app/api/auth/*`, `app/add-device`, `app/pair`, `app/account/merge`, `app/delete-account`,
  `app/privacy`, `app/terms`, `app/about`, `app/faq`, `app/download/*`, `components/box/*`
  (7 files, 1,426 lines), `components/Header`, `Footer`, `Logo`, `BootDemo`, `ToneStage`,
  `ThemeProvider`, and 36 files of `lib/`.
- KEEP FOR NOW, inside that: `lib/agent-client.ts` (10,370 lines; the box pages need a handful
  of its calls), `lib/use-devices.ts` (962), `lib/task-placement.ts` (884),
  `lib/runnerModelCompat.ts` (417), `lib/runnerFailure.ts` (334),
  `lib/runtimeProjectSettings.ts` (327), `lib/relayDeny.ts`, `lib/parkedTurn.ts`,
  `lib/cloud-workspace-required.ts`: old-product files that the kept ones import.
- REMOVE (355 files, 114,372 lines):

  | Part | Files | Lines |
  |---|---|---|
  | `components/dashboard/` (old dashboard views) | 112 | 61,879 |
  | `lib/` not reached (incl. `lib/sandbox`, `lib/silentInput`, most of `lib/_core`) | 111 | 14,796 |
  | `app/docs/` (developer, feedback SDK, MCP guides) | 10 | 7,245 |
  | `app/manuals/` | 14 | 7,011 |
  | `app/dashboard/` (`page.tsx` is 6,571 lines; apple-tv, arm, ci, circuit, collection, home, packages, printer, robot, screw-cell) | 12 | 6,776 |
  | `app/blog/` | 17 | 4,091 |
  | `app/spatial/` (headset workspace) | 14 | 3,892 |
  | `components/workspace`, `components/ui`, `SearchBar`, `OwnerGate`, `OldGuide` | 11 | 1,213 |
  | Single old pages: `integrations`, `survey`, `vibing`, `launch`, `coding`, `pricing`, `remote-ai-coding-agent`, `games`, `apps`, `licensing`, `shortcut`, `ssh`, `render`, `workspace`, `sandbox-test`, `studio`, `badge`, `d/[deviceId]` | 20 | about 2,900 |
  | `app/api/mcp`, `app/api/mobile-config`, `app/api/devices/request-update` | 3 | 556 |

- DECIDE: `app/admin/*` and `components/admin/*` (20 files, 3,413 lines: users, sessions,
  devices, company sign-in). Keep only if the owner wants an admin page for box accounts.
  `app/d/[deviceId]` is the web's way to a box today; it goes with the relay.
- Tests: 107 files, 10,505 lines; not split by what they test.
- `web/public`: see risk 7. `vercel.json` at the root is for a host that is no longer used.

### 5. Phone app (`mobile/`)

1,085 files; 757 code files with 205,113 lines.

- KEEP (171 files, 47,357 lines): the screens in `appRoutes.ts` (`pcs`, `add-box`, `me`,
  `pc-rescue`, `pc-running`, `pc-keep`, `box`, `login`, `two-factor-*`, `approve-device`,
  `oauth-callback`, `legal/*`, `auth/device`), `_layout.tsx`, the five contexts, and 125 files
  of `src/lib` (box files: `boxAccess`, `boxDirect`, `boxDirectPhone`, `boxSetup`, `boxRecipes`,
  `boxInit`, `pcRescue`, `pcKeys`, `pcRunning`, `localBox`).
- KEEP FOR NOW, inside that: `src/lib/quic.ts` (13,286 lines; every PC screen imports it),
  `src/context/DeviceContext.tsx` (4,485), `src/lib/phoneProjects.ts` (1,927),
  `src/context/DogfoodOverlayContext.tsx`, `src/context/CloudStudioContext.tsx`,
  `components/studio/StudioChatPane.tsx` (826), `attachClient.ts`, `vibePreview.ts`,
  `feedbackTrigger.ts`, `runnerTranscript.ts`, `taskHumanSummary.ts`, `phoneSandboxLocal.ts`,
  `llmClient.ts`, `llmRemote.ts`, `yaverMesh.ts`, `plainSSH.ts`, `previewReload.ts`,
  `sandboxControl.ts`, `dogfoodRenderBridge.ts`, `beacon.ts`, `relayAuth.ts`. They are reached
  only because `_layout.tsx`, `DeviceContext` and `quic.ts` import them. A box-only device
  context and a small box client would cut all of them loose.
- REMOVE, screens and libs (505 files, 151,644 lines): all 42 screens under `app/(tabs)/`
  (46,439 lines; `tasks.tsx` alone is 10,767, `settings.tsx` 6,098, `apps.tsx` 4,161), 71 other
  old screens (`phone-projects`, `glass-*`, `car-voice-coding`, `remote-runtime`, `tv-*`,
  `vibe*`, `studio*`, `circuit`, `arm`, `ev-*`, `appletv-remote`, `store-testers`, `vault`,
  `shell`, `exec`, `survey`, and so on), 107 components (`DeviceDetailsModal`, `DevPreview`,
  `RemoteBoxPickerModal`, `TaskTargetWizard`, `FeedbackOverlay`, …) and 327 files of `src/lib`
  (`voice/`, `codingAgent/`, `localAgent/`, `speech`, `taskPlacement`, `wakeMachine*`,
  `designMode`, `carSurfaceIntent`, …).
- REMOVE, native side (97 files, 17,116 lines, by name):
  - Hermes: `ios/Yaver/YaverBundleLoader.swift` and `.m`, `YaverBundleValidator.swift`,
    `YaverHTTPServer.swift`, `YaverInfo.*`, `YaverGuestCrashReporter.swift`; Android
    `YaverBundleLoaderModule.kt`, `YaverBundleValidator.kt`, `YaverInfoModule.kt`,
    `YaverSDKManifest.kt`, `YaverAppInventoryModule.kt`.
  - `sdk-manifest.json` in five copies (`mobile/`, `mobile/ios/`, `mobile/ios/Yaver/`,
    Android assets, `runtime-families/family-a`) plus `cli/` and `desktop/agent/`.
  - Feedback and dogfood: `YaverFeedbackPane.swift` (1,678), `YaverFeedbackTranscript.swift`,
    `YaverAgentsPane.swift` (1,185), `YaverDeployPane.swift`, `YaverSettingsPane.swift`,
    `YaverFloatingTrigger.swift`, `YaverDogfood.*`, `YaverScreenRecorder.*`,
    `YaverShakeDetectorModule.kt`, `YaverDogfoodModule.kt`.
  - On-phone Linux sandbox: `android/.../sandbox/*` (four files and two services).
  - Mesh tunnel: `ios/YaverMeshTunnel`, `native-mesh`, `targets/yaver-mesh`,
    `plugins/withMeshTunnel.js`.
  - `native/plain-ssh` (a Go SSH client), `local-pods/YaverSpeech`, `YaverMouthCropper.*`,
    `native-liveactivity`, `maestro/` (four test flows of old screens), the 32 MB speech model.
  - Large parts of `ios/Yaver/AppDelegate.swift` (1,372 lines: shake window, bundle server,
    bridge reload) belong to the Hermes host; the file itself stays.
- DECIDE: car (`native-carplay`, `native-androidauto`, `YaverCarPlaySceneDelegate.swift`: voice
  coding today; `docs/CAR_BOX_PLAN.md` plans a state-only car screen), watch bridges
  (`native-watch`, `native-wear`: the watch report says passing the box through the phone still
  needs a change here), `YaverKeyboardRouter.*`.
- `package.json`: 118 dependencies; only 34 are imported by name from the kept files. Clear
  leftovers: `whisper.rn`, `isomorphic-git`, `react-native-maps`, `expo-contacts`,
  `expo-calendar`, `expo-location`, `expo-mail-composer`, `react-native-pdf`,
  `react-native-vision-camera`, `@react-native-ml-kit/text-recognition`, `victory-native`,
  `@shopify/react-native-skia`, `react-native-audio-api`, `expo-updates`, `expo-share-intent`,
  `yaver-plain-ssh`, an in-app chat package and an analytics package. Each removed one makes the
  app smaller and drops a permission text.
- `app.json`: plugins `withRemotelessTasks`, `withPlainSSH`, `withAndroidAutoMessaging`,
  `expo-location`, `expo-mail-composer`, `expo-share-intent`, `expo-updates`, `expo-video`,
  `expo-sqlite`, `react-native-vision-camera` are old; the 25.12 audit also lists old shortcut
  entries and permission texts in this file.

### 6. Box service, gate and hardware

KEEP: `signin/` (18 files, 4,271 lines), `cloudflare/box-gate/` (5 files, 582),
`hardware/yaver-box` and `hardware/yaver-physical-kvm` (22 files, about 3,300).

DECIDE: the other folders under `hardware/` (33 files: `yaver-connector-box`, `yaver-edge-pi`,
`yaver-harness-jig`, `yaver-kits`, `yaver-box-lite-v0`) are earlier hardware ideas; the call is
whether any is a future box add-on. `firmware/` (7 files: a screw cell and a companion device)
and `pi-image/` (10 files; used only by the old `scripts/build-pi-image.sh`, replaced by
`scripts/build-box-image.sh`) are REMOVE.

### 7. SDKs, command line, desktop

- `sdk/` REMOVE (1,646 files, 89,467 lines): `feedback/react-native` 108 files and 41,055 lines,
  `feedback/web` 15,057, `feedback/test-app` 6,744, `feedback/flutter` 6,564,
  `feedback/swift` (11 source files and 1,340 files of committed build cache),
  `feedback/kotlin`, `feedback/browser-extension`, and the client SDKs `js`, `flutter`, `go`,
  `python`, `errors-js`, `examples`. Nothing in the box product imports any of it. The owner's
  call is only about the published copies: mark them as no longer maintained, or leave them.
- `cli/` DECIDE (42 files, 7,842 lines). It is the npm package: it downloads the agent for a
  PC and holds `yaver push` (Hermes bundles: `analyzer.js`, `bundler.js`, `transport.js`,
  `hermesc/`). The box image builds its agent from source and does not use npm. The call: is a
  PC agent still installed through npm (the desktop app fetches it in
  `electron/scripts/fetch-agent-binary.mjs`)? If yes, keep the downloader and delete the push
  half. If no, remove the folder and retire the package.
- `electron/` KEEP (65 files, 10,683 lines): opens `/pcs`. Inside it, DECIDE on
  `src/agent-manager.js` (starts the old agent on the PC, see risk 2),
  `src/plain-ssh.js`, `desktop-connectivity-doctor.js`, the "SSH" tray entry and the
  `?tab=` dashboard links in `main.js`.
- `desktop/app`, `desktop/installer`, `desktop/vsr-runtime` REMOVE (23 files, 17,303 lines):
  two earlier desktop apps ("vibe coding", "agent control panel") and a lip-reading stub. Only
  `release-installer.yml` and the `installer` line in `versions.json` name them.

### 8. TV, watch, headset, Xbox

The report of 25.12 added box screens and took the old ones out of navigation without deleting
them. By file name:

| Surface | All files / lines | Old screens still in the folder | Box screens |
|---|---|---|---|
| `tvos/` | 91 / 24,923 | 44 / 13,303: `RemoteRuntimeWebRTCView`, `VibeTurnPanel`, `TaskDetailView`, `WebPreviewStreamView`, `RuntimeDashboardView`, `SessionView`, `TVSSHView`, `VibingView`, `TasksView`, `ProjectsView`, `TVStudioView`, `AppleTVRemoteView`, `SharedStorageView`, `FeedbackView`, `DroidStreamView`, `Boxless*`, dictation and speech | `PCLiveView`, `BoxLiveClient`, `MachinePickerView`, `AddBoxView` |
| `androidtv/` | 56 / 8,342 | 15 / 2,816: `OpsClient`, `PlaceholderScreens`, `SshScreen`, `VibingScreen`, `StudioScreen`, `UpdateAgentScreen`, `TvTerminalBuffer`, `Speech`, `WakeProgress` | `PcScreen`, `AddBoxScreen`, `MachinePickerScreen` |
| `watch/` | 27 / 3,939 | 8 / 1,204: `BoxLifecycle` (cloud wake), `DesktopVoiceClient`, `WatchProtocol`, `PhoneSession`, `Speech`, `Dictation`, `WakeProgressView` | `PcPower` |
| `wear/` | 34 / 4,208 | 9 / 1,257: the same set in Kotlin, plus `ReplyListenerService` | `PcPowerScreen` |
| `visionos/` | 27 / 3,495 | 6 / 2,118: `VisionDashboardView` ("Hot Reload", "Hermes Push"), `VisionSessionView`, `VisionCodingPreferencesView`, `Dictation`, `Speech` | `VisionPCView` |
| `xbox/` | 11 / 1,034 | none by name | `MainPage` (never compiled) |

Verdict: old screens REMOVE (82 files, 20,698 lines); the rest KEEP. `AgentClient`,
`SessionClient`, `Backend`, `Models` and `FailureSignals` in each app are shared with the old
screens and will shrink. `BoxLifecycle` in every app is the old cloud-machine wake, not the
Yaver Box.

### 9. Demos, tests, scripts, small folders

- `demo/` REMOVE (345 files, 48,088 lines): a demo phone app (233 files), a serverless to-do
  demo (97), a web demo, a Swift demo.
- `e2e/` REMOVE (166 files, 25,215 lines): browser tests of the old dashboard and the old app
  in a browser. No file tests `/pcs` or a box route.
- `ci/` REMOVE (30 files, 2,832 lines): scripts for the remote test server, cloud snapshots, a
  mock sign-in provider, mesh and relay checks.
- `scripts/` 263 files, 38,066 lines.
  - KEEP (71 files, 10,536 lines): `build-box-image.sh`, `build-physical-kvm-release.sh`,
    `build-cli-native.sh`, `deploy-testflight.sh`, `deploy-playstore.sh`, `deploy-tvos.sh`,
    `deploy-android-tv.sh`, `deploy-watchos.sh`, `deploy-wear-os.sh`, `deploy-visionos.sh`,
    `deploy-web.sh`, `deploy-convex.sh`, `deploy-macos-testflight.sh`, the Apple signing and
    build-number helpers, the store upload scripts, `sync-versions.sh`,
    `check-no-infra-addresses.sh`, the Microsoft Store scripts.
  - REMOVE (192 files, 27,530 lines): 20 relay scripts; `test-suite.sh` (3,471 lines);
    `qemu-*` (6); `remote-*` (6); `build-android-proot-*`, `build-android-rootfs-*`,
    `build-android-sandbox.sh`, `build-hermesc-alpine-arm64.sh`; `build-cloud-image.sh`;
    `build-pi-image.sh` and `release-pi-image.sh` (the old Pi image);
    `hetzner-deploy.sh`, `deploy-yaver-agent-hetzner.sh`, `provision-machine.sh`,
    `machine-volume-migrate.sh`; `publish-feedback-rn.sh`, `publish-mcp-registries.sh`,
    `publish-models.sh`, `publish-android-rootfs.sh`; `deploy-vercel.sh`, `deploy-carplay.sh`,
    `deploy-android-auto.sh`, `deploy-android-xr.sh`, `deploy-access-channel.sh`;
    `generate-sdk-manifest.mjs`; `screenshots/` (49 files of old store pictures),
    `generate-demo-videos/`, `hero-demo/`; `install.sh`, `install-relay.sh`.
  - `deploy/deploy.sh` (KEEP) still offers the targets `npm`, `feedback-sdk` and `mcp`.
- Small top-level folders, REMOVE (413 files, 66,179 lines): `embedded/` (an agent in C, 67
  files, 13,372 lines), `testing/` (26; 13,364), `.codex-tmp/` (66; 13,140; an unrelated
  project), `mobile-headless/` (51; 7,377), `tasks/` (19; 4,088), `web-headless/` (10; 2,355),
  `mcp/` (15; 2,375; a separate MCP server in Go), `access-channel/` (9; 1,944), `gateway/`
  (7; 1,759), `firmware/`, `yaver-tests/` (46), `mentra-miniapp/`, `apple/` (an SSH package),
  `cloud/`, `infra/`, `pi-image/`, `cloud-image/`, `plugins/`, `tests/`, `demo-videos/`
  (19 MB), `opencode-plugins`, `android-shared`, `examples`, `.agents`, `.autorun`, `.opencode`,
  `.yaver`.
- `shared/` KEEP FOR NOW (28 files, 2,657 lines): `client-core` is the source that
  `scripts/sync-client-core.sh` copies into `web/lib/_core` and `mobile/src/_core`; the kept
  pages import four of those copies (`endpoints`, `urlHost`, `taskPresentation`, `ansi`).
  `shared/coding-core` and `shared/zero-knowledge` are old.
- `download/` (4 files): a Worker that serves Android install files. DECIDE: keep if the phone
  app is still offered outside the store.

### 10. GitHub workflows (`.github/workflows`, 93 files, 13,396 lines)

Verdict DECIDE. The call: the owner ruled out GitHub Actions for builds and deploys; either
delete all workflows, or keep a small set as a safety net.

- Box or still true: `release-physical-kvm.yml` (stick firmware), `ci.yml` (pull requests only),
  `zero-knowledge-boundary.yml`, `microsoft-store-*.yml`, `xbox-*.yml`,
  `release-apple-surfaces.yml`, `release-android-*.yml`, `release-mobile.yml`,
  `release-web.yml`, `release-backend.yml`, `release-gui.yml`, `verify-android-keystore.yml`.
  Note that Android's upload key exists only in GitHub's secrets (hand-off of 26.12), so the
  Android release workflow may be the one lane worth keeping until that key is recovered.
- Old product, about 75 workflows: seven `relay-*`; about 20 that repair, refresh or probe the
  remote test server; `remote-*` (6); `sse-*` (4); the Hermes, headless, vibe, web-reload and
  feedback smoke tests; `build-yaver-cloud-image`, `build-yaver-sandbox-slim`,
  `release-cloud-image`, `release-pi-image`, `release-relay`, `release-sdk`,
  `release-feedback-sdk`, `release-installer`, `publish-mcp-registry`, `release-cli`;
  `hybrid-local`, `autodev-smoke`, `bento-e2e`, `runner-integrations`, `test-suite`,
  `tailscale-key-rotation`, `rotate-money-token-reminder`, `yaver-publish`,
  `yaver-trigger-example`.
- The ones in risk 4 (timers, push to `main`, tags) should go first.

### 11. Documents that describe the wrong product

- `CLAUDE.md` (root). Almost every section is the old product: "Three-part architecture",
  "Agent and desktop distribution", "Feedback SDK Dogfood surfaces", "Connection strategy",
  "Networking" (relay, QUIC, beacon), "Mobile app" (task detail, Hermes push,
  `sdk-manifest.json` contract, force-tracked iOS overlay files), "Mobile dev-server proxy /
  Hermes flow", "Hetzner test box rules", "Validation apps", "Feature pointers" (all 30 rows),
  "Daily commands", and the hard rules about runners, vibing, auto-render, missing toolchains,
  the browser transport contract and the relay being multi-tenant. Still true and worth
  keeping: the Snowball principle, less is more, no secrets or addresses in the repository,
  destructive paths, deploys cost money, the 10 GiB disk check, the Hetzner rule with its one
  exception, the Convex privacy contract, local deploy first, cross-surface parity, version
  bumping, the iOS and Android signing notes. It also says "work on a branch, then merge" and
  "CI second", while the owner's rule of 25.12 is no branches and no GitHub Actions.
- `AGENTS.md` (root), `SETUP.md`, `DOWNLOADS.md`, `TODO.md`, `NEXT_DEV_TASKS.md`,
  `monetization.md`, `pricing-metered-model.md`, `remained.md`, `REMAINED-TASKS.md`,
  `REMAINED_TASKS_HANDOFF*.md`, `SESSION_HANDOFF_2026-08-12.md`, `AUTORUN-*.md`,
  `AUTORUN_TASK.md`, `VIBING_STATUS.md`, `CLOUD_STUDIO_ARCHITECTURE.md`,
  `DOM_MODE_HANDOFF.md`, `GOAL_MODE_HANDOFF_2026-08-09.md`, `TABLET_VIBE_STUDIO_PLAN.md`,
  `TMUX_TASKS_ALL_SURFACES_AUDIT_PLAN.md`, `TVOS_*.md`, `WEBUI_LESS_IS_MORE_AUDIT.md`,
  `MOBILE_UI_LESS_IS_MORE_AUDIT.md`, `NATIVE_WEBRTC_RUNTIME_DEEP_AUDIT.md`,
  `BROWSER_REMOTE_BOX_RUNNER_ANALYSIS.md`, `REMOTE_FLUTTER_WEB_PREVIEW_2026_07_25.md`, one
  text file about roaming with QUIC and relays: all old. `yaver.workspace.yaml`,
  `cloud-images.json`, `flake.nix`, `setup_macos_hotspot.sh`, `test-meeting-fabric.sh`,
  `glama.json`, `smithery.yaml`, `server.json`, `action.yml`, `vercel.json`: old.
- `README.md` is already about the box. The six box files at the root (`PLAN_…`, `AUDIT_…`,
  `HANDOFF_BOX_…` twice, `REPORT_BOX_…` twice) are current.
- `docs/` has 558 files and about 175,600 lines. Current: `BOX_REMOTE_PATH.md`,
  `BOX_FIRST_TEST.md`, `CAR_BOX_PLAN.md` (and this file). Everything else is the old product:
  `docs/architecture/` (83 files, 31,456 lines; every file, including `AI_ARCH.md`,
  `REMOTE_WORKER.md`, `ROBUST_TRANSPORT_SSH_QUIC.md`, `FAILURE_PLUMBING_ARCHITECTURE.md`,
  `VOICE_CONVERSATION.md`, `DESKTOP_RUNNER_STREAMING.md`, the cloud and four-tier plans; only
  `HARDWARE_KVM_REMOTE_PC_TODO.md` is about the stick), `docs/audits/` (70 files),
  `docs/planning/` (25), `docs/archive/` (27), `docs/handoff/` and `docs/handoffs/` (58),
  `docs/mobile/` (13), `docs/guides/`, `docs/yaver-anywhere/`, `docs/security/`,
  `docs/incidents/`, and 210 single files at the top of `docs/`. Five files from June named
  `yaver-box-*` describe an earlier, different "Yaver Box" idea (a coding machine) and will
  mislead a reader.
- Verdict for docs: DECIDE. The call is delete, or keep the history in git only. Deleting loses
  nothing: git keeps every version.
- In code: `desktop/agent/main.go` help text ("your AI coding agent, on your phone"),
  `capture.go` advice that names the Apple TV command, phone and web Terms and Privacy pages
  (listed in the audit of 25.12).

## Suggested removal order

Each step is one or a few commits. Steps 1 to 3 touch nothing that is compiled into a box, a
phone app or the website.

**Step 1. No risk: nothing compiles against these.**

1. Committed build output and strays: `sdk/feedback/swift/.build/`, `relay/relay`,
   `desktop/agent/hostshare-terminal-smoke`, `cli/yaver-cli-1.99.16.tgz`,
   `desktop/agent/voice-input/`, `.codex-tmp/`, `demo-videos/`, `scripts/screenshots/output*`.
2. Whole folders: `demo/`, `embedded/`, `testing/`, `tasks/`, `mobile-headless/`,
   `web-headless/`, `mcp/`, `access-channel/`, `gateway/`, `mentra-miniapp/`, `yaver-tests/`,
   `apple/`, `cloud/`, `infra/`, `cloud-image/`, `pi-image/`, `firmware/`, `plugins/`,
   `tests/`, `examples/`, `ci/`, `e2e/`, `desktop/app`, `desktop/installer`,
   `desktop/vsr-runtime`.
3. Old root notes and old `docs/` (after the owner's yes on J2).
4. `sdk/` (after the owner's call on the published copies).

**Step 2. Stop what fires by itself.**

1. Delete the workflows with timers, then those on push to `main`, then the tag releases of the
   old product (risk 4).
2. In the backend settings (not in the repository): remove cloud provider tokens, the payment
   webhook secret and `TEST_MODE_ENABLED`; find and stop the timers that call `/crons/run`;
   find and stop the old relay server.
3. Rewrite or delete `scripts/set-appstore-info.py` and `set-playstore-info.py` before anyone
   runs them.

**Step 3. Website.** Delete the REMOVE rows of section 4, then the redirects in
`next.config.ts` that pointed at them, then the old files in `web/public`. The kept pages import
none of it, so the build stays green. Last, cut `lib/agent-client.ts` down to the calls the box
pages use.

**Step 4. Phone app.** Two commits, as the plan of 25.12 says.

1. Delete `app/(tabs)/` and the 71 other old screens, then the components and libs nobody
   imports any more.
2. Write a box-only device context and box client so `_layout.tsx` and the PC screens stop
   importing `DeviceContext`, `quic.ts`, the dogfood and studio contexts. Then delete those and
   what only they imported. Then the native modules, the five manifest copies, the speech model,
   the unused packages, plugins and permissions. This step changes the native build: do it on
   the build machine and check a real archive.

**Step 5. Backend.** In one deploy (needs the owner's yes):

1. Delete the 146 old routes from `http.ts` and the 123 old function files.
2. Remove the old tables from `schema.ts` (all empty since 26.12). Cut the old writes out of
   `auth.ts`, `devices.ts` and `userSettings.ts` first, or the deploy fails on missing tables.
3. Run `backend/scripts/check-convex-public-auth.mjs` and the ownership tests afterwards.

**Step 6. Agent: stop starting the old product on a box.** Before deleting anything, put the
old start-up lines in `runServe` behind `!isYaverBox()` (risk 1) and add a test that a box
starts none of them. This is small and removes the largest risk at once.

**Step 7. Agent: delete, group by group, building after each.** Order from least to most
tangled, using the "reached" column of section 1:

1. A17, A15, A21 sub-packages (no reach), A19.
2. A12, A18, A07, A08, A06b, A14.
3. A10: delete `ops*.go` and the old `mcp_*` tool files; keep the protocol part of `handleMCP`.
4. A09: move the five files the picture needs next to `box_live.go`, then delete the rest.
5. A16, A11, A13: cut the calls from `/info`, `config.go` and `yaver doctor` first.
6. Shrink `main.go` to the box commands and `httpserver.go` to the box routes. When that is
   done, `boxOnly` and `serveOldTaskListener` have nothing left to guard and can be removed.

**Step 8. Relay.** Switch `boxAccess.ts`, `boxWay.ts` and `box_guest.go` to grants; then delete
`relay/`, A06a's relay files, the relay scripts, `boxTickets`, `/d/[deviceId]`, and move the
10 GB count to the tunnel.

**Step 9. Rewrite `CLAUDE.md`** to the box product, keeping the rules listed in section 11.

## I could not verify

- **The Go trace is by name, not by the compiler.** It can report a file as reached because two
  functions share a name (`services.go`, `template.go` and `project_wizard.go` look like that),
  and it can miss a call made through an interface. Group sizes are exact; "reached" numbers
  are a guide. `go build` was not run (disk and memory on this machine).
- **Grouping by file-name prefix.** A file whose first word is misleading sits in the wrong
  group (`process_*`, `wsl*`, `helper_*` are in A18; `power_*`, `setup_*`, `flags*` in A04;
  `machine_wol.go` in A12). The split of `agent_*` files between A04 and A07 is by name.
- **Whether `vault`, `diaglog`, `flightrecorder`, `hardware_profile` and `machine_wol` are
  wanted by the box.** They are reached; nobody stated the box needs them.
- **Native apps** (TV, watch, headset, Xbox): old and box files were told apart by file name and
  by the report of 25.12, not by following references. Kotlin sources are not on this disk
  (sparse checkout) and were counted from `git` only.
- **Phone packages.** "34 of 118 imported" counts direct imports from the kept files. Packages
  loaded by the framework itself (navigation, gestures, animation) are not seen that way.
- **Web and phone tests** (173 files) were not split into "tests a kept file" and "tests a
  removed file".
- **What is deployed or published.** Not checked: whether the Workers in `access-channel/`,
  `gateway/` and `download/` are live; whether each npm, pub.dev, PyPI and registry entry
  exists; what the store listings say today; which settings (tokens, test mode) the production
  backend holds; whether the outside timers for `/crons/run` and the old relay server still
  run. All of these need a look at the accounts, not at the repository.
- **`signin/` versus the backend.** `signin/` asks the backend who a session belongs to
  (`GET /auth/validate`); sign-in has not moved. Which backend tables stay in the end depends
  on that move (section 5.6 of `docs/BOX_REMOTE_PATH.md`).
- **Line counts** are lines of text files at `19cdd623`. Lock files, generated files and JSON
  manifests are included; binary files are not. Totals in the summary are rounded and the
  REMOVE, DECIDE and KEEP rows do not add up to the whole repository, because config, lock files
  and images were not sorted.
- **Folders under `hardware/` other than the box and the stick** were counted, not read.
