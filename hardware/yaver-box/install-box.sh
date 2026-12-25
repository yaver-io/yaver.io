#!/usr/bin/env bash
# Turns a Raspberry Pi 4 with Raspberry Pi OS Lite 64-bit into a Yaver Box:
# the agent, setup from the phone over Bluetooth, the network ports, the screen
# and the lock button. Safe to run again, for example with a newer agent.
# Usage: sudo ./install-box.sh ./yaver-agent-linux-arm64
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
[ $# -eq 1 ] && [ -f "$1" ] || { echo "usage: sudo $0 ./yaver-agent-linux-arm64" >&2; exit 2; }
[ "$(uname -m)" = aarch64 ] || { echo "this needs the 64-bit Raspberry Pi OS" >&2; exit 1; }
command -v nmcli >/dev/null || { echo "this needs a Raspberry Pi OS with NetworkManager (Bookworm or newer)" >&2; exit 1; }

"$HERE/../yaver-physical-kvm/install-pi.sh" "$1"

apt-get install -y --no-install-recommends bluez network-manager dnsmasq-base iw iproute2 iputils-ping \
  python3-nacl python3-dbus python3-gi python3-pip python3-spidev python3-gpiozero python3-lgpio python3-pil \
  fonts-dejavu-core tesseract-ocr tesseract-ocr-eng
# tesseract: the box reads the PC's program list and AI tool list from the picture
# (desktop/agent/box_recipes.go). Without it those answer KVM_READ_UNAVAILABLE.
# Not in Raspberry Pi OS. What it needs came from apt above.
pip3 install --quiet --break-system-packages --no-deps bluezero==0.9.1

CONFIG=/boot/firmware/config.txt
if [ -f "$CONFIG" ] && ! grep -q '^dtparam=spi=on' "$CONFIG"; then
  printf '\n# Yaver Box screen\ndtparam=spi=on\n' >> "$CONFIG"
fi

install -m 0644 "$HERE/yaver_box_setup.py" "$HERE/yaver_box_screen.py" /usr/local/lib/yaver/
install -m 0644 "$HERE/yaver-box-setup.service" "$HERE/yaver-box-screen.service" /etc/systemd/system/
install -d -m 0755 /etc/systemd/system/yaver-physical-kvm.service.d
printf '[Service]\nEnvironment=YAVER_BOX=1\n' > /etc/systemd/system/yaver-physical-kvm.service.d/box.conf

systemctl daemon-reload
systemctl enable yaver-box-setup.service yaver-box-screen.service

echo
echo "The Yaver Box is installed. Restart it now: sudo reboot"
echo "Then open the Yaver app and add the box. Its name is on the box's screen."
