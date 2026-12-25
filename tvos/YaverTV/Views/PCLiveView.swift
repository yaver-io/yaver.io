// PCLiveView.swift — watch and control the PC behind a Yaver Box from the TV.
//
// The picture is live video straight from the box (POST /kvm/live). Until it
// runs, and whenever it stops, the screen shows single pictures instead
// (GET /capture/frame.jpg), so there is always something to look at.
//
// Siri Remote: arrows = arrow keys, select = Enter, Menu/back = Esc on the PC,
// Play/Pause or a long press on select = more keys, power and the box's
// ready-made actions. "Leave" in that panel closes the screen.
//
// Only one device has the PC's keys at a time. This screen takes them when
// nobody has them. When another device (the phone) takes them, the TV keeps
// showing the picture and does not take them back by itself: the TV is the
// screen, the phone has the keys. The TV asks for the keys again only when
// somebody presses a key here after the other device has let go.

import SwiftUI
import UIKit
import LiveKitWebRTC

enum PCLook {
    static let gray = Color(hex: 0xD3D3D3)
    static let blue = Color(hex: 0x2A3FD0)
    static let ink = Color(hex: 0x171A2E)
}

// MARK: - Entry point on the dashboard

/// "Show PC" for a machine that has a PC behind it (see AgentClient.boxShowsPC).
struct ShowPCButton: View {
    @EnvironmentObject var store: YaverStore
    @State private var open = false

    var body: some View {
        Button { open = true } label: {
            HStack(spacing: 22) {
                Image(systemName: "display")
                    .font(.system(size: 34, weight: .semibold))
                    .frame(width: 54, height: 54)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Show PC").font(.system(size: 26, weight: .bold))
                    Text("See the PC's screen here and press its keys with the remote.")
                        .font(.system(size: 17))
                        .lineLimit(1)
                }
                Spacer()
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(PCButtonStyle(corner: 18, padded: false))
        .accessibilityIdentifier("dashboard.show-pc")
        .fullScreenCover(isPresented: $open) {
            PCLiveView(name: store.selectedBox?.name ?? "PC")
                .environmentObject(store)
        }
    }
}

/// Light gray, BIOS blue when focused. No movement.
struct PCButtonStyle: ButtonStyle {
    var corner: CGFloat = 10
    /// False when the label brings its own padding.
    var padded = true

    func makeBody(configuration: Configuration) -> some View {
        Face(label: configuration.label, corner: corner, padded: padded)
    }

    private struct Face<Label: View>: View {
        @Environment(\.isFocused) private var focused
        @Environment(\.isEnabled) private var enabled
        let label: Label
        let corner: CGFloat
        let padded: Bool

        var body: some View {
            label
                .padding(.horizontal, padded ? 24 : 0)
                .padding(.vertical, padded ? 12 : 0)
                .foregroundStyle(focused ? Color.white : PCLook.ink.opacity(enabled ? 1 : 0.4))
                .background(focused ? PCLook.blue : PCLook.gray, in: RoundedRectangle(cornerRadius: corner))
                .overlay {
                    RoundedRectangle(cornerRadius: corner).stroke(PCLook.ink.opacity(focused ? 0 : 0.25), lineWidth: 2)
                }
                .animation(nil, value: focused)
        }
    }
}

// MARK: - The screen

struct PCLiveView: View {
    let name: String

    @EnvironmentObject var store: YaverStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var pc = PCLiveController()
    @State private var showMore = false
    @State private var question: Question?

    private struct Question: Identifiable {
        let id = UUID()
        let title: String
        let text: String
        let yes: String
        let action: () -> Void
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color.black
                picture
                if showMore {
                    morePanel
                } else {
                    PCRemoteCapture(
                        onKey: { pc.press($0) },
                        onMore: { openMore() }
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .focusEffectDisabled()
                }
            }
            statusBar
        }
        .background(Color.black)
        .ignoresSafeArea()
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true
            start()
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            pc.stop()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { start() } else if phase == .background { pc.stop() }
        }
        .alert(item: $question) { q in
            Alert(
                title: Text(q.title),
                message: Text(q.text),
                primaryButton: .default(Text(q.yes), action: q.action),
                secondaryButton: .cancel()
            )
        }
    }

    private func start() {
        guard !pc.running, let client = store.client() else { return }
        pc.start(client: client)
    }

    private func openMore() {
        pc.loadPower()
        showMore = true
    }

    // MARK: Picture

    @ViewBuilder private var picture: some View {
        if let track = pc.videoTrack {
            RemoteVideoTrackView(track: track)
        } else if let still = pc.still {
            Image(uiImage: still)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: .fit)
        } else {
            Text(pc.pictureProblem ?? "Getting the PC's picture…")
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(PCLook.gray)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 1000)
        }
    }

    // MARK: Status bar

    private var statusBar: some View {
        HStack(spacing: 28) {
            Text(name)
                .font(.system(size: 24, weight: .bold))
                .lineLimit(1)
            Text(keysText)
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(pc.notice == nil && pc.keys == .mine ? PCLook.blue : PCLook.ink)
                .lineLimit(2)
                .accessibilityIdentifier("pc.keys")
            Spacer(minLength: 20)
            if let screen = pc.screen {
                Text(screen.label).font(.system(size: 22)).lineLimit(1)
            }
            Text(pc.videoTrack != nil ? "Live" : "Pictures")
                .font(.system(size: 20, weight: .semibold))
                .padding(.horizontal, 12).padding(.vertical, 4)
                .overlay { RoundedRectangle(cornerRadius: 6).stroke(PCLook.ink, lineWidth: 2) }
            Text("Play/Pause: more")
                .font(.system(size: 20))
        }
        .foregroundStyle(PCLook.ink)
        .padding(.horizontal, 60)
        .frame(maxWidth: .infinity, minHeight: 76, alignment: .leading)
        .background(PCLook.gray)
    }

    private var keysText: String {
        if let notice = pc.notice { return notice }
        switch pc.keys {
        case .checking: return "Keys: checking…"
        case .mine: return "Keys: this Apple TV"
        case .free: return "Keys: nobody has them. Press a key to use this Apple TV."
        case .other: return "Another device controls this PC."
        case .problem(let problem): return problem.message
        }
    }

    // MARK: More keys, power, ready-made actions

    private static let keys: [(key: String, label: String)] = [
        ("esc", "Esc"), ("f2", "F2"), ("f12", "F12"), ("delete", "Del"), ("ctrl+alt+delete", "Ctrl+Alt+Del"),
    ]

    private var morePanel: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack {
                Text(name).font(.system(size: 30, weight: .bold))
                Spacer()
                Button("Back to the PC") { showMore = false }
                    .buttonStyle(PCButtonStyle())
                Button("Leave") { dismiss() }
                    .buttonStyle(PCButtonStyle())
                    .accessibilityIdentifier("pc.leave")
            }

            section("Keys")
            HStack(spacing: 14) {
                ForEach(Self.keys, id: \.key) { item in
                    Button(item.label) { pc.press(item.key) }
                        .buttonStyle(PCButtonStyle())
                }
            }

            section(powerTitle)
            HStack(spacing: 14) {
                Button("Restart") {
                    ask("Restart the PC?", "Open work on the PC may be lost.", yes: "Restart") { power("restart") }
                }
                .disabled(pc.power?.canRestart == false)
                Button("Turn off") {
                    ask("Turn the PC off?", "Open work on the PC may be lost.", yes: "Turn off") { power("off") }
                }
                Button("Turn on") {
                    ask("Turn the PC on?", "The box presses the PC's power button.", yes: "Turn on") { power("on") }
                }
                .disabled(pc.power?.canOn == false)
                if pc.power?.canForce == true {
                    Button("Force off") {
                        ask("Force the PC off?", PCPowerPanel.forceText, yes: "Force off") { power("force_off") }
                    }
                }
            }
            .buttonStyle(PCButtonStyle())

            if !pc.recipes.isEmpty {
                section("On the PC")
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 14), count: 4), alignment: .leading, spacing: 14) {
                    ForEach(pc.recipes) { recipe in
                        Button {
                            run(recipe)
                        } label: {
                            Text(recipe.label).lineLimit(1).frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PCButtonStyle())
                    }
                }
            }
        }
        .font(.system(size: 24, weight: .semibold))
        .foregroundStyle(PCLook.ink)
        .padding(36)
        .frame(maxWidth: 1240)
        .background(PCLook.gray, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).stroke(PCLook.ink, lineWidth: 3) }
        .focusSection()
        .onExitCommand { showMore = false }
    }

    private var powerTitle: String {
        switch pc.power?.pc {
        case "on": return "Power · the PC is on"
        case "off": return "Power · the PC is off or asleep"
        default: return "Power"
        }
    }

    private func section(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 20, weight: .bold))
            .foregroundStyle(PCLook.ink.opacity(0.7))
            .padding(.top, 6)
    }

    private func ask(_ title: String, _ text: String, yes: String, _ action: @escaping () -> Void) {
        question = Question(title: title, text: text, yes: yes, action: action)
    }

    private func power(_ action: String, sure: Bool = false) {
        Task {
            let problem = await pc.setPower(action, sure: sure)
            if problem?.code == BoxProblem.notSure {
                ask("Is the PC off?",
                    "The box can't see whether the PC is on. If it is on, this turns it off.",
                    yes: "Turn on") { power(action, sure: true) }
            }
        }
    }

    private func run(_ recipe: BoxRecipe) {
        if let typed = recipe.typed, !typed.isEmpty {
            ask(recipe.label, "The box will type this on the PC:\n\(typed)", yes: "Run") { pc.run(recipe) }
        } else {
            pc.run(recipe)
        }
    }
}

// MARK: - Power on the home screen

/// Is the PC on, and turn it on, off or restart it. Every action waits for a
/// yes. Same routes and answers as the phone (GET/POST /kvm/power,
/// mobile/app/pc-rescue.tsx); a box that cannot see the PC asks once more
/// before it turns it on.
struct PCPowerPanel: View {
    @EnvironmentObject var store: YaverStore
    @State private var power: BoxPower?
    @State private var problem: String?
    @State private var busy = false
    @State private var question: Question?

    static let forceText = "The box holds the power button for 6 seconds. Open work on the PC is lost."

    private struct Question: Identifiable {
        let id = UUID()
        let title: String
        let text: String
        let yes: String
        let action: () -> Void
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(title)
                .font(.system(size: 26, weight: .bold))
                .accessibilityIdentifier("pc.power.state")
            HStack(spacing: 14) {
                Button("Turn on") {
                    ask("Turn the PC on?", "The box presses the PC's power button.", yes: "Turn on") { set("on") }
                }
                .disabled(busy || power?.canOn == false)
                Button("Restart") {
                    ask("Restart the PC?", "Open work on the PC may be lost.", yes: "Restart") { set("restart") }
                }
                .disabled(busy || power?.canRestart == false)
                Button("Turn off") {
                    ask("Turn the PC off?", "Open work on the PC may be lost.", yes: "Turn off") { set("off") }
                }
                .disabled(busy)
                if power?.canForce == true {
                    Button("Force off") {
                        ask("Force the PC off?", Self.forceText, yes: "Force off") { set("force_off") }
                    }
                    .disabled(busy)
                }
            }
            .buttonStyle(PCButtonStyle())
            .font(.system(size: 22, weight: .semibold))
            if let problem {
                Text(problem)
                    .font(.system(size: 19))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: 900, alignment: .leading)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 18))
        .focusSection()
        // Every 5 seconds while this screen shows; each request has the
        // client's 30-second limit.
        .task(id: store.selectedBox?.id) {
            power = nil
            problem = nil
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
        .alert(item: $question) { q in
            Alert(title: Text(q.title), message: Text(q.text),
                  primaryButton: .default(Text(q.yes), action: q.action),
                  secondaryButton: .cancel())
        }
    }

    private var title: String {
        if power?.doing == "restart" { return "The PC is restarting" }
        switch power?.pc {
        case "on": return "The PC is on"
        case "off": return "The PC is off or asleep"
        default: return power == nil ? "Power" : "The box can't see whether the PC is on"
        }
    }

    private func ask(_ title: String, _ text: String, yes: String, _ action: @escaping () -> Void) {
        question = Question(title: title, text: text, yes: yes, action: action)
    }

    private func load() async {
        guard let client = store.client() else { return }
        do {
            let state = try await client.boxPower()
            power = state
            problem = state.problem.map { BoxProblem.from(text: $0).message }
        } catch {
            problem = BoxProblem.from(error).message
        }
    }

    private func set(_ action: String, sure: Bool = false) {
        guard let client = store.client() else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await client.boxSetPower(action, sure: sure)
                switch action {
                case "on": problem = "Turning the PC on…"
                case "restart": problem = "Restarting the PC. This can take two minutes."
                default: problem = "Turning the PC off…"
                }
                // The next look, within 5 seconds, shows the new state.
            } catch {
                let refusal = BoxProblem.from(error)
                if refusal.code == BoxProblem.notSure, action == "on", !sure {
                    ask("Is the PC off?", "The box can't see it. If the PC is on, this turns it off.",
                        yes: "It is off, turn it on") { set("on", sure: true) }
                } else {
                    problem = refusal.message
                }
            }
        }
    }
}

// MARK: - Remote input

/// One invisible focus target over the picture. It takes the remote's presses
/// before tvOS uses them for focus moves or for closing the screen.
private struct PCRemoteCapture: UIViewRepresentable {
    let onKey: (String) -> Void
    let onMore: () -> Void

    func makeUIView(context: Context) -> PCRemoteButton {
        let button = PCRemoteButton(type: .custom)
        button.backgroundColor = .clear
        button.isOpaque = false
        button.isAccessibilityElement = true
        button.accessibilityTraits = .button
        button.accessibilityLabel = "PC keys"
        button.accessibilityIdentifier = "pc.remote-input"
        updateUIView(button, context: context)
        return button
    }

    func updateUIView(_ button: PCRemoteButton, context: Context) {
        button.onKey = onKey
        button.onMore = onMore
    }

    /// Covers the whole picture; an empty button would otherwise have no size
    /// and could not take focus.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PCRemoteButton, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }
}

private final class PCRemoteButton: UIButton {
    var onKey: ((String) -> Void)?
    var onMore: (() -> Void)?
    private var selectDown: Date?
    private var lastArrow: (key: String, at: Date)?

    private static let longPress: TimeInterval = 0.6

    override var intrinsicContentSize: CGSize {
        CGSize(width: UIView.noIntrinsicMetric, height: UIView.noIntrinsicMetric)
    }

    private func arrow(_ type: UIPress.PressType) -> String? {
        switch type {
        case .upArrow: return "up"
        case .downArrow: return "down"
        case .leftArrow: return "left"
        case .rightArrow: return "right"
        default: return nil
        }
    }

    private func mine(_ type: UIPress.PressType) -> Bool {
        arrow(type) != nil || type == .select || type == .menu || type == .playPause
    }

    /// A click on the remote's ring can arrive both as a press and as a focus
    /// move; a swipe arrives as a focus move only. One arrow key either way.
    private func sendArrow(_ key: String) {
        let now = Date()
        if let last = lastArrow, last.key == key, now.timeIntervalSince(last.at) < 0.25 { return }
        lastArrow = (key, now)
        onKey?(key)
    }

    override func shouldUpdateFocus(in context: UIFocusUpdateContext) -> Bool {
        guard isFocused else { return super.shouldUpdateFocus(in: context) }
        let heading = context.focusHeading
        let key: String? = heading.contains(.up) ? "up" : heading.contains(.down) ? "down"
            : heading.contains(.left) ? "left" : heading.contains(.right) ? "right" : nil
        guard let key else { return super.shouldUpdateFocus(in: context) }
        sendArrow(key)
        return false
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        for press in presses {
            if let key = arrow(press.type) {
                sendArrow(key)
            } else if press.type == .select {
                selectDown = Date()
            } else if press.type == .menu {
                onKey?("esc")
            } else if press.type == .playPause {
                onMore?()
            }
        }
        pass(presses) { super.pressesBegan($0, with: event) }
    }

    override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        pass(presses) { super.pressesChanged($0, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.type == .select }), let down = selectDown {
            selectDown = nil
            // The panel opens on release, so the release cannot land on one of its buttons.
            if Date().timeIntervalSince(down) >= Self.longPress { onMore?() } else { onKey?("enter") }
        }
        pass(presses) { super.pressesEnded($0, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.type == .select }) { selectDown = nil }
        pass(presses) { super.pressesCancelled($0, with: event) }
    }

    private func pass(_ presses: Set<UIPress>, _ forward: (Set<UIPress>) -> Void) {
        let others = presses.filter { !mine($0.type) }
        if !others.isEmpty { forward(others) }
    }
}

// MARK: - Picture and keys

@MainActor
final class PCLiveController: NSObject, ObservableObject {
    enum Keys: Equatable {
        case checking
        case mine
        case free
        case other
        case problem(BoxProblem)
    }

    /// Set while live video plays; nil means single pictures.
    @Published private(set) var videoTrack: LKRTCVideoTrack?
    @Published private(set) var still: UIImage?
    @Published private(set) var pictureProblem: String?
    @Published private(set) var keys: Keys = .checking
    /// A short message that replaces the keys text for a few seconds.
    @Published private(set) var notice: String?
    @Published private(set) var screen: BoxScreen?
    @Published private(set) var recipes: [BoxRecipe] = []
    @Published private(set) var power: BoxPower?
    @Published private(set) var running = false

    private static let takenOverText = "Another device controls this PC now."

    private var client: AgentClient?
    private var generation = UUID()
    private var loops: [Task<Void, Never>] = []

    private let factory = LKRTCPeerConnectionFactory()
    private var peer: LKRTCPeerConnection?
    private var pendingTrack: LKRTCVideoTrack?
    private var liveTask: Task<Void, Never>?
    private var iceContinuation: CheckedContinuation<Void, Never>?
    private var iceTimeout: Task<Void, Never>?

    private var keysID: String?
    /// False after another device took the keys: the TV then waits for a key
    /// press here before it asks for them again.
    private var wantsKeys = true
    /// Everything that touches the keys runs one after the other.
    private var line: Task<Void, Never>?
    private var waiting = 0
    private var noticeTask: Task<Void, Never>?

    // MARK: Start and stop

    func start(client: AgentClient) {
        stop()
        self.client = client
        running = true
        let generation = UUID()
        self.generation = generation
        loops = [
            Task { [weak self] in await self?.runPicture(generation) },
            Task { [weak self] in await self?.runKeys(generation) },
        ]
    }

    func stop() {
        generation = UUID()
        running = false
        loops.forEach { $0.cancel() }
        loops = []
        noticeTask?.cancel()
        notice = nil
        dropLive()
        if keysID != nil, let client {
            keysID = nil
            Task { await client.boxGiveKeysBack() }
        }
        keys = .checking
        wantsKeys = true
        waiting = 0
    }

    private func alive(_ generation: UUID) -> Bool {
        !Task.isCancelled && self.generation == generation
    }

    private func pause(_ seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    // MARK: Picture

    private func runPicture(_ generation: UUID) async {
        guard let client else { return }
        do {
            try await client.boxStartPicture()
        } catch {
            if alive(generation) { pictureProblem = BoxProblem.from(error).message }
        }
        var nextLive = Date.distantPast
        var nextRestart = Date().addingTimeInterval(5)
        var misses = 0
        while alive(generation) {
            if videoTrack != nil {
                await pause(1)
                continue
            }
            if peer == nil, Date() >= nextLive {
                nextLive = Date().addingTimeInterval(20)
                liveTask = Task { [weak self] in await self?.connectLive(generation) }
            }
            do {
                let data = try await client.frameData()
                guard alive(generation) else { return }
                if let image = UIImage(data: data) {
                    still = image
                    pictureProblem = nil
                    misses = 0
                }
            } catch {
                guard alive(generation) else { return }
                misses += 1
                if misses >= 4 {
                    still = nil
                    if pictureProblem == nil { pictureProblem = "No picture. Check the HDMI cable and that the PC is on." }
                }
                if Date() >= nextRestart {
                    // The capture card may have stopped; ask the box to start it again.
                    nextRestart = Date().addingTimeInterval(5)
                    do {
                        try await client.boxStartPicture()
                    } catch {
                        if alive(generation), misses >= 4 { pictureProblem = BoxProblem.from(error).message }
                    }
                }
            }
            await pause(0.7)
        }
    }

    private func connectLive(_ generation: UUID) async {
        guard let client, alive(generation) else { return }
        let ice = try? await client.boxICE()
        let configuration = LKRTCConfiguration()
        configuration.sdpSemantics = .unifiedPlan
        let servers = (ice?.iceServers ?? []).compactMap { server -> LKRTCIceServer? in
            guard !server.urls.isEmpty else { return nil }
            return LKRTCIceServer(urlStrings: server.urls, username: server.username, credential: server.credential)
        }
        configuration.iceServers = servers.isEmpty
            ? [LKRTCIceServer(urlStrings: ["stun:stun.cloudflare.com:3478"])]
            : servers
        let constraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard alive(generation), peer == nil,
              let peer = factory.peerConnection(with: configuration, constraints: constraints, delegate: self) else { return }
        self.peer = peer
        do {
            let receive = LKRTCRtpTransceiverInit()
            receive.direction = .recvOnly
            guard peer.addTransceiver(of: .video, init: receive) != nil else {
                throw AgentError(message: "no video lane")
            }
            let offer = try await createOffer(peer: peer, constraints: constraints)
            try await setLocal(offer, peer: peer)
            // The box takes one finished offer: wait until our addresses are in it.
            await waitForIce(peer)
            guard alive(generation), self.peer === peer, let local = peer.localDescription else {
                drop(peer)
                return
            }
            let answer = try await client.boxLiveAnswer(offer: local.sdp)
            guard alive(generation), self.peer === peer else {
                drop(peer)
                return
            }
            try await setRemote(LKRTCSessionDescription(type: .answer, sdp: answer), peer: peer)
            // A connection that never carries video must not hide the single pictures.
            await pause(12)
            if self.peer === peer, videoTrack == nil { drop(peer) }
        } catch {
            drop(peer)
        }
    }

    /// Ends one connection attempt; the single pictures take over by themselves.
    private func drop(_ old: LKRTCPeerConnection) {
        old.close()
        guard peer === old else { return }
        peer = nil
        pendingTrack = nil
        videoTrack = nil
        finishIceWait()
    }

    private func dropLive() {
        liveTask?.cancel()
        liveTask = nil
        if let peer { drop(peer) }
    }

    private func createOffer(peer: LKRTCPeerConnection, constraints: LKRTCMediaConstraints) async throws -> LKRTCSessionDescription {
        try await withCheckedThrowingContinuation { continuation in
            peer.offer(for: constraints) { offer, error in
                if let error { continuation.resume(throwing: error) }
                else if let offer { continuation.resume(returning: offer) }
                else { continuation.resume(throwing: AgentError(message: "no offer")) }
            }
        }
    }

    private func setLocal(_ description: LKRTCSessionDescription, peer: LKRTCPeerConnection) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            peer.setLocalDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: ()) }
            }
        }
    }

    private func setRemote(_ description: LKRTCSessionDescription, peer: LKRTCPeerConnection) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            peer.setRemoteDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: ()) }
            }
        }
    }

    private func waitForIce(_ peer: LKRTCPeerConnection) async {
        guard peer.iceGatheringState != .complete else { return }
        await withCheckedContinuation { continuation in
            iceContinuation = continuation
            iceTimeout?.cancel()
            iceTimeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                guard !Task.isCancelled else { return }
                self?.finishIceWait()
            }
        }
    }

    private func finishIceWait() {
        iceTimeout?.cancel()
        iceTimeout = nil
        iceContinuation?.resume()
        iceContinuation = nil
    }

    fileprivate func gotTrack(_ track: LKRTCVideoTrack, from source: LKRTCPeerConnection) {
        guard source === peer else { return }
        pendingTrack = track
        let state = source.iceConnectionState
        if state == .connected || state == .completed { videoTrack = track }
    }

    fileprivate func iceChanged(_ state: LKRTCIceConnectionState, from source: LKRTCPeerConnection) {
        guard source === peer else { return }
        switch state {
        case .connected, .completed:
            if let pendingTrack { videoTrack = pendingTrack }
        case .failed, .disconnected, .closed:
            drop(source)
        default:
            break
        }
    }

    fileprivate func iceGathered(from source: LKRTCPeerConnection) {
        guard source === peer else { return }
        finishIceWait()
    }

    // MARK: Keys

    private func runKeys(_ generation: UUID) async {
        guard let client else { return }
        if let list = try? await client.boxRecipes() {
            // Ctrl+Alt+Del is already one of the fixed keys.
            recipes = list.filter { $0.id != "security-screen" }
        }
        while alive(generation) {
            await inLine { [weak self] in await self?.lookAfterKeys() }.value
            guard alive(generation) else { return }
            if let seen = try? await client.boxScreen() {
                if alive(generation) { screen = seen }
            } else if alive(generation) {
                screen = nil
            }
            await pause(4)
        }
    }

    @discardableResult
    private func inLine(_ work: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let before = line
        let generation = self.generation
        let task = Task { @MainActor [weak self] in
            await before?.value
            guard let self, self.generation == generation else { return }
            await work()
        }
        line = task
        return task
    }

    /// Every 4 seconds: keep our keys, or see who has them.
    private func lookAfterKeys() async {
        guard let client else { return }
        if let id = keysID {
            do {
                try await client.boxKeepKeys(id)
            } catch {
                await lostKeys(BoxProblem.from(error))
            }
            return
        }
        do {
            if try await client.boxKeysHeld() {
                keys = .other
                wantsKeys = false
            } else if wantsKeys {
                await takeKeys()
            } else {
                keys = .free
            }
        } catch {
            keys = .problem(BoxProblem.from(error))
        }
    }

    private func takeKeys() async {
        guard let client else { return }
        do {
            keysID = try await client.boxTakeKeys()
            keys = .mine
            wantsKeys = true
        } catch {
            keysID = nil
            keys = .problem(BoxProblem.from(error))
        }
    }

    private func lostKeys(_ problem: BoxProblem) async {
        keysID = nil
        switch problem.code {
        case BoxProblem.takenOver:
            // The other device keeps the keys. The picture goes on.
            keys = .other
            wantsKeys = false
        case BoxProblem.reconnect:
            await takeKeys() // the PC restarted or control ran out; nobody else took it
        default:
            keys = .problem(problem)
        }
    }

    /// True when this TV has the keys, taking them first if nobody has them.
    private func haveKeys() async -> Bool {
        guard let client else { return false }
        if keysID != nil { return true }
        if (try? await client.boxKeysHeld()) == true {
            keys = .other
            wantsKeys = false
            say(Self.takenOverText)
            return false
        }
        wantsKeys = true
        await takeKeys()
        if keysID != nil { return true }
        if case .problem(let problem) = keys { say(problem.message) }
        return false
    }

    /// Presses one key on the PC, in the order the remote was pressed.
    func press(_ key: String) {
        guard running, waiting < 6 else { return }
        waiting += 1
        inLine { [weak self] in
            guard let self else { return }
            self.waiting = max(0, self.waiting - 1)
            await self.send(key)
        }
    }

    private func send(_ key: String, again: Bool = true) async {
        guard let client, await haveKeys(), let id = keysID else { return }
        do {
            try await client.boxPressKey(key, keys: id)
        } catch {
            let problem = BoxProblem.from(error)
            switch problem.code {
            case BoxProblem.takenOver:
                keysID = nil
                keys = .other
                wantsKeys = false
                say(problem.message)
            case BoxProblem.reconnect where again:
                keysID = nil
                await send(key, again: false)
            default:
                say(problem.message)
            }
        }
    }

    func run(_ recipe: BoxRecipe) {
        guard running else { return }
        inLine { [weak self] in
            guard let self, let client = self.client, await self.haveKeys() else { return }
            do {
                try await client.boxRun(recipe: recipe.id)
                self.say("\(recipe.label): started")
            } catch {
                self.say(BoxProblem.from(error).message)
            }
        }
    }

    // MARK: Power

    func loadPower() {
        guard let client else { return }
        let generation = self.generation
        Task { [weak self] in
            let state = try? await client.boxPower()
            guard let self, self.generation == generation else { return }
            self.power = state
        }
    }

    /// Returns the box's refusal, nil when the PC is doing it.
    func setPower(_ action: String, sure: Bool) async -> BoxProblem? {
        guard running, let client else { return nil }
        if keys == .other {
            say(Self.takenOverText)
            return nil
        }
        do {
            try await client.boxSetPower(action, sure: sure)
            switch action {
            case "on": say("Turning the PC on…")
            case "restart": say("Restarting the PC…")
            default: say("Turning the PC off…")
            }
            loadPower()
            return nil
        } catch {
            let problem = BoxProblem.from(error)
            if problem.code != BoxProblem.notSure { say(problem.message) }
            return problem
        }
    }

    private func say(_ text: String) {
        notice = text
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            guard !Task.isCancelled else { return }
            self?.notice = nil
        }
    }
}

extension PCLiveController: LKRTCPeerConnectionDelegate {
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange stateChanged: LKRTCSignalingState) {}

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didAdd stream: LKRTCMediaStream) {
        guard let track = stream.videoTracks.first else { return }
        Task { @MainActor [weak self] in self?.gotTrack(track, from: peerConnection) }
    }

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didRemove stream: LKRTCMediaStream) {}
    nonisolated func peerConnectionShouldNegotiate(_ peerConnection: LKRTCPeerConnection) {}

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange newState: LKRTCIceConnectionState) {
        Task { @MainActor [weak self] in self?.iceChanged(newState, from: peerConnection) }
    }

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange newState: LKRTCIceGatheringState) {
        guard newState == .complete else { return }
        Task { @MainActor [weak self] in self?.iceGathered(from: peerConnection) }
    }

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didGenerate candidate: LKRTCIceCandidate) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didRemove candidates: [LKRTCIceCandidate]) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didOpen dataChannel: LKRTCDataChannel) {}

    nonisolated func peerConnection(
        _ peerConnection: LKRTCPeerConnection,
        didAdd rtpReceiver: LKRTCRtpReceiver,
        streams: [LKRTCMediaStream]
    ) {
        guard let track = rtpReceiver.track as? LKRTCVideoTrack else { return }
        Task { @MainActor [weak self] in self?.gotTrack(track, from: peerConnection) }
    }
}
