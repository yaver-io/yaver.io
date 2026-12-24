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

Commands: `wifi_list`, `wifi_join`, `online`, `owner`, `pair`, `hotspot_get`, `hotspot_set`.

A new box accepts any phone in Bluetooth range until it has an owner. The `owner` answer contains `setupKey`; the phone keeps it,
because an owned box accepts only that key or the secret on its label. Without a label the phone cannot prove which box
it found, so the user compares the name on the screen.

## Own Wi-Fi

Off by default. `auto` opens it after 90 seconds without any network. `on` keeps it open; the internet then needs a network cable.

Test: `python3 -m unittest test_yaver_box_setup` (needs `pynacl`).
