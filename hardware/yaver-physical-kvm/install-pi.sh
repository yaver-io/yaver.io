#!/usr/bin/env bash
# Factory/DIY provisioning for Raspberry Pi OS Lite 64-bit.
# Usage: sudo ./install-pi.sh ./yaver-agent-linux-arm64
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
[ $# -eq 1 ] || { echo "usage: sudo $0 ./yaver-agent-linux-arm64" >&2; exit 2; }
AGENT="$1"
[ -f "$AGENT" ] || { echo "agent binary not found: $AGENT" >&2; exit 1; }

apt-get update
apt-get install -y --no-install-recommends ca-certificates ffmpeg v4l-utils

if ! id yaver >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/yaver --shell /usr/sbin/nologin yaver
fi
usermod -a -G video,plugdev,dialout,gpio yaver
install -m 0755 "$AGENT" /usr/local/bin/yaver
install -d -o yaver -g yaver -m 0700 /var/lib/yaver/.yaver

# Optional cable to the stick (Raspberry Pi 4): pin 7 = box TX, pin 29 = box RX,
# pin 9 = ground. Never connect the 5 V wire: the PC already powers the stick.
CONFIG=/boot/firmware/config.txt
if [ -f "$CONFIG" ] && ! grep -q '^dtoverlay=uart3' "$CONFIG"; then
  printf '\n# Yaver stick cable\ndtoverlay=uart3\n' >> "$CONFIG"
fi
# Power button between pin 5 and pin 6: shuts the Pi down safely and starts it again.
if [ -f "$CONFIG" ] && ! grep -q '^dtoverlay=gpio-shutdown' "$CONFIG"; then
  printf '\n# Yaver Box power button\ndtoverlay=gpio-shutdown\n' >> "$CONFIG"
fi
# Optional cable to the PC's power button, through an opto-isolator: pin 11 drives
# it, pin 14 is its ground. Low from the first moment, so a starting box never
# presses the button.
if [ -f "$CONFIG" ] && ! grep -q '^gpio=17=' "$CONFIG"; then
  printf '\n# Yaver power cable\ngpio=17=op,dl\n' >> "$CONFIG"
fi
install -d -m 0755 /usr/local/lib/yaver
install -m 0755 /dev/stdin /usr/local/lib/yaver/power-press <<'PRESS'
#!/bin/sh
# Holds the PC's power button for $1 seconds and always lets it go, also when stopped.
case "$1" in 0.5|6.0) ;; *) echo "use 0.5 or 6.0" >&2; exit 2 ;; esac
let_go() { pinctrl set 17 op dl; }
trap 'let_go; exit 1' TERM INT HUP
trap let_go EXIT
pinctrl set 17 op dh || exit 1
sleep "$1" & wait $!
PRESS

install -m 0644 /dev/stdin /etc/udev/rules.d/70-yaver-stick.rules <<'RULE'
SUBSYSTEM=="tty", KERNEL=="ttyAMA3", SYMLINK+="yaver-stick", GROUP="dialout", MODE="0660"
RULE

install -m 0644 /dev/stdin /etc/systemd/system/yaver-physical-kvm.service <<'UNIT'
[Unit]
Description=Yaver Physical KVM agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=yaver
Group=yaver
SupplementaryGroups=video plugdev dialout gpio
Environment=HOME=/var/lib/yaver
ExecStart=/usr/local/bin/yaver serve
# Never leave the PC's power button pressed, whatever happened to the agent.
ExecStopPost=-/usr/bin/pinctrl set 17 op dl
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/yaver

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable yaver-physical-kvm.service

echo "Pi packages, agent, and boot service are installed."
echo "Next: sudo -u yaver HOME=/var/lib/yaver /usr/local/bin/yaver auth --headless"
echo "Then: systemctl start yaver-physical-kvm.service && yaver kvm doctor"
