# Yaver Box: grand plan for every surface (owner 25.12.2026)

This is the working prompt for the Claude session on the Mac mini. Read it fully, then work phase by
phase without waiting for the owner. After each phase: commit, push, write the result under "Log" at
the end of this file.

## 1. What Yaver is now

Yaver is a box next to a PC. It keeps the PC up and lets its owner see and control the real screen
from anywhere, even in the BIOS, with nothing installed on the PC.

- **Main promise:** the PC stays up, is never stuck, and the owner's AI tools are running on it.
- **Yaver has no AI of its own.** No model, no chat, no agent, no keys, no prompts. It only *starts*
  the tools the owner already has (Claude Desktop, Claude in a terminal, Codex, opencode, any
  command) the way a person at the keyboard would, with the options the owner chose (with or
  without permission questions, with the tool's own remote option). After that the owner works from
  that tool's own app (Claude mobile, ChatGPT, Paseo). Yaver is what brings the PC and the tool back.
- **Second use:** a remote screen that still works when TeamViewer-like tools cannot: before the
  operating system, frozen PC, no network on the PC.
- **Sign-in is the only thing kept from the old product** (Google, Apple, e-mail + password with a
  confirmation link). Everything else of the old "remote AI coding" product goes.
- Nobody uses Yaver yet. Breaking old behaviour is fine. Losing the owner's data or keys is not.

Words in every screen: "PC", "box", "screen", "keys". Never "KVM", "lease", "token", "agent",
"runner", "session" in user text.

Look: warm paper `#F6F2EA`, warm gray `#E9E2D5`, line `#C9BFAE`, ink `#1E1C19`, soft text `#5E5850`,
orange `#B8431A` for the one action, green only for "PC is on". Headlines Fraunces (web and large
titles only), text Inter, the box's own words in a monospace font. Phone app: white with a much
lighter gray, same orange. Nothing fades, blinks or moves on scroll.
Designs for every surface: https://claude.ai/artifact/Ath3uwRJy6JwWTi2QsRYjJ (private, owner's).
Audit of the current state: `AUDIT_BOX_PIVOT_ALL_SURFACES_2026-12-25.md`.

## 2. Hard rules

- Builds and deploys run on this Mac (MSIX on the usual Windows build host, never Ahmet's PC).
  **Never start a GitHub Actions workflow.**
- One build at a time. Check free disk first, clean the job's scratch after.
- No branches and no pull requests (owner 25.12): commit and push straight to `main`
  (`git pull --rebase` first; history must stay linear; never force-push).
- Commit only your own paths. Never `git stash`. Never deploy to check something; one release per
  surface per converged change.
- Backend (Convex) deploys and store submissions for review need the owner's yes. TestFlight and
  Play internal track do not.
- Stick firmware: build only, never flash from a script. The owner flashes by hand.
- The box only listens. No network scanning, no port scans, no probing of devices that are not the
  owner's. A guest never gets more than the screen, keys and power of the one PC shared with them.
- Anything typed into the PC without permission questions, and every "stop this program" or power
  off, needs a yes in the app that shows exactly what will be typed.
- No private names, e-mails or keys in code, docs or requests to outside services.

## 2a. Where things run (owner 25.12)

- **Sign-in and accounts: on Hetzner.** Google, Apple, e-mail + password. Nothing else of the old
  backend is needed for the box; plan the move of sign-in, accounts, devices and box sharing there
  and say what stays on Convex until the move is done.
- **The way to a box from outside: Cloudflare, in the owner's own Cloudflare account,** used safely:
  - API tokens scoped to the Yaver zone and the Yaver tunnels only, never an account-wide key, never
    on a box or in an app. A box holds only its own tunnel credential.
  - **One tunnel (or one route) per box, bound to that box's owner.** A request reaches a box only
    after our sign-in service has checked that this user owns the box or holds a valid share for it.
    No user can name, list, reach or reuse another user's tunnel; guessing a box id must give
    nothing. Write a test for exactly this (user A with B's box id, an expired share, a removed box).
  - Removing a box or a share closes its route at once. Rotating a box's credential must not need
    the owner at the box.
  - The picture and keys stay encrypted between app and box; Cloudflare only carries them.
  - Nothing of Talos or any other project of the owner in that scope: separate tokens, zone, names.
- Direct connection (same network, or the box's own Wi-Fi) stays first choice; Cloudflare is the way
  when that is not possible. First step is an audit of today's relay against these rules, written
  to `docs/BOX_REMOTE_PATH.md` with the proposed design, before any change.

## 3. Phases

### Phase 0: the box itself, ready to test (first, the owner will test it)

1. Go agent (`desktop/agent`): build for linux arm64, run the box tests, fix what fails.
2. Box image (`scripts/build-pi-image.sh`, `hardware/yaver-box/install-box.sh`): must include
   `tesseract-ocr`, start the agent with `YAVER_BOX=1`, start the Bluetooth setup service and the
   box's own small screen. Output: image file + exact flash command + first-boot checklist.
3. Stick firmware (`hardware/yaver-physical-kvm`): build, write the file path and the manual flash steps.
4. Write `docs/BOX_FIRST_TEST.md`: what to plug where, then a numbered test list the owner can
   follow with a phone: add box → Wi-Fi → see BIOS → type → power off/on → Ctrl+Alt+Del → list
   programs → stop one → start Claude with remote → pull the internet → use the box's own Wi-Fi.

### Phase 1: finish the box features

1. **Frozen PC:** the stick already receives the Caps Lock light. Use it: press Caps Lock, see
   whether the light answers and the picture changes. Frozen + keep-on switched on → ask first by
   default, restart by itself only if the owner chose that.
2. **Sound:** capture card audio to the phone (listen only), off by default.
3. **Hotspot:** default "when there is no network"; show its name and password in the app and on
   the box's screen; Android: tie the app to that Wi-Fi when it has no internet.
4. **Encrypted picture without internet:** HTTPS on the box with its certificate pinned by the app
   at claim time. Until then the app says "picture is not encrypted on the box's Wi-Fi".
5. **Offline use from the first minute:** enrol the phone's key at claim time, not at first open.
6. **Start tools:** presets exist (`box_ai.go`). Add: check after start that the tool's window or
   prompt is on the screen (read the picture), retry once, report in events. Add macOS and Linux
   desktop-program start. Keep the tool table as the only place that names a tool.
7. **Copy of the PC's tool list in the owner's account** (which tools, where they are, which
   terminal): one small backend table, owner-only read, deleted with the box. Needs the owner's yes
   to deploy the backend.
8. **Phones list:** see and remove phones that may use the box without internet.
9. **Rescue drive (owner idea 25.12):** the box shows the PC a USB stick that it can plug in and
   pull out by software, so a PC that no longer starts can be repaired or get a fresh system
   (Ubuntu and others) from far away, by the owner or by the AI tool he started.
   - How: the Raspberry Pi 4 acts as a USB device only on its USB-C power port (`dwc2` +
     `libcomposite`, mass storage function). So: a power/data splitter on that port, power from the
     supply, data to the PC. Plug in = bind the image file, pull out = unbind. Not through the
     stick: it is USB full speed (about 1 MB/s), an installer would take hours.
   - Images live on the box (`/var/lib/yaver/images`), listed in the app. Kinds: installer
     (read-only), rescue system, and an empty writable drive to take files off the PC before a
     reinstall.
   - Flow: plug in the drive → restart with the power button → boot menu key (table per maker:
     F12, F9, Esc …) → read the picture → pick the drive → repair or install → pull out → restart.
   - Order is always repair first (file system check, boot repair), copy files second, reinstall
     last. A step that erases a disk needs a yes in the app that names the disk and its size.
   - Limits to say in the app: a BIOS password or USB boot switched off in the BIOS stops it;
     a large image over the SIM costs data, so download on Wi-Fi or cable.
   - Audit 25.12 (PiKVM, JetKVM and GL.iNet Comet ship the same thing, so it is proven):
     - Show the image as a flash drive, not as a CD drive: the kernel's CD mode stops at about
       2.2 GB and cannot be a DVD. Ubuntu images boot as a flash drive unchanged. Windows needs a
       prepared image (Ventoy image holding the ISO, or a FAT32 stick image built once).
     - Keep keyboard and mouse on the stick and the drive on the Pi port, as two separate USB
       devices. Some BIOSes (reports on HP) drop the keyboard when it shares one device with a
       drive. One drive at a time: two drives confuse some BIOSes.
     - Own board: Compute Module 5 (device port separate from the host ports), not Compute
       Module 4 (one shared USB 2.0 port).
     - Drive is unbound unless a rescue is running, unbinds by itself after a time limit,
       owner only, never a guest. Images are checked against a published checksum.
     - Cannot be solved by the box: BIOS password, USB boot switched off, files on a BitLocker
       disk without its recovery key, a dead disk, laptops (no power button wire), Macs.
     - Unattended install: Ubuntu autoinstall file inside the image, which also puts the Yaver
       agent back on the PC. Measure read speed on the first test (expected 20 to 30 MB/s).
   - First test target: the office PC that stopped at the `(initramfs)` prompt.
10. **The box as tools for any AI client (owner 25.12):** the owner talks to his own AI tool
    ("my PC does not start, fix it", "open this program") and the tool works through the box.
    The agent already has an MCP server (`mcp_tools.go`); add the box to it: see screen, read
    text on screen, type, mouse, power, list and stop programs, start a tool, rescue drive.
    Not tied to one AI vendor. Same rules as the app: owner only, and typing without questions,
    power off and anything that erases a disk wait for a yes in the app.
    Remote PC use: the same tools work from far away (AI client on the phone, the web or
    another computer), through the owner's sign-in, so the AI can use the PC like a person at
    the screen: look, click, type, step by step. Works on a PC with nothing installed, in the
    BIOS too.

### Phase 2: phone app (iOS + Android), the main surface

Screens, all in the look above, each working with internet, through the relay, and directly on the
box's Wi-Fi:

1. My PCs (one big card or a grid; on/off, how the box is online, battery, "directly connected").
2. PC screen with keys (BIOS keys, Ctrl+Alt+Del, type text, paste, mouse, zoom, sound switch).
3. What is running (process list, stop with a yes) and "still for / busy for".
4. Power (on, off, restart, hold) and "Keep it running" (`app/pc-keep.tsx`: finish and polish).
5. Electricity and internet (mains or battery, hours left, cable / Wi-Fi / SIM, data used).
6. The box (name, people, Wi-Fi, hotspot, lock, phones, remove).
7. Add a box (Bluetooth, pick Wi-Fi, type password, like a smart plug; QR label as backup).
8. Sign-in: Google, Apple, e-mail + password with a confirmation link that must be clicked before
   the first sign-in (the backend has the switch `YAVER_EMAIL_PASSWORD_AUTH_ENABLED`; make the
   link required). Login stays the first screen.

Remove from navigation every old screen (tasks, terminal, sandbox, runners, vibing, studio…). Delete
their code in a second, separate commit once the app builds without them.

### Phase 3: web, desktop, Windows

1. Web `/pcs` and the live view: finish, link from the header after sign-in, show shared PCs, same
   features as the phone except adding a box. Remove old dashboard pages from navigation.
2. Desktop app (macOS, Windows, Linux): opens `/pcs`; a PC's screen in its own window; keyboard
   goes to the PC while the window has focus, with a clear "keys go to the PC" line and one way out.
3. MSIX for the Store and the macOS build.

### Phase 4: TV, watch, car, headset, Xbox

One viewer core per platform, no new ideas:

- Apple TV + Android TV: PC list, live screen, remote = arrows / OK / back / Esc, power with a yes.
  "Together": the TV shows the screen, the phone is the keyboard (pair by a 4-digit number).
- Vision Pro, Quest, Android XR: the PC's screen as a window, keys from the system keyboard.
- Watch (Apple, Wear OS): is the PC on, on what power, turn on / restart with a yes. No screen.
- CarPlay / Android Auto: state only and "turn on", nothing that needs reading.
- Xbox: same as TV.

### Phase 5: the box as a product (IoT)

1. Power unit: read mains / battery / hours left, tell the PC to shut down cleanly before empty,
   turn it back on when mains return.
2. SIM: use only when home internet is gone; data counter; picture quality drops on SIM.
3. Door lock and other add-ons stay out until the owner asks.
4. Updates: the box updates itself from a signed file, keeps the last working version, and never
   updates while someone is using the PC.
5. Factory reset by holding the button; an unowned box must not give its claim secret to any phone
   in Bluetooth range without a press on the box (gap from the audit).

### Phase 6: remove the old product

After phases 2–3 build: delete the old coding product from agent, phone, web, backend, docs and
store texts, in small commits per area, keeping sign-in, accounts, devices, relay and what the box
uses. No LLM client, model list, key store, prompt or "AI" wording may remain. Update README, store
texts and screenshots to the box.

Optional, only when the owner asks: an own Paseo-like layer that drives **opencode only**.

### Phase 7: release

Per surface: build → install on a real device or simulator → walk the test list → release to
TestFlight / Play internal / Store package. Report: surface, version + build, where it went, commit,
and everything that failed or was skipped with the reason.

## 4. How to work

- Each phase: read the code first, write a short step list at the top of your reply, then do it.
- Tests with every feature (Go tests for the box, `node --test` for phone and web logic).
- When hardware is needed and absent, build it testable with a fake and say "not run on a box".
- When something is unclear, choose the simpler product behaviour, write the choice in the Log.
- Stop and ask only for: backend deploy, store review submission, anything that spends money,
  anything that could lock the owner out of a box.

## Log

- 25.12.2026: plan written. Done before it: front page and `/pcs` live; box presets for AI tools,
  offline owner access, passive network answer, phone "Keep it running" screen (branch
  `box-keep-ai-offline`, pull request 20). Nothing has run on a real box yet.

- 25.12.2026, later: pushed to `main`: tesseract in `install-box.sh` and `docs/BOX_FIRST_TEST.md`
  (51f8c7f); remote-path audit `docs/BOX_REMOTE_PATH.md` (ed9ccbd); phone "What is running" and
  the ten audit faults (e4c7757); web `/pcs` parity, old pages retired, desktop opens `/pcs`
  (9347cd8). None of it has run on a phone, in a browser or on a box. No flashable box image
  exists yet: `build-pi-image.sh` still builds the old Pi 5 image.
- 25.12.2026, owner: no Yaver tunnel or relay for boxes. Outside way = one Cloudflare tunnel per
  box; Yaver's Hetzner server = the coordination service (sign-in, boxes, shares, grants,
  tunnel provisioning), always on. One user must never reach another user's data, backend
  included. Quick tunnel switched off on a box.
