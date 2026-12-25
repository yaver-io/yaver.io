// VisionPCView.swift — the headset's box product (25.12.2026).
//
//   Home      → the account's PCs (MachinePickerView, shared with tvOS). With
//               no PC chosen it is the home screen.
//   PC chosen → its card and "Open the PC's screen".
//   Screen    → its own window (WindowGroup id "pc"): the PC's picture, and
//               the system keyboard types on the PC.
//
// Same box routes as the phone and the Apple TV (BoxLiveClient.swift, shared):
// /kvm/view, /capture/frame.jpg, /kvm/status, /kvm/session/open|heartbeat|close,
// /kvm/action {kind: key|text}. The picture is single pictures, about two a
// second; live video is not on the headset yet.

import SwiftUI

struct VisionPCHome: View {
    @EnvironmentObject var store: YaverStore
    @Environment(\.openWindow) private var openWindow
    @State private var otherPCs = false

    var body: some View {
        if let box = store.selectedBox {
            NavigationStack {
                VStack(alignment: .leading, spacing: 24) {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Yaver").font(.largeTitle.weight(.heavy))
                            Text("PC: \(box.name)").foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Other PCs") { otherPCs = true }
                        Button("Sign out", role: .destructive) { store.signOut() }
                    }
                    Button {
                        openWindow(id: VisionPCWindow.id)
                    } label: {
                        Label("Open the PC's screen", systemImage: "display")
                            .font(.title2.weight(.semibold))
                            .padding(.vertical, 8)
                    }
                    .buttonStyle(.borderedProminent)
                    Text("The screen opens in its own window. Type with the keyboard to type on the PC.")
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                .padding(40)
            }
            .sheet(isPresented: $otherPCs) {
                MachinePickerView()
                    .frame(minWidth: 800, minHeight: 600)
            }
        } else {
            MachinePickerView(isHome: true)
        }
    }
}

/// Holds the PC's keys for this headset: take them on the first key, keep them
/// every 4 seconds, give them back when the window closes.
@MainActor
final class VisionPCKeys: ObservableObject {
    @Published var line: String?
    private var id: String?
    private var keepTask: Task<Void, Never>?

    func stop(_ client: AgentClient?) {
        keepTask?.cancel()
        keepTask = nil
        guard id != nil, let client else { return }
        id = nil
        Task { await client.boxGiveKeysBack() }
    }

    private func have(_ client: AgentClient) async -> String? {
        if let id { return id }
        do {
            if try await client.boxKeysHeld() {
                line = "Another device controls this PC now."
                return nil
            }
            let new = try await client.boxTakeKeys()
            id = new
            line = nil
            keepTask?.cancel()
            keepTask = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 4_000_000_000)
                    guard let self, let current = self.id else { return }
                    do { try await client.boxKeepKeys(current) } catch {
                        self.id = nil
                        self.line = BoxProblem.from(error).message
                        return
                    }
                }
            }
            return new
        } catch {
            line = BoxProblem.from(error).message
            return nil
        }
    }

    func key(_ name: String, _ client: AgentClient?) {
        send(client) { c, sid in try await c.boxPressKey(name, keys: sid) }
    }

    func text(_ value: String, _ client: AgentClient?) {
        guard !value.isEmpty else { return }
        send(client) { c, sid in
            _ = try await c.boxRequest("POST", path: "/kvm/action", jsonBody: ["sessionId": sid, "kind": "text", "text": value])
        }
    }

    private func send(_ client: AgentClient?, _ op: @escaping (AgentClient, String) async throws -> Void) {
        guard let client else { return }
        Task {
            guard let sid = await have(client) else { return }
            do { try await op(client, sid) } catch {
                let p = BoxProblem.from(error)
                if p.code == BoxProblem.takenOver { id = nil }
                line = p.message
            }
        }
    }
}

struct VisionPCWindow: View {
    static let id = "pc"

    @EnvironmentObject var store: YaverStore
    @StateObject private var keys = VisionPCKeys()
    @State private var picture: UIImage?
    @State private var problem: String?
    @State private var typed = ""
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                Color.black
                if let picture {
                    Image(uiImage: picture).resizable().aspectRatio(contentMode: .fit)
                } else {
                    Text(problem ?? "Getting the PC's picture…")
                        .font(.title2).foregroundStyle(.white)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .onTapGesture { typing = true }

            HStack(spacing: 10) {
                // Every letter typed here goes to the PC as it is typed;
                // Delete sends Backspace, Return sends Enter.
                TextField("Type here to type on the PC", text: $typed)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .focused($typing)
                    .onChange(of: typed) { old, new in forward(old: old, new: new) }
                    .onSubmit {
                        keys.key("enter", store.client())
                        typed = ""
                        typing = true
                    }
                ForEach([("esc", "Esc"), ("tab", "Tab"), ("up", "↑"), ("down", "↓"), ("left", "←"), ("right", "→")], id: \.0) { k in
                    Button(k.1) { keys.key(k.0, store.client()) }
                }
                Button("Ctrl+Alt+Del") { keys.key("ctrl+alt+delete", store.client()) }
            }
            if let line = keys.line {
                Text(line).foregroundStyle(.secondary)
            }
        }
        .padding(20)
        .navigationTitle(store.selectedBox?.name ?? "PC")
        .task(id: store.selectedBox?.id) { await pictures() }
        .onDisappear { keys.stop(store.client()) }
    }

    /// Sends what changed in the field: new letters as text, removed ones as Backspace.
    private func forward(old: String, new: String) {
        let common = zip(old, new).prefix { $0 == $1 }.count
        let removed = old.count - common
        let added = String(new.dropFirst(common))
        let client = store.client()
        for _ in 0..<removed { keys.key("backspace", client) }
        keys.text(added, client)
        // Keep the field short; what matters is on the PC.
        if new.count > 200 { typed = "" }
    }

    private func pictures() async {
        guard let client = store.client() else {
            problem = "Choose a PC first."
            return
        }
        do { try await client.boxStartPicture() } catch { problem = BoxProblem.from(error).message }
        var misses = 0
        while !Task.isCancelled {
            if let data = try? await client.frameData(), let img = UIImage(data: data) {
                picture = img
                problem = nil
                misses = 0
            } else {
                misses += 1
                if misses % 6 == 0 { try? await client.boxStartPicture() }
                if misses >= 4 {
                    picture = nil
                    problem = problem ?? "No picture. Check the HDMI cable and that the PC is on."
                }
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
    }
}
