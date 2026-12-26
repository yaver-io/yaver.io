# Yaver Box: where things stand and what is left (26.12.2026)

Written at the end of a long session so the next one can pick up without the
transcript. Code is the source of truth; check a claim here against the code
before acting on it.

## The product now

Yaver is the box and nothing else: a Raspberry Pi, a USB stick that acts as
keyboard and mouse, and an HDMI capture card next to a PC. It keeps the PC on,
starts the owner's AI tools again, and shows and controls the PC's real screen
from the phone, the web, a TV or a watch, including in the BIOS and boot menu.

Yaver has no AI of its own. The owner already uses AI tools on the PC (console
or desktop apps); Yaver only keeps that PC alive and reachable.

Everything from the old "code from your phone" product is to be deleted, code
and database tables (owner, 26.12). See "Delete the old product" below.

## Owner decisions taken in this session

- All six sign-in providers stay: Apple, Google, e-mail and password, GitHub,
  Microsoft, GitLab.
- Free data: 10 GB a month for 10 years, tied to the hardware; the 10-year cost
  goes into the hardware price. Over the limit, the buyer pays for a pack.
- The buyer never sees Cloudflare, creates no account there and types no
  address. Yaver's own Cloudflare account holds one tunnel per box.
- App icon: the site's rust (#B8431A) and cream (#F6F2EA) on every app.
- The whole Apple stack is released from the Mac mini. Android is with the
  owner.
- The production database was emptied of all user data, the owner's own
  account included.
- Delete the old product rather than move it to an "obsolete" folder.

## Done and live

| Piece | State |
|---|---|
| Backend (Convex, production) | Deployed 26.12 at `37b3bca7`: one user cannot reach another's rows, sign-in code guesses limited, relay routes need proof |
| Production database | 104 user-data tables emptied and verified zero. Kept: `platformConfig`, `packageRegistry`, `aiModels`, `aiRunners`, `relayPoolHosts`, `downloads` (no user data) |
| Website | Deployed 26.12 from `37b3bca7`; the live title reads "Yaver — Your PC stays up" |

Checked before the database was emptied: every subscription row was expired or
cancelled, and Yaver's Hetzner project had no servers, volumes or snapshots, so
nothing was left running or billed.

## Done, pushed, not live

- Box side of the remote path (`7a0b2602`): `desktop/agent/box_grant.go`,
  `box_tunnel.go`. The box checks every grant itself, runs its own named
  tunnel, and no longer trusts a local caller in box mode. Tests pass on the
  Mac mini. **Not yet seen failing with the guards broken**: that run was
  queued behind the iPhone build when the session ended. Do it: break the
  signature check (`ed25519.Verify` in `box_grant.go`) and the two
  `isYaverBox()` local-caller rules in `httpserver.go`, run
  `go test -run 'TestBox|TestOpenBoxSealed' .`, expect failures, restore.
- Coordination service (`signin/`) and tunnel gate (`cloudflare/box-gate/`):
  tests pass; not deployed.
- New icons on every app (`19cdd623`).
- Native box screens for Apple TV, Android TV, Apple Watch, Wear OS, visionOS;
  Xbox written but never compiled (needs Windows). Compiled only; nothing has
  run on a device. See `REPORT_BOX_NATIVE_2026-12-25.md`.
- Stick firmware 0.1.3 reports the PC's Caps Lock light. Never flashed.
- `scripts/build-box-image.sh` makes a ready Pi 4 image (about 1 h 20 min).

## In progress on the Mac mini when the session ended

Session `yaver-box-release-1225`. It writes to
`REPORT_BOX_RELEASE_2026-12-25.md`.

1. Signing proof: a real iPhone archive and export with Yaver's own signing
   set-up, no upload.
2. Then TestFlight uploads, one at a time through the mini's build queue:
   iPhone, Apple TV, Apple Watch, visionOS, and the macOS desktop app only if
   it can be built without GitHub Actions.
3. Rules it was given: TestFlight only, no review submission, only
   `io.yaver.*` records, build number read from App Store Connect, one upload
   per app, the new icon checked inside the built app, nothing of Talos
   touched.

What the audit of the two Macs found:

- Apple: Yaver and Talos share one Apple team and one App Store Connect key;
  the key is on both Macs. The old distribution certificates on the mini show
  as revoked; the TestFlight script signs through the key, so that should not
  block. The mini keeps an archive of Yaver's old release set-up in
  `~/yaver-removed-20261104/`.
- Android: Yaver's upload keystore and Play service-account file are on
  neither Mac. Talos's keystore is a different key, and Talos's Play service
  account is refused for Yaver's app. The only known copy of Yaver's keystore
  is in GitHub's secrets, which cannot be read back.

## Not deployed, and why

- **Relay.** A relay still answers at its old address; which server runs it
  was not found. The new backend refuses it because it cannot prove itself.
  Boxes do not use the relay. Delete it with the old product.
- **CLI on npm, desktop app.** Their release lanes run in GitHub Actions, which
  the owner ruled out, and the mini has no Developer ID certificate.
- **Known mismatch.** The website signs a desktop `yaver auth` in a new way
  (POST to the local listener with a one-time code). The published CLI does
  not understand it, so desktop sign-in from the old CLI fails until the agent
  half is written (`desktop/agent/main.go`, the `yaver auth` listener) and a
  CLI is released.

## Clean-up in progress on the Mac mini

Session `yaver-cleanup-1226`, started 26.12 after the owner's yes to deleting
the old product. It works in its own checkout, follows the removal order in
`docs/BOX_UNUSED_STACK_AUDIT.md`, builds and tests the box after each step,
and writes `REPORT_BOX_CLEANUP_2026-12-26.md` as it goes.

- It commits and pushes to `main`; it deploys nothing. The backend change
  (old routes, files and 75 tables removed) needs `./deploy/deploy.sh backend`
  afterwards.
- It leaves the phone app and the TV, watch and headset code alone until the
  Apple uploads are finished, and leaves `relay/` until guest access has moved
  to grants.
- Its report ends with a list for the owner: backend settings and the old
  relay server to switch off.

The audit itself is committed: `docs/BOX_UNUSED_STACK_AUDIT.md`. About 70 % of
the repository's lines belong to the old product.

## Left to build, in order

### 1. Delete the old product

`docs/BOX_UNUSED_STACK_AUDIT.md` is being written by an audit run (it may not
be committed yet; if it is missing, run the audit again). It lists every group
of code and every table the box does not use, with a safe removal order.

- Delete in steps, compiling after each: the Go agent is one large
  `package main` where old and box code import each other.
- Build and test on the Mac mini; this Mac is too short on disk and memory.
- Drop the old tables from `backend/convex/schema.ts`, then deploy the
  backend. Empty tables can be removed from the schema without a migration.
- Old public HTTP routes in `backend/convex/http.ts` stay reachable until they
  are deleted; that is attack surface with no purpose.
- Remove old GitHub workflows so a tag cannot start a release of the old
  product.

### 2. Box-to-cloud signalling and status

The box reports its PC's state cheaply and reliably, and the phone app shows
the latest state and when the box was last heard from.

- States: off, no picture, BIOS or boot menu, loading, running, stuck.
- Cheap: one small signed message when the state changes, plus a slow
  heartbeat; no picture and no polling from the cloud.
- Reliable: the cloud marks a box "not heard from" on its own clock, so a dead
  box cannot look alive.
- Secure: signed with the box key, as `signin/boxauth.go` already does.
- Also still open here: the box says "I am a box" in its heartbeat so phone
  and web can filter the list; the box id is the fingerprint of the box key;
  the Go side reads `capsLock` from the stick (a missing field means
  "unknown", not "off") and uses it for the frozen-PC check.

### 3. Finish the remote path

- Owner: create Yaver's own Cloudflare account for the boxes and an API token
  limited to tunnels and DNS for the box domain. Nothing can be reached from
  outside the home until this exists.
- Pairing proof: the coordination service wants a proof signed by the box;
  nothing on the box produces it yet, so no box can be paired.
- The tunnel gate answers a browser's pre-check with 404, so the web app
  cannot use the path yet.
- No "close this share now" message from service to box; a removal reaches the
  box at its next 30-second check.
- Phone and web apps: ask for grants and speak the box's request format. The
  exact format is in the commit message and comments of `box_grant.go`.
- Check the 14 `VERIFY` points in `signin/` against Cloudflare's current API,
  and the four `cloudflared` points in `box_tunnel.go`.
- The "yes in the app" step for actions an AI client asks for.
- Hetzner: size and cost of the one always-on coordination server need the
  owner's yes before it is created.

### 4. Data allowance on the new path

The 10 GB rule exists in `backend/convex/boxPolicy.ts` but counts the old
relay. The box must report bytes through its tunnel, the coordination service
must stop issuing grants at zero, the shop must be connected to `addPack`, and
the app must show what is left.

Not measured: how many hours 10 GB gives. Rough estimate: about 20 hours at
one picture a second, 3 to 5 hours at the default six. Measure on a real box
before any page states hours. Also unverified: where Cloudflare's terms draw
the line for video on a free plan.

### 5. Hardware

Nothing has run on a real box, stick, phone or TV. Flash the image on a Pi 4,
flash stick 0.1.3, and walk through `docs/BOX_FIRST_TEST.md`.

## Open for the owner

- Android: where Yaver's upload keystore, its password and the Play
  service-account file are; or allow one GitHub Actions run for Android; or
  ask Play to reset the upload key.
- Colours inside the phone app are still the old blue; only the icon changed.
- Bluetooth claim button-press gap; legal read of Terms and Privacy; sharing
  limit of 20 people.

## Housekeeping

- `~/yaver-boxtest-1226` on the Mac mini is a throwaway test checkout. If the
  guard-break run was cut off it holds two deliberately broken files; it is
  not `main` and can be deleted.
- This Mac: build caches were cleared several times; `backend/node_modules`
  was installed for the deploy.
