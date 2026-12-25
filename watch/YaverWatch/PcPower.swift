// PcPower.swift — the PC behind the Yaver box, on the wrist (box product,
// 25.12.2026): is the PC on, turn it on, restart it. No picture.
//
// Same box route and answers as the phone (mobile/app/pc-rescue.tsx) and the
// Apple TV (tvos/YaverTV/Views/PCLiveView.swift, PCPowerPanel):
//
//   GET  /kvm/power  → {pc: on|off|unknown, canOn, canRestart, doing, problem}
//   POST /kvm/power  {do: on|restart, sure}
//
// A box that cannot see the PC refuses "on" with KVM_POWER_UNSURE; the watch
// then asks "Is the PC off?" and sends sure:true only after that yes.
//
// Reach: the watch talks to the box it was signed in to (Settings → Use
// without phone), at the address typed there. Through the paired iPhone is not
// wired yet: that needs a new message on the phone side (mobile/), which this
// change does not touch.

import SwiftUI

struct PcPowerState: Decodable, Equatable {
    var pc: String?
    var canOn: Bool?
    var canRestart: Bool?
    var doing: String?
    var problem: String?

    var title: String {
        if doing == "restart" { return "Restarting" }
        switch pc {
        case "on": return "PC is on"
        case "off": return "PC is off"
        default: return "PC state unknown"
        }
    }
}

/// What the wrist says after a refusal. Texts are the phone's (pcRescue.ts).
enum PcPowerText {
    static let notSure = "KVM_POWER_UNSURE"
    private static let known: [String: String] = [
        "KVM_LOCKED": "The box is locked with its button.",
        "KVM_POWER_ALREADY_ON": "The PC is already on.",
        "KVM_POWER_ALREADY_OFF": "The PC is already off or asleep.",
        "KVM_POWER_BUSY": "The box is still busy with the last power action.",
        "KVM_POWER_NO_WAY_ON": "The box cannot turn this PC on yet. Set it up in the phone app.",
        "KVM_POWER_NO_CABLE": "This needs the power cable.",
        "KVM_POWER_DID_NOT_WAKE": "The PC did not wake up.",
        "KVM_POWER_STILL_ON": "The PC did not turn off. Look at its screen.",
        "KVM_POWER_CABLE_FAILED": "The box could not use the power cable.",
        "KVM_POWER_WAKE_FAILED": "The wake-up message could not be sent.",
        "KVM_POWER_STICK_NEEDED": "The USB stick doesn't answer.",
        "KVM_POWER_UNSURE": "The box can't see whether the PC is on.",
        "KVM_ACCESS_ENDED": "You no longer have access to this box.",
        "KVM_GUEST_NOT_ALLOWED": "Only the owner of this box can do that.",
    ]

    static func code(in text: String) -> String? {
        guard let r = text.range(of: "KVM_[A-Z0-9_]+", options: .regularExpression) else { return nil }
        return String(text[r])
    }

    static func message(_ text: String) -> String {
        if let c = code(in: text) { return known[c] ?? "The box could not do that." }
        return text.isEmpty ? "The box could not do that." : text
    }
}

actor PcPowerClient {
    private let token: String
    private let box: BoxTarget
    private let session: URLSession

    init(token: String, box: BoxTarget) {
        self.token = token
        self.box = box
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 20
        self.session = URLSession(configuration: cfg)
    }

    private func request(_ method: String, _ body: [String: Any]?) async throws -> Data {
        guard let url = URL(string: "http://\(box.host):\(box.port)/kvm/power") else {
            throw AgentError(message: "Bad box address.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("watch", forHTTPHeaderField: "X-Yaver-Surface")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw AgentError(message: "The box didn't answer.") }
        if (200..<300).contains(http.statusCode) { return data }
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let code = obj?["code"] as? String ?? ""
        let err = obj?["error"] as? String ?? ""
        throw AgentError(message: [code, err].filter { !$0.isEmpty }.joined(separator: ": ").ifEmpty("The box answered \(http.statusCode)."))
    }

    func state() async throws -> PcPowerState {
        try JSONDecoder().decode(PcPowerState.self, from: try await request("GET", nil))
    }

    func set(_ action: String, sure: Bool) async throws {
        _ = try await request("POST", ["do": action, "sure": sure])
    }
}

private extension String {
    func ifEmpty(_ other: String) -> String { isEmpty ? other : self }
}

/// The wrist panel: state line, Turn on, Restart. Each action asks first.
struct PcPowerView: View {
    let token: String
    let box: BoxTarget

    @State private var state: PcPowerState?
    @State private var line: String?
    @State private var busy = false
    @State private var ask: Ask?

    private struct Ask: Identifiable {
        let id = UUID()
        let title: String
        let yes: String
        let action: () -> Void
    }

    var body: some View {
        VStack(spacing: 8) {
            Text(box.name)
                .font(.footnote).foregroundStyle(.secondary)
                .lineLimit(1)
            Text(state?.title ?? "Checking the PC…")
                .font(.system(size: 19, weight: .semibold))
                .multilineTextAlignment(.center)
            if let line {
                Text(line)
                    .font(.footnote).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                ask = Ask(title: "Turn the PC on?", yes: "Turn on") { set("on") }
            } label: {
                Label("Turn on", systemImage: "power").frame(maxWidth: .infinity)
            }
            .disabled(busy || state?.canOn == false)
            Button {
                ask = Ask(title: "Restart the PC? Open work may be lost.", yes: "Restart") { set("restart") }
            } label: {
                Label("Restart", systemImage: "arrow.clockwise").frame(maxWidth: .infinity)
            }
            .disabled(busy || state?.canRestart == false)
        }
        // Every 10 seconds while shown; each request has a 12-second limit.
        .task(id: box.id) {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(nanoseconds: 10_000_000_000)
            }
        }
        .sheet(item: $ask) { q in
            ConfirmView(prompt: q.title) { reply in
                if reply == .confirm { q.action() }
            }
        }
    }

    private func load() async {
        do {
            let s = try await PcPowerClient(token: token, box: box).state()
            state = s
            line = s.problem.flatMap { $0.isEmpty ? nil : PcPowerText.message($0) }
        } catch {
            line = "The box didn't answer. Is the watch on the box's network?"
        }
    }

    private func set(_ action: String, sure: Bool = false) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await PcPowerClient(token: token, box: box).set(action, sure: sure)
                line = action == "on" ? "Turning the PC on…" : "Restarting the PC…"
                Haptics.success()
            } catch {
                let text = (error as? AgentError)?.message ?? error.localizedDescription
                if PcPowerText.code(in: text) == PcPowerText.notSure, action == "on", !sure {
                    // Second, separate yes: the box can't see the PC.
                    try? await Task.sleep(nanoseconds: 400_000_000)
                    ask = Ask(title: "Is the PC off? If it is on, this turns it off.", yes: "It is off") { set("on", sure: true) }
                } else {
                    line = PcPowerText.message(text)
                    Haptics.failure()
                }
            }
        }
    }
}
