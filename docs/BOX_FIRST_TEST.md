# Yaver Box: first test on real hardware

**Nothing here has run on a real box yet.** Written 25.12.2026 from the code and the two hardware
READMEs (`hardware/yaver-box/README.md`, `hardware/yaver-physical-kvm/README.md`). When a step does
not behave as written, the step or the code is wrong: write down which one, and what you saw.

There is no ready box image to flash. `scripts/build-pi-image.sh` still builds the old Ubuntu
Pi 5 dev-node image and does not run `install-box.sh`. The box is made by installing on top of
Raspberry Pi OS, as below.

## 1. What you need

- Raspberry Pi 4, SD card, power supply.
- HDMI capture card (USB), HDMI cable from the PC.
- M5Stack AtomS3U stick, flashed with the Yaver stick firmware.
- A phone with the Yaver app that has the box screens (`app/pcs.tsx`, `app/add-box.tsx`).
- Optional: 2 inch ST7789 screen, lock button, opto-isolator cable to the PC's power button,
  second network adapter. Wiring table: `hardware/yaver-box/README.md`.

## 2. Build the box files (on the Mac)

```sh
cd desktop/agent
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" \
  -o ../../dist/yaver-box/yaver-agent-linux-arm64 .
cd ../..
cp -R hardware/yaver-box hardware/yaver-physical-kvm dist/yaver-box/
tar -C dist -czf dist/yaver-box-bundle.tgz yaver-box
```

Stick firmware (needs PlatformIO): `scripts/build-physical-kvm-release.sh`. Result:
`dist/physical-kvm/v<version>/yaver-kvm-atoms3u-<version>.factory.bin`.

## 3. Make the box

### 3a. From the ready image (preferred)

`scripts/build-box-image.sh` (25.12.2026) makes a Raspberry Pi 4 image with the box already
installed: Raspberry Pi OS Lite 64-bit (pinned and checksum-checked), the agent for
linux-arm64, everything `install-box.sh` installs (tesseract-ocr included), the box services
enabled, `YAVER_BOX=1`, Wi-Fi unblocked and Bluetooth on. On first boot it waits for the phone
over Bluetooth; there is no user, password or Wi-Fi to type into Imager. This replaces the note
at the top about "no ready box image": `scripts/build-pi-image.sh` is still the old one, this is
the new one.

1. Build it on the Mac (needs Go, Colima, about 14 GB free on the work disk, about an hour):
   ```sh
   scripts/build-box-image.sh --work-dir /Volumes/<big disk>/box-image
   # optional: --ssh-key ~/.ssh/id_ed25519.pub adds a login "box" with that key only
   ```
   On Linux it runs the same steps directly (with sudo). The result is
   `<work-dir>/out/yaver-box-<version>-rpi4-arm64.img.xz` and its `.sha256`; the script prints the
   flash command at the end.
2. Flash it to the SD card with that command, or with Raspberry Pi Imager: "Use custom", pick the
   `.img.xz`, and choose **No** when Imager offers OS customisation (customisation would add a
   user and a Wi-Fi the box does not need).
3. Put the card in the Pi, plug in the capture card and the stick, power on, and add the box with
   the phone (section 5). Without `--ssh-key` there is no login on the box at all.
4. With `--ssh-key`, check on the Pi after the phone set up Wi-Fi:
   ```sh
   systemctl is-active yaver-physical-kvm yaver-box-setup yaver-box-screen
   systemctl show yaver-physical-kvm -p Environment   # must contain YAVER_BOX=1
   tesseract --version                                # must print a version
   curl -s -m 20 localhost:18080/info                 # must answer
   ```

### 3b. By hand, on top of Raspberry Pi OS

1. Flash **Raspberry Pi OS Lite 64-bit (Bookworm or newer)** to the SD card with Raspberry Pi
   Imager. In its settings turn on SSH and give it your Wi-Fi, so you can reach it the first time.
2. Copy and install:
   ```sh
   scp dist/yaver-box-bundle.tgz <user>@<pi>:
   ssh <user>@<pi>
   tar xzf yaver-box-bundle.tgz && cd yaver-box
   sudo ./yaver-box/install-box.sh ./yaver-agent-linux-arm64
   sudo reboot
   ```
3. After the restart, run the checks of 3a step 4.

## 4. Make the stick

1. Flash the factory file at address `0x0`:
   `esptool.py --chip esp32s3 write_flash 0x0 yaver-kvm-atoms3u-<version>.factory.bin`
2. Plug the stick into the PC. Plug the PC's HDMI into the capture card, the card into the box.
3. Follow "First setup" in `hardware/yaver-physical-kvm/README.md` to pair stick and box, or
   connect the stick cable (pins 7, 29, 9; never the 5 V wire).
4. On the box: `yaver kvm doctor`.

## 5. Test list, with the phone

Mark each line: worked / failed (what you saw) / could not try.

1. **Add the box.** App → Home → "Add a box". The box is found over Bluetooth; its name matches
   the name on the box's screen.
2. **Wi-Fi.** Choose the home Wi-Fi from the list the box shows, type the password. The box
   reports it is online.
3. **See the PC.** Open the PC. Under Start-up choose what "This PC runs" and "Its keyboard".
   Restart the PC and watch: the BIOS / boot menu is visible.
4. **Type.** Tap Control. Send text from "Type or paste, then send". It arrives on the PC. Try the
   Keys and Mouse tabs.
5. **Ctrl+Alt+Del.** Send it from Keys. The PC shows its security screen.
6. **Power.** With the power cable: turn the PC off, then on. Hold (6 seconds) turns a hung PC off.
7. **List programs.** No phone or web screen calls this yet. Ask the box itself, on the box:
   `curl -s -m 95 -X POST -H "Authorization: Bearer <token>" -d '{}' localhost:18080/kvm/processes`.
   It opens a terminal on the PC and reads the list from the picture (up to a minute).
8. **Stop one.** Same way: `POST /kvm/processes/stop` with `{"pid": <pid>}` answers the command it
   would type; add `"sure": true` to type it. Use a harmless program.
9. **Start an AI tool.** "Keep it running" → "Look for tools on the PC" → "Start now" for Claude.
   It starts on the PC.
10. **Keep the PC on.** Switch on "Turn it back on", turn the PC off by hand. The box starts it.
11. **No internet.** Pull the home internet. Use the box's own Wi-Fi (switch it on in the box
    settings first; it is off by default). The phone still sees and controls the PC.
12. **Lock.** Hold the lock button 2 seconds. The phone is cut off at once and cannot reconnect.
    Hold again: it works again. The lock survives pulling the power.
13. **Stick button.** Press it once while control is allowed: input stops at once.

## 6. Known gaps (do not report these as new)

- The picture is not encrypted on the box's own Wi-Fi.
- An Android phone may leave a Wi-Fi that has no internet.
- Frozen-PC detection is not built.
- Program list and stop have no screen on the phone or the web.
- A character the chosen keyboard layout cannot type is refused, not mistyped.
- No sound from the PC.
