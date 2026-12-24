# Yaver Box setup

`yaver_box_setup.py` lets the phone app set up a box over Bluetooth, and runs the box's optional own Wi-Fi.

**Not tried on a real Raspberry Pi yet.** The tests cover everything except the radio itself.

Install on a Raspberry Pi 4 with Raspberry Pi OS Lite 64-bit: `sudo ./install-box.sh ./yaver-agent-linux-arm64`, then restart.
It also runs `../yaver-physical-kvm/install-pi.sh`, so keep both folders together.

## Wiring of the prototype

| Part | Raspberry Pi pin |
|---|---|
| Screen VCC, GND | 1 (3.3 V), 20 |
| Screen DIN, CLK, CS | 19, 23, 24 |
| Screen DC, RST, BL | 22, 13, 12 |
| Lock button | 16 and 25 (ground) |
| Box power button | 5 and 6 |
| Stick cable: box sends (white), box receives (yellow), ground (black) | 7, 29, 9 |
| PC power button, through an opto-isolator | 11 and 14 (ground) |
| HDMI capture card, second network adapter, SIM stick | USB |

Never connect the 5 V wire of the stick cable: the PC already powers the stick.

## Protocol

Service `59415645-0011-…`, write `0012`, notify `0013`. A message is split into frames: `[id][number, 2 bytes][1 = last]` + part.

1. Phone → `{"t":"hello"}`. Box → `{v, name, state: "new"|"owned", pk}`; a box with a QR label adds `deviceId` and `sig`,
   an Ed25519 signature over `yaver-box-setup|<deviceId>|<pk>`.
2. Phone → `{pk, n, b}`: a NaCl box holding `{seq, cmd, args, key}`. `seq` must grow. The answer is `{n, b}`.

Commands: `wifi_list`, `wifi_join`, `online`, `owner`, `pair`, `hotspot_get`, `hotspot_set`,
`network_get`, `network_set {forPc, simForPc}`, `network_check`.

A new box accepts any phone in Bluetooth range until it has an owner. The `owner` answer contains `setupKey`; the phone keeps it,
because an owned box accepts only that key or the secret on its label. Without a label the phone cannot prove which box
it found, so the user compares the name on the screen.

## Own Wi-Fi

Off by default. `auto` opens it after 90 seconds without any network. `on` keeps it open; the internet then needs a network cable.

## Two network ports and a SIM

- Built-in port: home internet in. Second port (USB adapter, Realtek RTL8153 or similar): the PC out.
  A box with one port can use it for the PC when home internet comes by Wi-Fi.
- SIM: a USB stick that acts as a small router (HiLink type), or an Android phone sharing over USB. A stick that
  needs an APN typed on the box is not supported.
- NetworkManager checks every way out each 30 seconds. Order: cable, Wi-Fi, SIM. When one has no internet the next takes
  over, for the box and for the PC, and it goes back by itself.
- The PC gets its address from the box (10.43.0.x) and is behind the box's own NAT. Other devices at home cannot open a
  connection to it, and finding printers by name may not work.
- Before the box hands out addresses it asks whether a router answers on that port. If one does, the cables are swapped
  and the box stays quiet, so it can never disturb the home network.

## Screen and lock button

`yaver_box_screen.py` shows the PC, the way to the internet and whether somebody is connected, on a 2 inch ST7789 screen
(240x320). Pins (BCM): DIN 10, CLK 11, CS 8, DC 25, RST 27, BL 18. The button goes from GPIO23 to ground.

- Short press: the screen goes on or off. It also lights up by itself when somebody connects.
- Hold for 2 seconds: the box is locked. Nobody sees or controls the PC from afar, the owner included, and whoever is
  connected is cut off at once. Hold again to unlock. The lock stays after a power cut.
- The lock is the file `/var/lib/yaver-box-lock/locked`, written only by this root service. Run the agent as an ordinary
  user, so it can read the lock but not remove it (`desktop/agent/box_lock.go`).
- A box without a screen still locks.

Test: `python3 -m unittest` in this folder (needs `pynacl`, and `pillow` for the picture test).
