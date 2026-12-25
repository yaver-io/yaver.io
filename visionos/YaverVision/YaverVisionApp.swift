// YaverVisionApp.swift — @main entry for the visionOS app.
//
// Same gate as tvOS: device-code sign-in until a session token exists, then the
// runtime dashboard. The window is sized for a comfortable reading distance
// rather than maximised — a control surface you glance at, not a screen you
// stare into.

//
// Box product (25.12.2026): after sign-in the headset shows the account's PCs
// (VisionPCHome); a PC's screen opens in its own window ("pc"). The old coding
// dashboard and the SSH entry are out of the navigation; their code stays.

import SwiftUI

@main
struct YaverVisionApp: App {
    @StateObject private var store = YaverStore(appearanceSurface: "visionos")

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .preferredColorScheme(store.appearanceTheme == "light" ? .light : .dark)
        }
        // Tall enough that sign-in shows all three paths — and the fallback code —
        // without the user having to scroll to discover them.
        .defaultSize(width: 940, height: 860)

        // The PC's screen, as its own window next to the list.
        WindowGroup(id: VisionPCWindow.id) {
            VisionPCWindow()
                .environmentObject(store)
                .preferredColorScheme(store.appearanceTheme == "light" ? .light : .dark)
        }
        .defaultSize(width: 1280, height: 820)
    }
}

struct RootView: View {
    @EnvironmentObject var store: YaverStore

    var body: some View {
        Group {
            if store.isAuthenticated {
                VisionPCHome()
            } else {
                VisionSignInView()
            }
        }
        .task(id: store.token) {
            guard store.isAuthenticated else { return }
            await store.refreshAppearanceSettings()
        }
    }
}
