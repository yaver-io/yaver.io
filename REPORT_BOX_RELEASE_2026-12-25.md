# Yaver Box release round, 25.12.2026: report (Mac mini)

Handoff: `HANDOFF_BOX_RELEASE_2026-12-25.md`. Started from `main` at 51f8c7f. Every build went through the
mini's job queue, one at a time, with disk checked before each. No GitHub Actions, backend deploy,
website deploy or store review submission. Nothing was uploaded to TestFlight or Play: today's TestFlight
count for `io.yaver.mobile` (the iPhone and Apple TV app record) was read first and stayed at 0 uploads
in 24 h.

## Result per surface

| # | Surface | Version + build | Where it went | Commit | Status |
|---|---|---|---|---|---|
| 1 | Go agent, release binaries (linux arm64, linux amd64, macOS arm64 + amd64, Windows amd64) | cli 1.99.478 | `dist/cli-1.99.478/` in the mini's checkout (file only, not published) | 51f8c7f | Built. macOS binaries **not signed or notarized** (see failures) |
| 2 | Box files (agent linux-arm64 + `hardware/yaver-box` + `hardware/yaver-physical-kvm`), as described in `docs/BOX_FIRST_TEST.md` §2 | agent 1.99.478 | `dist/yaver-box-bundle.tgz`, sha256 `0d66d992cf73be683e5eacf73e034e36a5ba4895fd5fd003774f22b0ce0a497c` | 3ff5a6e6 | Built; box Go tests pass at that commit. Install with §3 of `docs/BOX_FIRST_TEST.md` on Raspberry Pi OS Lite 64-bit |
| 2b | Flashable box image | none | none | n/a | **Gap: no flashable box image exists.** `scripts/build-pi-image.sh` still builds the old Ubuntu Pi 5 dev-node image and never runs `install-box.sh` (which needs Raspberry Pi OS + NetworkManager). No new image builder was written in this round |
| 3 | Stick firmware (AtomS3U) | 0.1.2 | `dist/physical-kvm/v0.1.2/yaver-kvm-atoms3u-0.1.2.factory.bin` (sha256 `ada6b2ae…ed27e74`), `.ota.bin` (sha256 `808d15d0…fbad635`), plus `checksums.txt`, enclosure STLs, agent | 51f8c7f | Built only. No GitHub release, no upload to a device. Flash by hand: `esptool.py --chip esp32s3 write_flash 0x0 yaver-kvm-atoms3u-0.1.2.factory.bin` |
| 4a | Phone app iOS | mobile 1.18.191 | not built | n/a | **Skipped**: no signing on this Mac (see failures) |
| 4b | Phone app Android | mobile 1.18.191 | not built | n/a | **Skipped**: no upload keystore, no Play key on this Mac |
| 5 | Apple TV | n/a | simulator build only, not uploaded | 3ff5a6e6 | First real compile of `PCLiveView.swift` + `BoxLiveClient.swift`: **BUILD SUCCEEDED** (tvOS simulator, Debug, no signing), no source change needed. The tracked `YaverTV.xcodeproj` did not list the two files; regenerated with xcodegen and committed. Archive/upload **skipped**: same signing gap as iOS |
| 6a | Desktop app macOS | gui 0.1.20 | not built | n/a | **Skipped** (see failures) |
| 6b | Desktop app Windows MSIX | gui 0.1.20 | not built | n/a | **Skipped** (see failures) |
| 7 | Android TV, watch, car, headset | n/a | not built | n/a | **Skipped**: no signing material for any store lane, and they have no box screens |

## Failed or skipped steps, with the reason

1. **Agent macOS binaries unsigned.** `scripts/build-cli-native.sh` built all five targets, then stopped
   because there is no `Developer ID Application` identity on this Mac (no `yaver-ci.keychain-db`, nothing in
   `login.keychain-db`). The script never got to `gh release`/npm; nothing was published. Linux and Windows
   binaries do not need it. To sign: put the Developer ID identity in a Yaver keychain on the mini and rerun.
2. **No flashable box image** (above). The deliverable is the bundle + install-on-Raspberry-Pi-OS steps.
3. **iOS TestFlight skipped.** This Mac has no Yaver signing setup: no `~/.appstoreconnect/yaver.env`, no
   `yaver-ci.keychain-db`, no `~/.yaver/local-secrets.env`, no `yaver` CLI or vault. The App Store Connect API key
   is on the Mac, but `login.keychain-db` is locked in this headless session ("User interaction is not allowed")
   with no password stored. The keychain search list currently holds only another project's temporary release
   keychain. An archive would need Xcode to create or use a development certificate in an unlocked keychain.
   Creating new certificates on the Apple team and changing the shared keychain search list were not done
   without the owner's say. Fix: provision a Yaver-owned signing keychain on the mini
   (`YAVER_SIGNING_KEYCHAIN` + password in `~/.yaver/local-secrets.env`, 0600) or `~/.appstoreconnect/yaver.env`
   plus a login-keychain password, then run `./deploy/deploy.sh ios`.
4. **Android Play internal skipped.** `mobile/android/keystore.properties`, `keys/yaver-upload.keystore` and
   `keys/google-play-service-account.json` do not exist on this Mac, so a signed AAB cannot be built or uploaded.
5. **Apple TV upload skipped**: same signing gap as point 3 (`deploy-tvos.sh --upload` signs automatically). The
   code compiles.
6. **Desktop macOS skipped.** The repo's release lane (`./deploy/deploy.sh desktop`) pushes a `gui/v*` tag,
   and `release-gui.yml` builds from that tag in GitHub Actions. That is not allowed in this round. A local
   signed build also needs the missing Developer ID identity (point 1).
7. **Windows MSIX skipped.** This round was limited to the yaver.io repo on this Mac. There is no Yaver MSIX
   lane on this Mac, and `desktop-windows` (`scripts/build-windows-store.sh`) needs a Windows host.
8. **Other surfaces skipped**: every store lane needs the signing material from points 3–4.
9. **Not tested on hardware**: nothing in this round has run on a real box, stick, phone or Apple TV.

## Notes

- Commits this round: `3ff5a6e6` (tvOS project file), plus this report.
- `main` moved during the round (relay/backend/box commits up to 876b16fa). The box bundle was rebuilt at
  3ff5a6e6 so it carries the newer box code. The CLI binaries and stick firmware are from 51f8c7f. After the report was first written, another session
  pushed b549d161 "Stick 0.1.3", so the 0.1.2 firmware built here is no longer the newest source.
- Another session queued `yaver-box-image` / `yaver-native-compiles` / `yaver-native-stick-fw` jobs on the mini
  during this round; they are not part of this report.
- PlatformIO was installed for the firmware build in a venv on the mini's external volume, not in the repo.
  The firmware's `.pio` build dir and the tvOS DerivedData were removed after their builds.
