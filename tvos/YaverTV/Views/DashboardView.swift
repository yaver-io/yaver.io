// DashboardView.swift — the TV's home for the box product (25.12.2026).
//
// Yaver is a box next to a PC. The TV does three things with it, nothing else:
//
//   1. Your PCs   — the account's boxes (MachinePickerView). With no PC chosen
//                   yet this list IS the home screen.
//   2. The screen — the PC's live picture; the remote is its arrows, Enter and
//                   Esc (PCLiveView).
//   3. Power      — turn on, turn off, restart, each only after a yes
//                   (PCPowerPanel).
//
// Chat, Vibing, Studio, SSH, Storage and Settings of the old coding product are
// out of the navigation. Their code stays (TasksView, VibingView, TVStudioView,
// TVSSHView, SharedStorageView, TVSettingsView) until the old product is
// removed in its own change.
//
// Words on screen: "PC", "box", "screen", "keys". The profile menu keeps the
// account action (Sign out).

import SwiftUI

struct DashboardView: View {
    @EnvironmentObject var store: YaverStore
    @StateObject private var lifecycle = BoxLifecycle()

    var body: some View {
        Group {
            if store.selectedBox == nil && !store.autoConnecting {
                // No PC chosen: the list of PCs is the home screen.
                MachinePickerView(isHome: true)
            } else {
                pcHome
            }
        }
        // On launch, reconnect to the PC used last time and say which one.
        .onAppear { store.autoConnectOnLaunch() }
    }

    private var pcHome: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    header
                    if store.selectedBox == nil {
                        autoConnectPanel
                    } else {
                        selectedMachinePanel
                        notAnsweringPanel
                        ShowPCButton()
                        PCPowerPanel()
                    }
                }
                .padding(56)
            }
            .task(id: store.selectedBox?.id) {
                await store.refreshSelectedRelaySettings()
                guard let box = store.selectedBox else { return }
                lifecycle.refreshReachability(box)
                // If the box does not answer on the address we have, look up a
                // fresh one once and check again. The task id is the box id,
                // which a new address does not change, so this cannot loop.
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if lifecycle.reachable == false {
                    await store.healReachability()
                    if let healed = store.selectedBox, healed.host != box.host {
                        lifecycle.refreshReachability(healed)
                    }
                }
            }
        }
    }

    // Shown when the box does not answer. A box that answers shows nothing here.
    @ViewBuilder private var notAnsweringPanel: some View {
        if let blocked = lifecycle.clientBlocked {
            // This Apple TV refused the connection itself; the box may be fine.
            // No button: nothing on the box can fix a refusal on this device.
            VStack(alignment: .leading, spacing: 16) {
                Label("This Apple TV blocked the connection", systemImage: "hand.raised.fill")
                    .font(.system(size: 28, weight: .bold))
                    .foregroundStyle(.orange)
                Text(blocked)
                    .font(.system(size: 19)).foregroundStyle(.secondary)
                    .frame(maxWidth: 820, alignment: .leading)
            }
            .padding(28)
            .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 20))
        } else if lifecycle.reachable == false, let box = store.selectedBox {
            VStack(alignment: .leading, spacing: 12) {
                Label("The box is not answering", systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 28, weight: .bold))
                    .foregroundStyle(.orange)
                Text("\(box.name) does not answer. Check the box's power and its internet. The PC itself may still be on.")
                    .font(.system(size: 19)).foregroundStyle(.secondary)
                    .frame(maxWidth: 820, alignment: .leading)
            }
            .padding(28)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 20))
        }
    }

    /// Brand on the left, the profile menu on the right.
    private var header: some View {
        HStack(alignment: .center, spacing: 18) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Yaver").font(.system(size: 48, weight: .heavy))
                Text(store.selectedBox.map { "PC: \($0.name)" } ?? "Finding your PC")
                    .font(.system(size: 20)).foregroundStyle(.secondary)
            }
            Spacer()
            Menu {
                Button(role: .destructive) { store.signOut() } label: {
                    Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                }
            } label: {
                Image(systemName: "person.crop.circle.fill")
                    .font(.system(size: 40))
                    .foregroundStyle(.secondary)
            }
            .focusable()
            .accessibilityIdentifier("dashboard.profile")
        }
    }

    /// The chosen PC: its name and whether its box answers. Pressing it opens
    /// the list of PCs to choose another one.
    private var selectedMachinePanel: some View {
        NavigationLink(destination: MachinePickerView()) {
            HStack(spacing: 22) {
                Image(systemName: "pc")
                    .font(.system(size: 34, weight: .semibold))
                    .foregroundStyle(connectivityColor)
                    .frame(width: 54, height: 54)
                    .background(connectivityColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 12))
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 12) {
                        Text(store.selectedBox?.name ?? "PC")
                            .font(.system(size: 26, weight: .bold))
                            .lineLimit(1)
                        if let alias = store.selectedBox?.aliasLabel {
                            Text(alias)
                                .font(.system(size: 19, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        statusChip
                    }
                }
                Spacer()
                Label("Other PCs", systemImage: "rectangle.2.swap")
                    .font(.system(size: 19, weight: .semibold))
                    .padding(.horizontal, 22).padding(.vertical, 10)
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("dashboard.machine-card")
    }

    private var connectivityColor: Color {
        switch lifecycle.reachable {
        case .some(true): return .green
        case .some(false): return .orange
        case nil: return .gray
        }
    }

    @ViewBuilder private var statusChip: some View {
        switch lifecycle.reachable {
        case .some(true): chip("Box online", .green)
        case .some(false): chip("Box not answering", .orange)
        case nil: chip("Checking…", .gray)
        }
    }

    private func chip(_ text: String, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 9, height: 9)
            Text(text)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(color)
        }
        .padding(.horizontal, 12).padding(.vertical, 5)
        .background(color.opacity(0.14), in: Capsule())
    }

    // While the launch reconnect runs: which PC, and a way to choose another.
    private var autoConnectPanel: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 16) {
                ProgressView().scaleEffect(1.3)
                Text(AutoConnectStatus.sentence(store.autoConnectTarget))
                    .font(.system(size: 26, weight: .semibold))
            }
            NavigationLink(destination: MachinePickerView()) {
                Text("Choose a PC myself")
            }
            .simultaneousGesture(TapGesture().onEnded { store.cancelAutoConnect() })
            .padding(.top, 8)
        }
    }
}

// AddBoxView lives in ../AddBoxView.swift — the shared client layer — so the
// visionOS target can present it too.
