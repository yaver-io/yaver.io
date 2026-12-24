# Yaver Box setup

`yaver_box_setup.py` lets the phone app set up a box over Bluetooth, and runs the box's optional own Wi-Fi.

**Not tried on a real Raspberry Pi yet.** The tests cover everything except the radio itself.

Install on the box: `apt install python3-nacl python3-dbus network-manager iw`, the `bluezero` Python package,
copy the script to `/usr/local/lib/yaver/`, enable `yaver-box-setup.service`, and start the agent with `YAVER_BOX=1`.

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

Test: `python3 -m unittest test_yaver_box_setup` (needs `pynacl`).
