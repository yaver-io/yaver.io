// BoxLiveClient.swift — the PC routes of a Yaver Box, for PCLiveView.
//
// The box shows a PC's screen through its capture card and presses keys through
// its USB stick. Routes and replies: desktop/agent/box_live.go, physical_kvm.go,
// box_power.go, box_recipes.go. The texts for the box's refusals are the ones
// the phone shows (mobile/src/lib/pcRescue.ts, PROBLEMS); keep the two in step.

import Foundation

/// What the screen says and does after the box refuses something.
struct BoxProblem: Equatable {
    let code: String
    let message: String
    /// True when trying again by itself can help.
    let retry: Bool

    static let noAnswer = "BOX_NO_ANSWER"
    static let takenOver = "KVM_TAKEN_OVER"
    static let reconnect = "KVM_LEASE_REQUIRED"
    static let notSure = "KVM_POWER_UNSURE"

    private static let known: [String: (String, Bool)] = [
        "KVM_TAKEN_OVER": ("Another device controls this PC now.", false),
        "KVM_LOCAL_ARM_REQUIRED": ("Press the button on the USB stick to allow control for 60 seconds, or hold it for 3 seconds to always allow this box.", true),
        "KVM_OFF": ("Remote control is switched off. Press the button on the USB stick to switch it on.", true),
        // Only the button on the box unlocks it (desktop/agent/box_lock.go), so no screen offers an unlock.
        "KVM_LOCKED": ("The box is locked with its button. Nobody can see or control the PC until it is unlocked at the box.", true),
        "KVM_USB_NOT_READY": ("Waiting for the PC to see the USB stick. Is the PC starting?", true),
        "KVM_LEASE_REQUIRED": ("Reconnecting to the PC…", true),
        "KVM_NOT_PAIRED": ("This box has no USB stick yet. You can still watch the screen.", false),
        "KVM_PAIR_REQUIRED": ("The USB stick isn't paired with this box.", false),
        "KVM_AUTH_REQUIRED": ("The USB stick refused this box. Pair it again.", false),
        "KVM_KEY_UNSUPPORTED": ("The USB stick's software is too old for this key. Update it.", false),
        "KVM_ACTION_UNSUPPORTED": ("The USB stick's software is too old for this. Update it.", false),
        "KVM_KEYS_ONLY": ("The PC is in its BIOS, which only listens to keys. Use the arrows and Enter.", false),
        "KVM_POWER_DID_NOT_WAKE": ("The PC did not wake up. Add the power cable or its network address under \"Turning the PC on\" in the box settings.", false),
        "KVM_TEXT_LAYOUT_UNSUPPORTED": ("The USB stick can't type one of these characters.", false),
        "KVM_CAPTURE_NO_FRAME": ("No picture. Check the HDMI cable and that the PC is on.", true),
        "KVM_CAPTURE_START_FAILED": ("The capture card didn't start. Unplug it and plug it in again.", true),
        "KVM_ACCESS_ENDED": ("You no longer have access to this box.", false),
        "KVM_GUEST_NOT_ALLOWED": ("Only the owner of this box can do that.", false),
        "KVM_POWER_ALREADY_ON": ("The PC is already on.", false),
        "KVM_POWER_ALREADY_OFF": ("The PC is already off or asleep.", false),
        "KVM_POWER_BUSY": ("The box is still busy with the last power action.", false),
        "KVM_POWER_NO_WAY_ON": ("The box cannot turn this PC on yet. Set it up under \"Turning the PC on\" in the box settings.", false),
        "KVM_POWER_NO_CABLE": ("This needs the power cable.", false),
        "KVM_POWER_STICK_NEEDED": ("The USB stick doesn't answer, so the box can't tell if the PC is on.", false),
        "KVM_POWER_STILL_ON": ("The PC did not turn off. It may be asking about open programs. Look at its screen.", false),
        "KVM_POWER_CABLE_FAILED": ("The box could not use the power cable.", false),
        "KVM_POWER_WAKE_FAILED": ("The wake-up message could not be sent.", false),
        "KVM_POWER_BAD_ADDRESS": ("A network address looks like 01:23:45:67:89:ab.", false),
        "KVM_POWER_UNSURE": ("The box can't see whether the PC is on.", false),
        "KVM_CAPTURE_DEVICE_NOT_FOUND": ("The box can't find its capture card.", true),
        // What the box types and reads by itself (list of programs, ready-made actions).
        "KVM_RUN_BUSY": ("The box is still typing something else on the PC. Wait until it is done.", false),
        "KVM_RUN_STOPPED": ("The box stopped before it finished. Look at the PC's screen before you try again.", false),
        "KVM_READ_EMPTY": ("The list is not on the picture. Is the PC signed in? Look at its screen.", false),
        "KVM_READ_FAILED": ("The box could not read the picture. Try again.", false),
        "KVM_READ_UNAVAILABLE": ("This box cannot read text from the picture yet. Update the box, or read the list on the PC's screen.", false),
        "KVM_RECIPE_UNKNOWN": ("This box's software is too old for this. Update the box.", false),
        // Not in the phone's list: the stick has no power while the PC is off.
        "KVM_UNREACHABLE": ("The USB stick doesn't answer. Is the PC on?", true),
    ]

    /// Every box code in a text, in the order it appears. The box puts the
    /// stick's code inside the error text: {code:"KVM_ACTION_REFUSED",
    /// error:"KVM_TAKEN_OVER: ..."}.
    static func codes(in text: String) -> [String] {
        var found: [String] = []
        var rest = Substring(text)
        while let start = rest.range(of: "KVM_") {
            let tail = rest[start.lowerBound...]
            let code = tail.prefix { $0 == "_" || ($0.isASCII && ($0.isUppercase || $0.isNumber)) }
            found.append(String(code))
            rest = tail.dropFirst(code.count)
        }
        return found
    }

    static func from(text: String) -> BoxProblem {
        let all = codes(in: text)
        if let code = all.first(where: { known[$0] != nil }), let entry = known[code] {
            return BoxProblem(code: code, message: entry.0, retry: entry.1)
        }
        if let code = all.first {
            return BoxProblem(code: code, message: "The box could not do that.", retry: false)
        }
        return BoxProblem(code: noAnswer, message: "The box didn't answer. Check its power and Wi-Fi.", retry: true)
    }

    static func from(_ error: Error) -> BoxProblem {
        if let agent = error as? AgentError {
            return from(text: "\(agent.message) \(agent.code ?? "")")
        }
        return from(text: "")
    }
}

/// GET /kvm/screen: what the capture card sees.
struct BoxScreen: Decodable, Equatable {
    var picture: Bool?
    var kind: String?       // none, black, bios, picture
    var activity: String?   // busy, idle
    var idleSec: Int?
    var busySec: Int?

    /// "Idle 12 min", "Busy 40 s", "Black screen", "In BIOS · idle 2 min", "No picture".
    var label: String {
        let time: String? = {
            switch activity {
            case "idle": return "idle \(BoxScreen.span(idleSec ?? 0))"
            case "busy": return "busy \(BoxScreen.span(busySec ?? 0))"
            default: return nil
            }
        }()
        let first: String?
        switch kind {
        case "black": first = "Black screen"
        case "bios": first = "In BIOS"
        case "picture": first = nil
        default: return "No picture"
        }
        let text = [first, time].compactMap { $0 }.joined(separator: " · ")
        return text.isEmpty ? "Picture" : text.prefix(1).uppercased() + text.dropFirst()
    }

    static func span(_ seconds: Int) -> String {
        if seconds < 60 { return "\(max(0, seconds)) s" }
        if seconds < 3600 { return "\(seconds / 60) min" }
        return "\(seconds / 3600) h \((seconds % 3600) / 60) min"
    }
}

/// One ready-made action of the box (GET /kvm/recipes).
struct BoxRecipe: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
    var group: String?
    /// The text the box will type; shown before the run.
    var typed: String?
}

/// GET /kvm/power.
struct BoxPower: Decodable, Equatable {
    var pc: String?         // on | off | unknown
    var canOn: Bool?
    var canForce: Bool?
    var canRestart: Bool?
    var doing: String?
    var problem: String?
}

struct BoxICE: Decodable {
    let iceServers: [RemoteRuntimeICEServer]?
}

extension AgentClient {
    /// Does this machine have a PC behind it? True when /kvm/status answers,
    /// or refuses for a reason only a set-up box gives (the PC is off, the
    /// stick waits for its button…). A machine without a USB stick says
    /// KVM_NOT_PAIRED and is not offered.
    func boxShowsPC() async -> Bool {
        do {
            _ = try await boxRequest("GET", path: "/kvm/status")
            return true
        } catch {
            let codes = BoxProblem.codes(in: (error as? AgentError)?.message ?? "")
            return !codes.isEmpty && !codes.contains("KVM_NOT_PAIRED")
        }
    }

    /// True when some device holds the keys of the PC right now.
    func boxKeysHeld() async throws -> Bool {
        let data = try await boxRequest("GET", path: "/kvm/status")
        let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        let input = reply?["input"] as? [String: Any]
        return input?["leaseActive"] as? Bool ?? false
    }

    /// Starts the capture card. Works without the USB stick.
    func boxStartPicture() async throws {
        _ = try await boxRequest("POST", path: "/kvm/view", jsonBody: [:])
    }

    func boxICE() async throws -> BoxICE {
        try JSONDecoder().decode(BoxICE.self, from: try await boxRequest("GET", path: "/kvm/ice"))
    }

    /// Sends our finished offer and returns the box's answer.
    func boxLiveAnswer(offer: String) async throws -> String {
        let data = try await boxRequest("POST", path: "/kvm/live", jsonBody: ["offer": offer])
        let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let answer = reply?["answer"] as? String, !answer.isEmpty else {
            throw AgentError(message: "KVM_LIVE_UNAVAILABLE: the box sent no answer")
        }
        return answer
    }

    /// Takes the keys. Whoever asks last has them.
    func boxTakeKeys() async throws -> String {
        let data = try await boxRequest("POST", path: "/kvm/session/open", jsonBody: [:])
        let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let id = reply?["sessionId"] as? String, !id.isEmpty else {
            throw AgentError(message: "KVM_LEASE_REQUIRED: the box gave no control")
        }
        return id
    }

    func boxKeepKeys(_ id: String) async throws {
        _ = try await boxRequest("POST", path: "/kvm/session/heartbeat", jsonBody: ["sessionId": id])
    }

    /// Gives the keys back. Only call this while this device holds them: the
    /// box ends control for whoever has it.
    func boxGiveKeysBack() async {
        _ = try? await boxRequest("POST", path: "/kvm/session/close", jsonBody: [:])
    }

    func boxPressKey(_ key: String, keys id: String) async throws {
        _ = try await boxRequest("POST", path: "/kvm/action", jsonBody: ["sessionId": id, "kind": "key", "key": key])
    }

    func boxScreen() async throws -> BoxScreen {
        try JSONDecoder().decode(BoxScreen.self, from: try await boxRequest("GET", path: "/kvm/screen"))
    }

    func boxPower() async throws -> BoxPower {
        try JSONDecoder().decode(BoxPower.self, from: try await boxRequest("GET", path: "/kvm/power"))
    }

    /// `action`: on, off, restart or force_off.
    func boxSetPower(_ action: String, sure: Bool = false) async throws {
        _ = try await boxRequest("POST", path: "/kvm/power", jsonBody: ["do": action, "sure": sure])
    }

    func boxRecipes() async throws -> [BoxRecipe] {
        struct Reply: Decodable { let recipes: [BoxRecipe]? }
        let data = try await boxRequest("GET", path: "/kvm/recipes")
        return try JSONDecoder().decode(Reply.self, from: data).recipes ?? []
    }

    func boxRun(recipe id: String) async throws {
        _ = try await boxRequest("POST", path: "/kvm/run", jsonBody: ["recipe": id])
    }
}
