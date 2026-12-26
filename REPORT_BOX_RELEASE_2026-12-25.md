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

## Signing readiness, 26.12

- `~/.appstoreconnect/yaver.env` (mode 600) written with the four Apple lines from the old setup; the key file it names exists.
  The App Store Connect API answered; no certificate or profile was revoked or deleted.
- New keychain `yaver-ci` with a random password, kept only in `~/.yaver/local-secrets.env` (mode 600) under the names
  CLAUDE.md gives. One new **Apple Development** certificate was created through the API and imported, plus Apple's
  WWDR G3 intermediate (its sha256 checked against apple.com). No Distribution certificate was created; export uses
  cloud-managed signing through the API key. Signing is by SHA-1 because a Talos keychain holds an identity with the same name.
- Keychain search list: every build ran inside a wrapper that saved the list and default keychain and put them back on exit.
  One mishap during the first probe: a zsh quoting slip set the list to a single wrong entry for a moment; it was restored
  by hand at once to the original two keychains. At the end of the session the list is the original one again, checked.
- Proof: the codesign probe passed (team id matches). The iOS proof archive (c97f6c6f) failed on a watch compile error,
  fixed in d096e1e0; it was never uploaded. Apple TV was not reached.
- Android (step E): only a debug keystore was found on this Mac. No `yaver-upload` keystore and no Play service-account file.
- Commits of this round: 0e5a3f20 (Info.plist permission texts from app.json), d096e1e0 (watch target compiles PcPower.swift),
  e7587aab (restore `apple/PlainSSH`: the iPhone project builds it as a local package; the cleanup must keep it while the
  phone app exists).

## Final state, 26.12 ~16:15

The owner stopped all Yaver work ("yaver focus is talos", "stop yaver"). Nothing was uploaded to TestFlight in this round.

| App | State |
|---|---|
| iPhone (with embedded Watch) | not uploaded: job cancelled during pod install (the build disk had stalled); last attempt at e7587aab |
| Apple TV | not started |
| Apple Watch | ships inside the iPhone archive; not uploaded |
| visionOS | not started |
| macOS (Mac App Store lane) | not started |
| Android | skipped by the owner |

Build output on the external disk (iOS DerivedData, the never-uploaded proof archive, the build worktree with Pods) is
deleted by a background cleaner once that disk responds again. Kept: signing key file, `yaver-ci` keychain and its secrets
file, this report. The release session no longer touches mobile/, tvos/, watch/ or visionos/.

stopped: owner stopped Yaver work on 26.12 (Talos first); no uploads made
