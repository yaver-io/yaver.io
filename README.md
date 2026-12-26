<p align="center"><img src="web/public/logo.svg" width="96" alt="Yaver"></p>

# Yaver

**Your PC stays up.**

Yaver Box is a small box next to your PC. It keeps the PC on, starts your AI tools again, and shows the PC's real screen on your phone, where the phone also works as its keyboard and mouse, even before Windows, Linux or macOS has loaded. Nothing is installed on the PC.

Yaver has no AI of its own. You already use AI tools on your PC; the box keeps that PC alive and within reach.

> The box is in development. It is not on sale, and it has not been tested on finished hardware yet.

## How it works

```
PC ── HDMI ──▶ Yaver Box (Raspberry Pi + capture card) ──▶ phone, web, TV, watch
PC ◀── USB ── stick (M5Stack, keyboard and mouse) ◀── Yaver Box
```

- Hold the stick's button for 3 seconds to allow the box. Press it once to switch everything off.
- The app finds a new box by Bluetooth and gives it your Wi-Fi.
- The box can open its own Wi-Fi where there is none.
- At home the phone talks to the box directly. Away from home it goes through the box's own private tunnel; the box checks every request itself.
- Only you reach your PC, and people you chose to share it with, until you stop sharing.

## What is where

| Folder | What it is |
|---|---|
| `hardware/yaver-box` | Bluetooth setup and hotspot on the box |
| `hardware/yaver-physical-kvm` | Stick software, parts list, case, Raspberry Pi installer |
| `desktop/agent` | The program that runs on the box |
| `signin` | The small service for sign-in, boxes and sharing |
| `cloudflare/box-gate` | The gate in front of each box's tunnel |
| `mobile` | iPhone and Android app |
| `tvos`, `androidtv`, `watch`, `wear`, `visionos` | TV, watch and headset apps |
| `web` | yaver.io |
| `backend` | Accounts and devices |
| `brand/make_icons.py` | Draws the logo into every app icon |

## Build one

Start with [the stick and box guide](hardware/yaver-physical-kvm/README.md), then [the first test](docs/BOX_FIRST_TEST.md). `scripts/build-box-image.sh` makes a ready image for a Raspberry Pi 4.

## History

Yaver used to be a remote AI coding tool. That code is being removed from this repository; see [what is being removed](docs/BOX_UNUSED_STACK_AUDIT.md).

## License

**FSL-1.1**, which becomes Apache-2.0 after two years. See [LICENSE](LICENSE).
