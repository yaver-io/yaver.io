<p align="center"><img src="web/public/logo.svg" width="96" alt="Yaver"></p>

# Yaver

**Your PC won't start. Your phone can fix it.**

Yaver Box shows your PC's screen on your phone and works as its keyboard and mouse, before Windows, Linux or macOS has even loaded. Nothing is installed on the PC. No AI.

> The box is in development. It is not on sale, and this branch has not been tested on finished hardware yet.

## How it works

```
PC ── HDMI ──▶ Yaver Box (Raspberry Pi + capture card) ──▶ phone
PC ◀── USB ── stick (M5Stack, keyboard and mouse) ◀── Yaver Box
```

- Hold the stick's button for 3 seconds to allow the box. Press it once to switch everything off.
- The app finds a new box by Bluetooth and gives it your Wi-Fi.
- The box can open its own Wi-Fi where there is none.

## What is where

| Folder | What it is |
|---|---|
| `hardware/yaver-box` | Bluetooth setup and hotspot on the box |
| `hardware/yaver-physical-kvm` | Stick software, parts list, case, Raspberry Pi installer |
| `desktop/agent` | The program that runs on the box |
| `mobile` | iPhone and Android app |
| `web` | yaver.io |
| `backend` | Accounts and devices |
| `relay` | Connection when phone and box are on different networks |
| `brand/make_icons.py` | Draws the logo into every app icon |

## Build one

Start with [the stick and box guide](hardware/yaver-physical-kvm/README.md).

## History

Yaver used to be a remote AI coding tool. Much of that code is still in this repository and is being removed.

## License

The core is **FSL-1.1**, which becomes Apache-2.0 after two years; the client SDKs are **Apache-2.0**. See [docs/planning/LICENSING.md](docs/planning/LICENSING.md).
