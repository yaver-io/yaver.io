# Yaver Box pivot: audit of every surface (25.12.2026)

Branch `kvm-pivot`, HEAD `ec7398e`. Read from code only; nothing was built or run.
Target designs for every surface: https://claude.ai/artifact/Ath3uwRJy6JwWTi2QsRYjJ

## The short version

| Surface | State for the box product |
|---|---|
| Website front page | Box product, redesigned 25.12 (not committed) |
| Phone app | Box product. Four screens, clean. Old coding screens are blocked, not removed |
| Web app after sign-in | Still the old coding product. No box screen at all |
| Desktop app | Launcher has the new look; "My PCs" opens the old coding Studio |
| Go agent + box (Pi + USB stick) | Box code is real (about 3,500 lines, under 1 % of the agent). Not tried on a real Pi |
| tvOS, Android TV, visionOS, Apple Watch, Wear OS, Xbox | Old coding product, dark, old colours. No box control anywhere |
| Car | CarPlay and Android Auto exist for voice coding only; CarPlay's link is broken |
| Quest, Android XR | No native app |
| Battery unit | No code and no UI anywhere |

## Phone app (`mobile/`)

- Plain stack, no tab bar. Allowed routes (`src/lib/appRoutes.ts:2-3`): `/pcs`, `/add-box`, `/pc-rescue`, `/box`, `/me`, 2FA.
- The session screen (`app/pc-rescue.tsx`) has video, touchpad, keys, F1-F12, Ctrl+Alt+Del, a boot-key helper and power.
- Missing on the session screen: full screen or landscape (`app/_layout.tsx:180` locks portrait), live typing, a lock control, battery and SIM state.
- Colours today: page #ECECEC, card #FFFFFF, accent #2A3FD0. Owner 25.12: go white with a much lighter gray.

Problems:
1. Privacy and terms describe "Claude AI from any device" (`app/legal/privacy.tsx:22`, `app/legal/terms.tsx:29-34`).
2. Bluetooth and local-network permission texts describe the old product (`app.json:61,64`). Store reviewers read these.
3. Home-screen shortcuts "Dogfood" and "Car Voice Runtime" lead to blocked routes (`app.json:39,45`).
4. The first session tab is coding shortcuts (Claude, Codex, tmux), not keys or mouse (`app/pc-rescue.tsx:161,660-669`).
5. A failed device load looks like "Add your first box" (`app/pcs.tsx:76-82` never reads `deviceListError`).
6. Invitations for an unverified e-mail are hidden; `needsProof` is returned but unused (`src/lib/boxAccess.ts:49-51`).
7. The People page swallows its error (`app/box.tsx:73`).
8. 2FA and passkey setup are unreachable: their only links are in the blocked settings tab, yet `app/login.tsx:383,409` points there.
9. Power errors name a settings row that does not exist ("Power" vs "Turning the PC on", `src/lib/pcRescue.ts:113,122`, `app/box.tsx:212`).
10. Crash screen and OAuth callback are still black and purple (`app/_layout.tsx:70,79`, `app/oauth-callback.tsx:116-150`).

Sharing allows 20 people per box (`src/lib/boxAccess.ts`), while the website says one person.

## Web app after sign-in (`web/`)

- Navigation (`app/dashboard/page.tsx:3674-3680`): Devices, Chat, Projects, Studio, Downloads. Only Devices and Downloads fit the box.
- No web file calls `/box` or `/kvm/*`. Power, lock, sharing by e-mail, SIM, battery and data use are absent.
- The only live PC screen is a Studio target that needs a coding project first, with Android-style buttons and no BIOS keys (`components/dashboard/RemoteRuntimeViewer.tsx:837-880`).

Problems:
1. A buyer with no device is sent to a survey and told to run `npm install -g yaver-cli` (`app/dashboard/page.tsx:1384`, `app/survey/page.tsx:320`).
2. The empty Devices list also says to install the CLI (`components/dashboard/DevicesView.tsx:3692`).
3. Terms and Privacy still define Yaver as a Claude AI tool (`app/terms/page.tsx:66`, `app/privacy/page.tsx:22`); both are in the footer.
4. `/launch` sells a cloud VM as "a Yaver box" (`app/launch/page.tsx:125`) and links to `/install`, which does not exist (`:186`).
5. Sign-in from `/launch` and `/admin` loses the destination (`?next=` sent, `return` read: `app/auth/page.tsx:140`).
6. `/add-device` has poor contrast on the light page (`app/add-device/page.tsx:184,193`).
7. Old pages without a banner: `/launch`, `/spatial`, `/coding`, `/vibing`, `/studio`.
8. About 650 `indigo-*` and 95 `violet-*` classes remain.

## Desktop app (`electron/`) and Go agent (`desktop/agent`)

- First window is the launcher (new colours). "My PCs" loads `https://yaver.io/dashboard?tab=runtime`, the old Studio (`electron/src/main.js:59`).
- Other windows are still near-black #0A0A0C (`main.js:824,1057,1153`).
- Agent commands: only `kvm` is about the box; it is in neither help text.

Problems:
1. Setup Wi-Fi password of the stick is guessable from the network name (`hardware/yaver-physical-kvm/firmware/src/main.cpp:963-967`).
2. An unowned box gives its claim secret to any phone in Bluetooth range (`hardware/yaver-box/yaver_box_setup.py:163-165,245-257`).
3. The box runs plain `yaver serve`: the whole coding agent, plain HTTP on 0.0.0.0; `/dev/` and `/dev-web/` have no auth (`desktop/agent/httpserver.go:1055,1069,1685,1765`).
4. Failure page: "Retry" reloads the error itself and the text shows a literal `\n` (`electron/src/main.js:1138,1154`).
5. CLI help still says "your AI coding agent, on your phone" (`desktop/agent/main.go:917`); `yaver loop` and `yaver record` are in help but do not exist (`:1016-1041`).
6. Video-off advice names the Apple TV command (`desktop/agent/capture.go:416`).
7. Tray wording: "Task completed", "Task notifications", "Yaver node" (`electron/src/main.js:551,1183,1200`).
8. No workflow or script builds a Pi image with the box screen and setup services.
9. The box's own screen has a black background, not the new gray (`hardware/yaver-box/yaver_box_screen.py`).
10. `hardware/yaver-box/README.md`: "Not tried on a real Raspberry Pi yet".

## TV, headset, watch, console

None of them calls the box API. All default to dark with old colours.

- **tvOS:** Chat, Vibing, Studio, SSH. A missing `\` shows literal text (`tvos/YaverTV/Views/MachinePickerView.swift:273`). Wake is promised but can never appear (`AddBoxView.swift:31`, `Models.swift:887`).
- **Android TV:** purple accent (`ui/Theme.kt:21-37`), two "Under construction" routes, tells users to run `yaver serve` (`ui/DashboardScreen.kt:130`).
- **visionOS:** machines only by typed LAN address; main buttons are "Hot Reload" and "Hermes Push" (`Views/VisionDashboardView.swift:80,212,219,320`).
- **Apple Watch:** no PC list. Wake code is never created (`BoxLifecycle.swift`, `PhoneSession.swift:102`). No complications.
- **Wear OS:** standalone sign-in is never shown, so wake is unreachable (`ui/SignInScreen.kt:37`, `ui/MainActivity.kt:177`).
- **Xbox:** headline "Your coding machines, from the sofa." (`xbox/YaverXbox/MainPage.xaml:9`).

## Car

- CarPlay: one voice template for coding (`mobile/ios/Yaver/YaverCarPlaySceneDelegate.swift`). It opens `yaver://car-voice-coding`, which the route guard sends to `/pcs`.
- Android Auto: messaging notifications only.
- No car screen with a PC list, state or power exists.

## Do not exist

Native Quest app, native Android XR app, Android Automotive app, Tizen, webOS, Roku, and any battery-unit code.

## Suggested order

1. Close the three box safety gaps (stick Wi-Fi password, Bluetooth claim, agent open on the LAN).
2. Phone: white look, full screen, keys tab first, state screen (electricity, internet), "what is running", lock.
3. Web: one box view (PC list, screen with BIOS keys, power, lock, share) as the landing view; stop the survey and CLI advice.
4. Desktop: "My PCs" opens that web view; new colours in all windows.
5. Legal and permission texts, then TV and watch, then car and headset.

## Stopping a program through the box (Ctrl+Alt+Del, PowerShell, screen reading)

Read from code 25.12.2026; nothing was run on a box.

### What exists

- The stick is a real USB keyboard, relative mouse, absolute pointer and power-key device (`hardware/yaver-physical-kvm/firmware/src/main.cpp:88-176`). Actions: `text`, `strokes`, `key`, `key_repeat`, `power`, `move`, `click`, `button`, `tap`, `drag`, `wheel` (`:730-838`).
- It knows when the PC is in its BIOS (HID boot protocol, `:70`) and refuses the mouse there. It also receives the PC's Caps Lock light (`:1009-1011`).
- Ctrl+Alt+Del is sent as a real chord (`mobile/src/lib/pcRescue.ts`, `RESTART_CHORD`, and the Keys tab).
- Typed shortcuts live only in the phone (`mobile/src/lib/pcKeys.ts:97-164`): Win+R then a command, `taskmgr`, `cmd /k ipconfig /all`, a terminal on Mac and Linux, tmux. They use fixed waits (900, 1500, 2500 ms) and never look at the screen.
- The box holds every picture as a JPEG (`desktop/agent/box_live.go:145`, `capture.go:377`) and has one test on it: mostly black (`capture.go:323`).
- No OpenCV or text reading is connected to the box's PC picture. Two older files mention such libraries (`desktop/agent/vision_cmd.go`, `mcp_vision.go`); not read for this audit.
- One device controls at a time (`desktop/agent/physical_kvm.go:597`, `KVM_TAKEN_OVER`).
- The PC's system (Windows / Mac / Linux) and keyboard layout are a setting on the phone, not on the box.

### Path today

Phone recipe -> `POST /kvm/action` per step (at most 32 key strokes a request) -> agent -> stick -> USB -> PC.
PC -> HDMI -> capture card -> ffmpeg -> JPEG -> H.264 WebRTC (10 fps, 4 viewers) -> phone.

### Gaps

1. Recipes are in the phone, so web, desktop, TV and headset have none, and a lost phone connection leaves a command half typed.
2. Recipes are blind: a slow PC or a window that takes the focus gets the keys typed into the wrong place.
3. Nothing reads the result, so "what is running" cannot be a list with a Stop button.
4. The system and layout setting is per phone, so a second device types with the wrong layout.

### What to build

1. Recipes run on the box: `/kvm/recipes`, `/kvm/run`, `/kvm/run/{id}` (progress, cancel). The system and layout are stored on the box per PC.
2. A screen reader on the box: "has the picture stopped changing" replaces fixed waits; screen kind (off, BIOS, sign-in, desktop, terminal, blue screen); text reading of a terminal region.
3. `/kvm/processes` and `/kvm/processes/stop` on top of 1 and 2, per system:
   - Windows: Win+R, `powershell`, `Get-Process | Sort CPU -Descending | Select -First 25 Id,ProcessName,CPU,WS`; stop with `Stop-Process -Id <n> -Force`. Task Manager directly: Ctrl+Shift+Esc.
   - Mac: Force Quit window with Cmd+Option+Esc; or Terminal, `ps -Ao pid,pcpu,pmem,comm -r | head -25`, `kill -9 <n>`.
   - Linux: Ctrl+Alt+F3 text console (works with a frozen desktop), `ps -eo pid,pcpu,pmem,comm --sort=-pcpu | head -25`, `kill -9 <n>`.
4. Every client calls the same routes; the recipe holds the control lease and other viewers see what the box is typing.

OpenCV's part is small (screen kind, picture settled, where the terminal is). The list itself is text reading of a terminal, which is the easy case: fixed-width font, high contrast, a clean HDMI picture.
