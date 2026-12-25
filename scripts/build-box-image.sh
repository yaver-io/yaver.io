#!/usr/bin/env bash
# Builds a flashable Yaver Box image: Raspberry Pi OS Lite 64-bit for a
# Raspberry Pi 4 with the box already installed by hardware/yaver-box/install-box.sh
# (agent, ffmpeg, tesseract, Bluetooth setup, the box's screen, YAVER_BOX=1).
# The first start is ready for the phone app's "Add a box" over Bluetooth.
#
# Runs on Linux (as a user with sudo) or on macOS. On macOS the Linux part runs
# in its own Colima virtual machine (aarch64, so the Pi's programs run natively),
# which this script starts and stops again. Nothing is flashed: the script prints
# the command and stops.
#
# Usage:
#   scripts/build-box-image.sh [--work-dir DIR] [--agent FILE] [--ssh-key FILE] [--keep-vm]
#
#   --work-dir DIR  where the download, the virtual machine and the image go
#                   (default .tmp-box-image in the repo). Needs 14 GB free.
#   --agent FILE    a linux-arm64 agent already built; default: build it here.
#   --ssh-key FILE  a public key. Adds a login "box" with this key only and turns
#                   SSH on, for the first hardware test. Without it the box has no
#                   login and SSH stays off.
#   --keep-vm       do not delete the Colima machine afterwards (macOS).
set -euo pipefail

# ---- The base image. Pinned: change all three lines together, after checking
# the new image's .sha256 file on downloads.raspberrypi.com.
BASE_NAME="2026-12-15-raspios-trixie-arm64-lite.img.xz"
BASE_URL="https://downloads.raspberrypi.com/raspios_lite_arm64/images/raspios_lite_arm64-2026-12-15/$BASE_NAME"
BASE_SHA256="107690e9e57e67155638acf13567e05989c745353bba161eeb3b6bf930388426"

GROW_MB=2048        # room for ffmpeg, tesseract and the agent
NEED_FREE_GB=14     # download 0.6 + image 5 + compressed copy 1.5 + VM disk
COLIMA_PROFILE="yaver-box-image"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$ROOT/.tmp-box-image"
AGENT=""
SSH_KEY=""
KEEP_VM=0
INSIDE=0

die() { echo "build-box-image: $*" >&2; exit 1; }
# Every long step has a time limit; macOS has no timeout(1) of its own.
tmo() {
  if command -v timeout >/dev/null; then timeout "$@"
  elif command -v gtimeout >/dev/null; then gtimeout "$@"
  else local s="$1"; shift; perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$s" "$@"; fi
}
say() { echo "== $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --work-dir) WORK="${2:?}"; shift 2 ;;
    --agent) AGENT="${2:?}"; shift 2 ;;
    --ssh-key) SSH_KEY="${2:?}"; shift 2 ;;
    --keep-vm) KEEP_VM=1; shift ;;
    --inside) INSIDE=1; WORK="${2:?}"; shift 2 ;;  # internal: the Linux part
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# =====================================================================
# Linux part: runs as root on a Linux machine (or in the Colima VM).
# Reads $WORK/stage, writes $WORK/out.
# =====================================================================
inside() {
  [ "$(id -u)" -eq 0 ] || die "the Linux part needs root"
  local stage="$WORK/stage" out="$WORK/out"
  local base="$WORK/cache/$BASE_NAME"
  [ -f "$stage/yaver-agent-linux-arm64" ] || die "no agent in $stage"
  [ -f "$base" ] || die "no base image at $base"

  local tools=(xz sfdisk losetup e2fsck resize2fs mount umount chroot truncate)
  local missing=() t
  for t in "${tools[@]}"; do command -v "$t" >/dev/null || missing+=("$t"); done
  if [ ${#missing[@]} -gt 0 ] && command -v apt-get >/dev/null; then
    say "installing build tools: ${missing[*]}"
    timeout 600 apt-get -qq -o Acquire::http::Timeout=30 update
    DEBIAN_FRONTEND=noninteractive timeout 900 apt-get -qq -o Acquire::http::Timeout=30 install -y xz-utils fdisk e2fsprogs mount coreutils util-linux >/dev/null
  fi
  for t in "${tools[@]}"; do command -v "$t" >/dev/null || die "missing tool on the build machine: $t"; done
  if [ "$(uname -m)" != aarch64 ] && [ ! -e /proc/sys/fs/binfmt_misc/qemu-aarch64 ]; then
    die "this machine is $(uname -m): install qemu-user-static and binfmt-support to run the Pi's programs"
  fi

  # Raw image on the machine's own disk, not on a shared folder: a loop device
  # on a shared folder is slow and not always possible.
  local build=/var/tmp/yaver-box-image
  local img="$build/box.img" mnt="$build/root" loop=""
  rm -rf "$build"; mkdir -p "$build" "$mnt" "$out"
  cleanup() {
    set +e
    for m in "$mnt/boot/firmware" "$mnt/dev/pts" "$mnt/dev" "$mnt/proc" "$mnt/sys" "$mnt"; do
      mountpoint -q "$m" && umount -l "$m"
    done
    [ -n "$loop" ] && losetup -d "$loop" 2>/dev/null
  }
  trap cleanup EXIT

  say "unpacking $BASE_NAME"
  xz -dc "$base" > "$img"
  truncate -s "+${GROW_MB}M" "$img"
  echo ", +" | sfdisk --quiet --no-reread -N 2 "$img"
  loop="$(losetup --find --show --partscan "$img")"
  local tries=0
  while [ ! -b "${loop}p2" ] && [ $tries -lt 20 ]; do sleep 0.5; tries=$((tries + 1)); done
  [ -b "${loop}p2" ] || die "the image's partitions did not appear (${loop}p1, ${loop}p2)"
  e2fsck -fy "${loop}p2" >/dev/null || [ $? -le 1 ] || die "file system check failed"
  resize2fs "${loop}p2" >/dev/null

  mount "${loop}p2" "$mnt"
  mount "${loop}p1" "$mnt/boot/firmware"
  mount --bind /dev "$mnt/dev"; mount --bind /dev/pts "$mnt/dev/pts"
  mount -t proc proc "$mnt/proc"; mount -t sysfs sys "$mnt/sys"

  # Network for apt in the chroot; no service may start while installing.
  cp /etc/resolv.conf "$mnt/etc/resolv.conf.build"
  [ -e "$mnt/etc/resolv.conf" ] || [ -L "$mnt/etc/resolv.conf" ] && mv "$mnt/etc/resolv.conf" "$mnt/etc/resolv.conf.image"
  cp "$mnt/etc/resolv.conf.build" "$mnt/etc/resolv.conf"
  printf '#!/bin/sh\nexit 101\n' > "$mnt/usr/sbin/policy-rc.d"; chmod 0755 "$mnt/usr/sbin/policy-rc.d"
  printf 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "3";\n' > "$mnt/etc/apt/apt.conf.d/99yaver-build"

  rm -rf "$mnt/tmp/yaver-box"; cp -R "$stage" "$mnt/tmp/yaver-box"

  say "installing the box (install-box.sh) in the image"
  timeout 3600 chroot "$mnt" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 \
    DEBIAN_FRONTEND=noninteractive PIP_DEFAULT_TIMEOUT=30 \
    /bin/bash /tmp/yaver-box/yaver-box/install-box.sh /tmp/yaver-box/yaver-agent-linux-arm64

  say "first start settings"
  # The box has no screen user: no first-start question for a user name.
  chroot "$mnt" systemctl mask userconfig.service >/dev/null 2>&1 || true
  echo yaver-box > "$mnt/etc/hostname"
  if grep -q '^127\.0\.1\.1' "$mnt/etc/hosts"; then
    sed -i 's/^127\.0\.1\.1.*/127.0.1.1\tyaver-box/' "$mnt/etc/hosts"
  else
    printf '127.0.1.1\tyaver-box\n' >> "$mnt/etc/hosts"
  fi
  # Raspberry Pi OS keeps Wi-Fi switched off until a country is chosen. The
  # phone sends the country with the Wi-Fi password; until then the radio runs
  # with the world-wide rules, so the box can list networks for the phone.
  cat > "$mnt/etc/systemd/system/yaver-box-wifi-on.service" <<'UNIT'
[Unit]
Description=Yaver Box: Wi-Fi radio on for setup
Before=yaver-box-setup.service NetworkManager.service

[Service]
Type=oneshot
ExecStart=-/usr/sbin/rfkill unblock wifi

[Install]
WantedBy=multi-user.target
UNIT
  chroot "$mnt" systemctl enable yaver-box-wifi-on.service >/dev/null
  chroot "$mnt" systemctl enable bluetooth.service NetworkManager.service >/dev/null 2>&1 || true

  if [ -f "$stage/ssh-key.pub" ]; then
    say "login \"box\" with the given key, SSH on"
    chroot "$mnt" id box >/dev/null 2>&1 || chroot "$mnt" useradd --create-home --shell /bin/bash --groups sudo box
    chroot "$mnt" passwd --lock box >/dev/null
    install -d -m 0700 "$mnt/home/box/.ssh"
    install -m 0600 "$stage/ssh-key.pub" "$mnt/home/box/.ssh/authorized_keys"
    chroot "$mnt" chown -R box:box /home/box/.ssh
    printf 'box ALL=(ALL) NOPASSWD: ALL\n' > "$mnt/etc/sudoers.d/010-yaver-box"; chmod 0440 "$mnt/etc/sudoers.d/010-yaver-box"
    install -d "$mnt/etc/ssh/sshd_config.d"
    printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' > "$mnt/etc/ssh/sshd_config.d/10-yaver-box.conf"
    cat > "$mnt/etc/systemd/system/yaver-box-ssh-keys.service" <<'UNIT'
[Unit]
Description=Yaver Box: this box's own SSH host keys
Before=ssh.service

[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A

[Install]
WantedBy=multi-user.target
UNIT
    chroot "$mnt" systemctl enable yaver-box-ssh-keys.service ssh.service >/dev/null
  else
    chroot "$mnt" systemctl disable ssh.service >/dev/null 2>&1 || true
  fi
  # No host key may ship in an image that many boxes share.
  rm -f "$mnt"/etc/ssh/ssh_host_*

  say "checking the image"
  local fail=0 unit
  for unit in yaver-physical-kvm yaver-box-setup yaver-box-screen yaver-box-wifi-on bluetooth NetworkManager; do
    if chroot "$mnt" systemctl is-enabled "$unit.service" >/dev/null 2>&1; then echo "   enabled: $unit"
    else echo "   NOT enabled: $unit"; fail=1; fi
  done
  if grep -qx 'Environment=YAVER_BOX=1' "$mnt/etc/systemd/system/yaver-physical-kvm.service.d/box.conf"; then echo "   YAVER_BOX=1: yes"
  else echo "   YAVER_BOX=1: MISSING"; fail=1; fi
  if chroot "$mnt" tesseract --version >/dev/null 2>&1; then echo "   tesseract: $(chroot "$mnt" tesseract --version 2>&1 | head -1)"
  else echo "   tesseract: MISSING"; fail=1; fi
  for t in ffmpeg nmcli python3; do
    chroot "$mnt" sh -c "command -v $t" >/dev/null || { echo "   $t: MISSING"; fail=1; }
  done
  chroot "$mnt" python3 -c 'import bluezero, nacl, dbus' 2>/dev/null || { echo "   python modules for Bluetooth setup: MISSING"; fail=1; }
  [ -x "$mnt/usr/local/bin/yaver" ] || { echo "   agent: MISSING"; fail=1; }
  echo "   boot line: $(cat "$mnt/boot/firmware/cmdline.txt")"

  # Leave the image as it ships: its own resolver file, services allowed, no build files.
  rm -f "$mnt/usr/sbin/policy-rc.d" "$mnt/etc/apt/apt.conf.d/99yaver-build" "$mnt/etc/resolv.conf"
  [ -e "$mnt/etc/resolv.conf.image" ] || [ -L "$mnt/etc/resolv.conf.image" ] && mv "$mnt/etc/resolv.conf.image" "$mnt/etc/resolv.conf"
  rm -f "$mnt/etc/resolv.conf.build"
  rm -rf "$mnt/tmp/yaver-box" "$mnt/root/.cache"
  chroot "$mnt" apt-get clean
  [ $fail -eq 0 ] || die "the image check failed (see above); no image was written"

  cleanup; loop=""
  trap - EXIT
  local name; name="yaver-box-$(cat "$stage/version")-rpi4-arm64.img.xz"
  say "compressing to $out/$name"
  rm -f "$out/$name" "$out/$name.sha256"
  xz -T0 -6 -c "$img" > "$out/$name.part" && mv "$out/$name.part" "$out/$name"
  (cd "$out" && sha256sum "$name" > "$name.sha256")
  rm -rf "$build"
}

if [ $INSIDE -eq 1 ]; then inside; exit 0; fi

# =====================================================================
# Host part (macOS or Linux): checks, download, agent, stage, then the
# Linux part.
# =====================================================================
mkdir -p "$WORK/cache" "$WORK/out"
WORK="$(cd "$WORK" && pwd)"

free_gb=$(( $(df -Pk "$WORK" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
[ "$free_gb" -ge "$NEED_FREE_GB" ] || die "only ${free_gb} GB free in $WORK; this needs ${NEED_FREE_GB} GB. Use --work-dir on a disk with more room."
say "work dir $WORK (${free_gb} GB free)"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }

base="$WORK/cache/$BASE_NAME"
if [ -f "$base" ] && [ "$(sha256 "$base")" = "$BASE_SHA256" ]; then
  say "base image already here and checked"
else
  say "downloading $BASE_NAME (about 550 MB)"
  rm -f "$base" "$base.part"
  curl --fail --location --connect-timeout 20 --max-time 3600 --speed-limit 50000 --speed-time 60 \
    --retry 2 -o "$base.part" "$BASE_URL"
  got="$(sha256 "$base.part")"
  if [ "$got" != "$BASE_SHA256" ]; then rm -f "$base.part"; die "base image checksum is $got, expected $BASE_SHA256; deleted it"; fi
  mv "$base.part" "$base"
fi

stage="$WORK/stage"
rm -rf "$stage"; mkdir -p "$stage"
if [ -n "$AGENT" ]; then
  [ -f "$AGENT" ] || die "no agent at $AGENT"
  cp "$AGENT" "$stage/yaver-agent-linux-arm64"
else
  command -v go >/dev/null || die "go is needed to build the agent (or pass --agent)"
  say "building the agent for linux arm64"
  (cd "$ROOT/desktop/agent" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 tmo 1800 \
    go build -trimpath -ldflags="-s -w" -o "$stage/yaver-agent-linux-arm64" .)
fi
if command -v file >/dev/null; then
  file "$stage/yaver-agent-linux-arm64" | grep -q 'ELF 64-bit.*aarch64' || die "the agent is not a linux arm64 program: $(file -b "$stage/yaver-agent-linux-arm64")"
fi
chmod 0755 "$stage/yaver-agent-linux-arm64"
cp -R "$ROOT/hardware/yaver-box" "$ROOT/hardware/yaver-physical-kvm" "$stage/"
rm -rf "$stage/yaver-physical-kvm/firmware/.pio" "$stage/yaver-box/__pycache__"
if [ -n "$SSH_KEY" ]; then
  [ -f "$SSH_KEY" ] || die "no key at $SSH_KEY"
  grep -q '^ssh-' "$SSH_KEY" || grep -q '^ecdsa-' "$SSH_KEY" || die "$SSH_KEY does not look like a public key"
  cp "$SSH_KEY" "$stage/ssh-key.pub"
fi
# Date + commit: the repo's tags belong to other products (web-v…), so describe would mislabel the box.
ver="$(date +%Y%m%d)-$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo local)"
echo "${ver//\//-}" > "$stage/version"
cp "$0" "$stage/build-box-image.sh"

case "$(uname -s)" in
  Linux)
    say "Linux part (sudo)"
    sudo bash "$stage/build-box-image.sh" --inside "$WORK"
    ;;
  Darwin)
    command -v colima >/dev/null || die "on macOS this needs Colima (brew install colima docker), or run it on a Linux machine"
    # Its own Colima home and Lima home, so no other Colima machine on this Mac is
    # touched (a ~/.colima link elsewhere is not followed).
    export COLIMA_HOME="$WORK/colima" LIMA_HOME="$WORK/colima/_lima"
    say "starting the Colima machine $COLIMA_PROFILE (aarch64, 2 CPU, 2 GB)"
    tmo 900 colima start "$COLIMA_PROFILE" --arch aarch64 --cpu 2 --memory 2 --disk 20 \
      --mount "$WORK/cache:w" --mount "$WORK/stage:w" --mount "$WORK/out:w" >/dev/null
    # Stopping the machine signals the process group that started its ssh link,
    # which is this script: run the stop in a new group and ignore TERM meanwhile,
    # or the script dies (exit 143) and the machine keeps running.
    own_group() { perl -e 'setpgrp(0,0); exec @ARGV' "$@"; }
    stop_vm() {
      trap '' TERM
      own_group colima stop "$COLIMA_PROFILE" >/dev/null 2>&1 || true
      [ $KEEP_VM -eq 1 ] || own_group colima delete -f "$COLIMA_PROFILE" >/dev/null 2>&1 || true
    }
    trap stop_vm EXIT
    tmo 11000 colima ssh -p "$COLIMA_PROFILE" -- sudo timeout 10800 bash "$stage/build-box-image.sh" --inside "$WORK"
    ;;
  *) die "unsupported system $(uname -s)" ;;
esac
rm -rf "$stage"

img="$(ls -t "$WORK"/out/yaver-box-*-rpi4-arm64.img.xz 2>/dev/null | head -1)"
[ -n "$img" ] || die "no image was written"
cat <<EOF

The box image is ready (not flashed):
  $img
  sha256: $(cut -d' ' -f1 "$img.sha256")

Flash it to the SD card (this erases the card). Find the card first and be sure:
  macOS:  diskutil list                      # the card, e.g. /dev/disk4
          diskutil unmountDisk /dev/diskN
          xz -dc "$img" | sudo dd of=/dev/rdiskN bs=4m && sync
  Linux:  lsblk                              # the card, e.g. /dev/sdb
          xz -dc "$img" | sudo dd of=/dev/sdX bs=4M conv=fsync status=progress
  Or Raspberry Pi Imager: "Use custom", pick this file, and choose "No" for OS customisation.

Then put the card in the Raspberry Pi 4 and power it. After about two minutes
the box is ready: open the Yaver app and "Add a box" (Bluetooth).
EOF
