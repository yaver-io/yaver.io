// YaverTVApp.swift — @main entry. Gates on auth: email/password or phone-approved QR until a
// session token exists, then the lean-back dashboard.

import SwiftUI
import PlainSSH

@main
struct YaverTVApp: App {
    @StateObject private var store = YaverStore(appearanceSurface: "tvos")

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .preferredColorScheme(store.appearanceTheme == "light" ? .light : .dark)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: YaverStore

    // The box product (25.12.2026): sign in, then the PCs. The old SSH entry
    // (PlainSSHView, TVDirectPaneScreen) is out of the navigation; its code
    // stays until the old product is removed.
    var body: some View {
        Group {
            if store.isAuthenticated {
                DashboardView()
            } else {
                SignInView()
            }
        }
        .task(id: store.token) { await store.refreshAppearanceSettings() }
    }
}
