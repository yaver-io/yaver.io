# Yaver Box release round, 25.12.2026 (handoff to the mini)

Owner's order (25.12): build and release every Yaver surface from the mini, make the box software
ready to flash, so he can test with real hardware. No GitHub Actions for builds or deploys.

## Source

- Branch `box-keep-ai-offline` = pull request 20 on top of `main`. `main` refuses unsigned commits; if the
  pull request is still open, build from the branch head and write the commit in the report.
- Website is already deployed from kivanc-legacy (Cloudflare, wrangler). Do not redeploy it.
- Backend (Convex): no backend file changed in this round. Do not deploy it.

## Build, in this order, one job at a time

1. **Go agent** (`desktop/agent`): `go build ./...` and the box tests
   (`go test -run 'TestAI|TestKeepUp|TestBox|TestEveryRecipe|TestGuests|TestRecipe|TestProcessList|TestPower' .`),
   then release binaries for linux arm64 (the box), linux amd64, macOS, Windows with the repo's own script.
2. **Box image**: `scripts/build-pi-image.sh` + `hardware/yaver-box/install-box.sh`. The image must contain
   `tesseract-ocr` (the box reads the PC's process list and the AI tool list from the picture) and start the
   agent with `YAVER_BOX=1`. If the script does not install it, add it and commit. Result: an image file and
   the exact flash command.
3. **Stick firmware**: `scripts/build-physical-kvm-release.sh` (`hardware/yaver-physical-kvm`). Build only;
   never upload to a device.
4. **Phone app**: iOS to TestFlight, Android to the Play internal track (repo scripts
   `deploy-testflight.sh`, `deploy-playstore.sh`). New in this round: `app/pc-keep.tsx`, offline boxes in
   `app/pcs.tsx` / `app/pc-rescue.tsx`.
5. **Apple TV** (`deploy-tvos.sh`): new live PC view (`tvos/YaverTV/Views/PCLiveView.swift`). First real
   compile of that code: fix compile errors, commit, then build.
6. **Desktop app**: macOS build, then Windows MSIX (never on Ahmet's PC; use the usual MSIX host).
7. Other surfaces (Android TV, watch, car, headset): build only if they compile unchanged; they have no box
   screens yet. Do not write new screens in this round.

## Rules

- Apple signing lanes run over SSH in `tmux -L apple`.
- Check free disk before each build (7 GB free on 25.12 01:40) and clean each job's scratch after it.
- Never deploy to check something. One release per surface.
- Do not change colours or texts. Phone app look stays white + light gray (owner 25.12).

## Not tested anywhere yet

Nothing in this round has run on a real box, phone or Apple TV. Known gaps: picture is not encrypted on the
box's own Wi-Fi; Android may route around a Wi-Fi without internet; hotspot default is off; frozen-PC
detection is not built.

## Report

One list: surface, version + build number, where it went (TestFlight / Play internal / file path), commit,
and every step that failed or was skipped with the reason.
