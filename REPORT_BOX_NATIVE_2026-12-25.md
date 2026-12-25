# Box product on the native screens: report (25–26.12.2026)

Work done in its own worktree from origin/main, one commit per item, straight to main. Paths
touched: `hardware/`, `scripts/` (new files), `docs/` (new files and section 3 of
`BOX_FIRST_TEST.md`), `tvos/`, `androidtv/`, `watch/`, `wear/`, `visionos/`, `xbox/`. Nothing in
`desktop/agent/`, `backend/`, `web/`, `electron/`, `mobile/`, `signin/` or `cloudflare/`. No
deploy, no upload, no store submission, no device flashed. Every build ran through the Mac
mini's job queue, one at a time, and its build output was deleted afterwards.

**Nothing below has run on a real device, a simulator screen or a real box.** "Compiled" means
the compiler accepted it, nothing more.

## Per item

| # | Item | State | Compiled |
|---|---|---|---|
| 1 | Stick firmware: Caps Lock in `/v1/status` | done | yes, PlatformIO `m5stack-atoms3u` |
| 2 | `scripts/build-box-image.sh` | done | ran end to end, image built and checked (not flashed) |
| 3 | Apple TV | done | yes, tvOS simulator |
| 4 | Android TV | done | yes, Gradle compile + unit tests |
| 5 | Apple Watch + Wear OS | done (watch: partly, see below) | yes, watchOS simulator + Gradle |
| 6 | visionOS | done | yes, visionOS simulator |
| 7 | Xbox | done in code | **no** (needs Windows) |
| 8 | `docs/CAR_BOX_PLAN.md` | done | n/a |

### 1. Stick firmware 0.1.3

`GET /v1/status` now has **`"capsLock": true|false`**: the PC's own Caps Lock light. The PC
sends its keyboard lights to the stick; in the BIOS that report has no report id and the
Arduino HID layer dropped it, so it is caught before that layer (linker wrap of
`tud_hid_set_report_cb`). It is `false` until the PC sends its lights after plug-in, and after a
USB stop or suspend. `VERSION` and the `YAVER_KVM_VERSION` define are 0.1.3.

For the Go side (not edited here): read `capsLock` from the stick's status next to the other
fields; treat a missing field (older stick) as "unknown", not as `false`.

### 2. Box image

`scripts/build-box-image.sh`: Raspberry Pi OS Lite 64-bit (trixie, 2026-12-15, pinned and
SHA-256 checked) for Raspberry Pi 4, with the box installed through
`hardware/yaver-box/install-box.sh` (agent for linux-arm64 built by the script, tesseract-ocr,
box services enabled, `YAVER_BOX=1`, Wi-Fi unblocked, Bluetooth on). On macOS it runs in its own
Colima VM; it checks free disk (14 GB) and prints the flash command. No user, password or Wi-Fi
is baked in; `--ssh-key` optionally adds a key-only login.

Run on the Mac mini with `--work-dir` on the external disk: about 1 h 20 min. The image's own
checks passed (services enabled, `YAVER_BOX=1`, tesseract 5.5.0). The job exited 143 *after*
the image was written: stopping the VM signalled the script's own process group. Fixed (stop in
its own group, own Lima home) and the image is now named `<date>-<commit>` (the first image is
called `yaver-box-web-v1.1.174-…` because the repo's tags belong to another product; the name
is wrong, the content is right). The first image lies on the mini's external disk, not in git.

`docs/BOX_FIRST_TEST.md` section 3 now starts from the ready image (3a) and keeps the manual
install as 3b. The note at the top of that file ("no ready box image") is outside section 3 and
was left as it is: a person should delete it.

### 3. Apple TV

- No PC chosen → the list of PCs is the home screen. Chosen → its card, "Show the PC's screen",
  and power: Turn on / Restart / Turn off / Force off, each after a yes. A box that cannot see
  the PC asks "Is the PC off?" before it sends `sure: true`.
- The PC screen already had arrows, OK = Enter, Back/Menu = Esc and a "more keys" panel; Turn on
  there now asks first and Force off was added.
- Chat, Vibing, Studio and SSH are out of navigation; their code stays.
- Audit faults: the literal backslash was already gone; the Wake field and Primary/Wake badges
  are removed (wake could never work); the example name is neutral; box messages match the
  phone's words.

Compiled: `xcodebuild -project tvos/YaverTV.xcodeproj -scheme YaverTV -destination
'generic/platform=tvOS Simulator' CODE_SIGNING_ALLOWED=NO build`.

### 4. Android TV

New `PcScreen`: pictures from the capture card (about one a second; capture restarted after
missed frames), D-pad = arrow keys, OK = Enter, Back = Esc, hold OK or Menu for more keys and
power. Home = list of PCs until one is chosen, then its card, "Show the PC's screen" and the
power panel (yes before every action, second ask on `KVM_POWER_UNSURE`). Chat, Vibing, Studio,
SSH and Settings out of navigation (code kept). The plain-SSH library line was removed from the
build: its `.aar` is not in the repo, so the app could not build before.

Compiled: Gradle 8.13 (the 8.14.3 named in CLAUDE.md is not installed on the mini), heap 2 GiB,
two workers, `--no-daemon :app:compileDebugKotlin :app:testDebugUnitTest`, Android SDK from
`ANDROID_HOME`. `bundleRelease` was not run (it needs the release signing key, which is not on
this machine).

### 5. Watch and Wear OS

- **Apple Watch:** the face shows the PC of the box signed in on the watch (on / off / can't
  see), Turn on and Restart, each after a yes; no picture. The old voice face and SSH are out of
  it. **Partly:** a watch that only rides on the paired phone shows "Sign in on the watch to see
  your PC" — passing the box through the phone needs a change in `mobile/`, which was off limits.
- **Wear OS:** the watch's own sign-in (device code, then the box address) is reachable from the
  face at last (audit fault); the PC panel tries the box address, then the relay.
- "Wake code never created": the wake path is gone from both; power goes through the box.

Compiled: watchOS simulator via `xcodegen` + `xcodebuild -scheme YaverWatch`; Wear with the same
Gradle as item 4 (`:app:compileDebugKotlin`).

### 6. visionOS

Home is the account's PCs (the Apple TV list file is shared); the PC screen opens as its own
window: pictures every half second, a text field whose letters go to the PC as typed (Backspace
and Enter too) and buttons for arrows, Esc, Tab and Ctrl+Alt+Del. The old dashboard (with "Hot
Reload" / "Hermes Push") and the SSH entry are out of navigation.

First compile failed on one tvOS-only button style in the shared list; fixed, then compiled:
`xcodegen generate` + `xcodebuild -scheme YaverVision -destination 'generic/platform=visionOS
Simulator' CODE_SIGNING_ALLOWED=NO build`. Apple TV was compiled again after that fix (it shares
the file) and also succeeded.

### 7. Xbox

The PC list stays; choosing a PC shows its picture, the D-pad/arrows and B/Esc go to the PC,
A/Enter is Enter, a few named keys, and Turn on / Restart / Turn off / Force off after a yes
(second ask on `KVM_POWER_UNSURE`). Tasks and recordings are out of the page. Every request has a
time limit. **Not compiled** (UWP needs Windows; no Windows build was run, as asked). Checked
only: the XAML parses as XML and `node xbox/Tests/xbox-contract.test.mjs` passes (updated to the
new page).

### 8. Car

`docs/CAR_BOX_PLAN.md`: CarPlay list of PCs with on/off and "Turn on" after a yes (replacing the
voice-coding template); Android Auto first as a notification with "Turn on", later a Car App
Library list. Nothing built.

## Not done on purpose

- Live video: Apple TV, Android TV, visionOS and Xbox show still pictures (`/capture/frame.jpg`)
  at 0.5–1 s, not a stream.
- UI tests not updated: `tvos/YaverTVUITests/TVChatNavigationTests.swift` and
  `TVWebPreviewLoopTests.swift` look for the old dashboard and will fail; `visionos/YaverVisionUITests`
  likewise. No UI test was run.
- Old screens (chat, vibing, studio, SSH, dashboards) are unreachable but still in the code, as
  asked. visionOS and Apple TV still list the PlainSSH package in their projects.
- Android TV keeps its purple accent (the audit asked to change it; the task said not to change
  colours).

## Human decisions

1. Phone-paired Apple Watch: change `mobile/` so the phone hands the box to the watch, or keep
   watch sign-in only.
2. CarPlay category to ask Apple for (the current voice one cannot show a list), and whether
   Android Auto goes beyond notifications.
3. Delete the old screens and the UI tests that test them, or keep them.
4. Android TV accent colour.
5. Flash the built box image on a Pi 4 and run `docs/BOX_FIRST_TEST.md`; also flash stick 0.1.3
   and check `capsLock` in the BIOS and in the OS.
6. Xbox: compile on a Windows PC before any Store package.
