// AddBoxView.swift — reach a Yaver box by its address on this network.
//
// Lives in the SHARED client layer, not in tvos/YaverTV/Views/, because it is
// the only thing in the entire repo that calls store.addBox(). While it sat
// inside DashboardView.swift — a tvOS-only view file that visionOS does not
// compile — the Vision Pro app had a "No machine selected" screen with no way
// to add a machine. Its empty state told the user to "pick a box in the Yaver
// phone app — it syncs here", which was false: boxes live in
// @AppStorage("yaver.tv.boxes"), a per-app-container UserDefaults on a
// different physical device. Nothing syncs. A fresh install could never reach
// the dashboard.
//
// Keep this file platform-neutral (plain SwiftUI + YaverStore) so both the TV
// and the headset can present it. See visionos/project.yml, which pulls it in
// by path alongside the rest of the shared layer.

import SwiftUI

struct AddBoxView: View {
    @EnvironmentObject var store: YaverStore
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var host = ""

    // A box is added with the phone app (Bluetooth). This is only the way in
    // for a box the account list cannot show, on the same network as this
    // device. There is no wake field: Apple surfaces cannot wake anything
    // (BoxTarget.wakeable is always false), and the PC is turned on from the
    // PC's screen, through its box.
    var body: some View {
        VStack(spacing: 24) {
            Text("Type the box's address").font(.system(size: 34, weight: .bold))
            TextField("Name (e.g. Office PC)", text: $name)
            TextField("Box address on this network (e.g. 192.168.1.20)", text: $host)
            Button("Save") {
                let trimmed = host.trimmingCharacters(in: .whitespaces)
                guard !trimmed.isEmpty else { return }
                let box = BoxTarget(id: trimmed, name: name.isEmpty ? trimmed : name, host: trimmed)
                store.addBox(box)
                store.select(box)
                dismiss()
            }
            .disabled(host.trimmingCharacters(in: .whitespaces).isEmpty)
            Button("Cancel", role: .cancel) { dismiss() }
        }
        .padding(64)
        .frame(maxWidth: 900)
    }
}
