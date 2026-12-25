package io.yaver.tv.ui

import android.graphics.BitmapFactory
import android.view.KeyEvent as AndroidKeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.yaver.tv.AgentError
import io.yaver.tv.OpsClient
import io.yaver.tv.TvStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

// The PC behind a Yaver box, on the TV: its screen, its keys, its power.
// Same box routes as the phone (mobile/app/pc-rescue.tsx) and the Apple TV
// (tvos/YaverTV/Views/PCLiveView.swift); a box answers only the routes in
// desktop/agent/box_routes.go.
//
// Remote: arrows = arrow keys, OK = Enter, Back = Esc on the PC. Menu, Play/Pause
// or holding OK opens more keys, power and "Leave".
//
// The picture is single pictures from the capture card (GET /capture/frame.jpg,
// about one a second). Live video is not on this TV yet.

/** What the screen says after the box refuses something. Texts are the phone's
 *  (mobile/src/lib/pcRescue.ts, PROBLEMS); keep them in step. */
data class BoxProblem(val code: String, val message: String) {
    companion object {
        const val TAKEN_OVER = "KVM_TAKEN_OVER"
        const val RECONNECT = "KVM_LEASE_REQUIRED"
        const val NOT_SURE = "KVM_POWER_UNSURE"
        private const val POWER_ROW = "Turning the PC on"

        private val known = mapOf(
            "KVM_TAKEN_OVER" to "Another device controls this PC now.",
            "KVM_LOCAL_ARM_REQUIRED" to "Press the button on the USB stick to allow control for 60 seconds, or hold it for 3 seconds to always allow this box.",
            "KVM_OFF" to "Remote control is switched off. Press the button on the USB stick to switch it on.",
            "KVM_LOCKED" to "The box is locked with its button. Nobody can see or control the PC until it is unlocked at the box.",
            "KVM_USB_NOT_READY" to "Waiting for the PC to see the USB stick. Is the PC starting?",
            "KVM_LEASE_REQUIRED" to "Reconnecting to the PC…",
            "KVM_NOT_PAIRED" to "This box has no USB stick yet. You can still watch the screen.",
            "KVM_PAIR_REQUIRED" to "The USB stick isn't paired with this box.",
            "KVM_AUTH_REQUIRED" to "The USB stick refused this box. Pair it again.",
            "KVM_KEY_UNSUPPORTED" to "The USB stick's software is too old for this key. Update it.",
            "KVM_ACTION_UNSUPPORTED" to "The USB stick's software is too old for this. Update it.",
            "KVM_KEYS_ONLY" to "The PC is in its BIOS, which only listens to keys. Use the arrows and Enter.",
            "KVM_POWER_DID_NOT_WAKE" to "The PC did not wake up. Add the power cable or its network address under \"$POWER_ROW\" in the box settings.",
            "KVM_CAPTURE_NO_FRAME" to "No picture. Check the HDMI cable and that the PC is on.",
            "KVM_CAPTURE_START_FAILED" to "The capture card didn't start. Unplug it and plug it in again.",
            "KVM_ACCESS_ENDED" to "You no longer have access to this box.",
            "KVM_GUEST_NOT_ALLOWED" to "Only the owner of this box can do that.",
            "KVM_POWER_ALREADY_ON" to "The PC is already on.",
            "KVM_POWER_ALREADY_OFF" to "The PC is already off or asleep.",
            "KVM_POWER_BUSY" to "The box is still busy with the last power action.",
            "KVM_POWER_NO_WAY_ON" to "The box cannot turn this PC on yet. Set it up under \"$POWER_ROW\" in the box settings.",
            "KVM_POWER_NO_CABLE" to "This needs the power cable.",
            "KVM_POWER_STICK_NEEDED" to "The USB stick doesn't answer, so the box can't tell if the PC is on.",
            "KVM_POWER_STILL_ON" to "The PC did not turn off. It may be asking about open programs. Look at its screen.",
            "KVM_POWER_CABLE_FAILED" to "The box could not use the power cable.",
            "KVM_POWER_WAKE_FAILED" to "The wake-up message could not be sent.",
            "KVM_POWER_UNSURE" to "The box can't see whether the PC is on.",
            "KVM_CAPTURE_DEVICE_NOT_FOUND" to "The box can't find its capture card.",
            "KVM_RUN_BUSY" to "The box is still typing something else on the PC. Wait until it is done.",
            "KVM_UNREACHABLE" to "The USB stick doesn't answer. Is the PC on?",
        )

        private val codeRe = Regex("KVM_[A-Z0-9_]+")

        fun from(text: String?): BoxProblem {
            val codes = codeRe.findAll(text.orEmpty()).map { it.value }.toList()
            val code = codes.firstOrNull { it in known } ?: codes.firstOrNull()
            return when {
                code != null && code in known -> BoxProblem(code, known.getValue(code))
                code != null -> BoxProblem(code, "The box could not do that.")
                else -> BoxProblem("BOX_NO_ANSWER", "The box didn't answer. Check its power and Wi-Fi.")
            }
        }

        fun from(e: Throwable): BoxProblem = from((e as? AgentError)?.let { "${it.message} ${it.code.orEmpty()}" } ?: e.message)
    }
}

/** GET /kvm/power. */
data class BoxPower(val pc: String, val canOn: Boolean, val canForce: Boolean, val canRestart: Boolean, val doing: String, val problem: String) {
    companion object {
        fun from(o: JSONObject) = BoxPower(
            pc = o.optString("pc"), canOn = o.optBoolean("canOn", true), canForce = o.optBoolean("canForce", false),
            canRestart = o.optBoolean("canRestart", true), doing = o.optString("doing"), problem = o.optString("problem"),
        )
    }

    val title: String
        get() = when {
            doing == "restart" -> "The PC is restarting"
            pc == "on" -> "The PC is on"
            pc == "off" -> "The PC is off or asleep"
            else -> "The box can't see whether the PC is on"
        }
}

/** One question before a power action. */
private data class Ask(val title: String, val text: String, val yes: String, val action: () -> Unit)

private const val FORCE_TEXT = "The box holds the power button for 6 seconds. Open work on the PC is lost."

/** Power buttons with a yes for each; used on the home screen and in the PC screen. */
@Composable
fun PcPowerPanel(store: TvStore, modifier: Modifier = Modifier) {
    val box by store.selectedBox.collectAsState()
    val scope = rememberCoroutineScope()
    var power by remember { mutableStateOf<BoxPower?>(null) }
    var line by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Ask?>(null) }

    // Every 5 seconds while shown; each request has the client's time limits.
    LaunchedEffect(box?.id) {
        power = null
        line = null
        val current = box ?: return@LaunchedEffect
        val client = store.clientFor(current)
        while (isActive) {
            try {
                val p = BoxPower.from(client.box("GET", "/kvm/power"))
                power = p
                line = p.problem.takeIf { it.isNotEmpty() }?.let { BoxProblem.from(it).message }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                line = BoxProblem.from(e).message
            }
            delay(5000)
        }
    }

    fun set(action: String, sure: Boolean = false) {
        val current = box ?: return
        busy = true
        scope.launch {
            try {
                store.clientFor(current).box("POST", "/kvm/power", JSONObject().put("do", action).put("sure", sure))
                line = when (action) {
                    "on" -> "Turning the PC on…"
                    "restart" -> "Restarting the PC. This can take two minutes."
                    else -> "Turning the PC off…"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                val p = BoxProblem.from(e)
                if (p.code == BoxProblem.NOT_SURE && action == "on" && !sure) {
                    ask = Ask("Is the PC off?", "The box can't see it. If the PC is on, this turns it off.", "It is off, turn it on") { set("on", true) }
                } else {
                    line = p.message
                }
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = modifier.fillMaxWidth().background(TvColors.Card, RoundedCornerShape(18.dp)).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(power?.title ?: "Power", color = TvColors.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            if (power?.canOn != false) {
                TvTextButton(label = "Turn on", onClick = {
                    if (!busy) ask = Ask("Turn the PC on?", "The box presses the PC's power button.", "Turn on") { set("on") }
                })
            }
            if (power?.canRestart != false) {
                TvTextButton(label = "Restart", onClick = {
                    if (!busy) ask = Ask("Restart the PC?", "Open work on the PC may be lost.", "Restart") { set("restart") }
                })
            }
            TvTextButton(label = "Turn off", onClick = {
                if (!busy) ask = Ask("Turn the PC off?", "Open work on the PC may be lost.", "Turn off") { set("off") }
            })
            if (power?.canForce == true) {
                TvTextButton(label = "Force off", danger = true, onClick = {
                    if (!busy) ask = Ask("Force the PC off?", FORCE_TEXT, "Force off") { set("force_off") }
                })
            }
        }
        line?.let { Text(it, color = TvColors.TextSecondary, fontSize = 19.sp) }
    }

    ask?.let { q -> YesDialog(q) { ask = null } }
}

@Composable
private fun YesDialog(q: Ask, close: () -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(q.title) },
        text = { Text(q.text) },
        confirmButton = { TextButton(onClick = { close(); q.action() }) { Text(q.yes) } },
        dismissButton = { TextButton(onClick = close) { Text("Cancel") } },
    )
}

/** Who has the PC's keys. Only one device has them at a time. */
private sealed class Keys {
    object Checking : Keys()
    object Mine : Keys()
    object Free : Keys()
    object Other : Keys()
    data class Problem(val problem: BoxProblem) : Keys()
}

/** Holds the keys for this TV, the way the Apple TV does: take them when
 *  nobody has them; after another device took them, ask again only when a key
 *  is pressed here. Everything touching the keys runs one after the other. */
private class PcKeys(private val client: OpsClient, private val scope: CoroutineScope) {
    var keys by mutableStateOf<Keys>(Keys.Checking)
    var notice by mutableStateOf<String?>(null)
    private var id: String? = null
    private var wants = true
    private val line = Mutex()
    private var noticeAt = 0L

    fun say(text: String) {
        notice = text
        val at = System.currentTimeMillis()
        noticeAt = at
        scope.launch {
            delay(6000)
            if (noticeAt == at) notice = null
        }
    }

    private suspend fun held(): Boolean =
        client.box("GET", "/kvm/status").optJSONObject("input")?.optBoolean("leaseActive", false) == true

    private suspend fun take() {
        try {
            val sid = client.box("POST", "/kvm/session/open").optString("sessionId")
            if (sid.isEmpty()) throw AgentError("KVM_LEASE_REQUIRED: the box gave no control")
            id = sid
            keys = Keys.Mine
            wants = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            id = null
            keys = Keys.Problem(BoxProblem.from(e))
        }
    }

    /** Every 4 seconds: keep our keys, or see who has them. */
    suspend fun look() = line.withLock {
        val sid = id
        if (sid != null) {
            try {
                client.box("POST", "/kvm/session/heartbeat", JSONObject().put("sessionId", sid))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                id = null
                val p = BoxProblem.from(e)
                when (p.code) {
                    BoxProblem.TAKEN_OVER -> { keys = Keys.Other; wants = false }
                    BoxProblem.RECONNECT -> take()
                    else -> keys = Keys.Problem(p)
                }
            }
            return@withLock
        }
        try {
            when {
                held() -> { keys = Keys.Other; wants = false }
                wants -> take()
                else -> keys = Keys.Free
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            keys = Keys.Problem(BoxProblem.from(e))
        }
    }

    private suspend fun haveKeys(): Boolean {
        if (id != null) return true
        if (runCatching { held() }.getOrDefault(false)) {
            keys = Keys.Other
            wants = false
            say("Another device controls this PC now.")
            return false
        }
        wants = true
        take()
        (keys as? Keys.Problem)?.let { say(it.problem.message) }
        return id != null
    }

    fun press(key: String) {
        scope.launch {
            line.withLock { send(key, again = true) }
        }
    }

    private suspend fun send(key: String, again: Boolean) {
        if (!haveKeys()) return
        val sid = id ?: return
        try {
            client.box("POST", "/kvm/action", JSONObject().put("sessionId", sid).put("kind", "key").put("key", key))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            val p = BoxProblem.from(e)
            when {
                p.code == BoxProblem.TAKEN_OVER -> { id = null; keys = Keys.Other; wants = false; say(p.message) }
                p.code == BoxProblem.RECONNECT && again -> { id = null; send(key, again = false) }
                else -> say(p.message)
            }
        }
    }

    /** Gives the keys back; only while this TV holds them. */
    fun giveBack() {
        if (id == null) return
        id = null
        CoroutineScope(Dispatchers.IO).launch {
            runCatching { client.box("POST", "/kvm/session/close") }
        }
    }
}

/** Screen state of the capture card (GET /kvm/screen). */
private fun screenLabel(o: JSONObject?): String? {
    o ?: return null
    fun span(s: Int) = when {
        s < 60 -> "${maxOf(0, s)} s"
        s < 3600 -> "${s / 60} min"
        else -> "${s / 3600} h ${(s % 3600) / 60} min"
    }
    val time = when (o.optString("activity")) {
        "idle" -> "idle ${span(o.optInt("idleSec"))}"
        "busy" -> "busy ${span(o.optInt("busySec"))}"
        else -> null
    }
    val first = when (o.optString("kind")) {
        "black" -> "Black screen"
        "bios" -> "In BIOS"
        "picture" -> null
        else -> return "No picture"
    }
    val text = listOfNotNull(first, time).joinToString(" · ")
    return if (text.isEmpty()) "Picture" else text.replaceFirstChar { it.uppercase() }
}

@Composable
fun PcScreen(store: TvStore, nav: NavHostController) {
    val box by store.selectedBox.collectAsState()
    val current = box
    if (current == null) {
        LaunchedEffect(Unit) { nav.popBackStack() }
        return
    }
    val scope = rememberCoroutineScope()
    val client = remember(current.id) { store.clientFor(current) }
    val pcKeys = remember(current.id) { PcKeys(client, scope) }
    var picture by remember { mutableStateOf<ImageBitmap?>(null) }
    var pictureProblem by remember { mutableStateOf<String?>(null) }
    var screen by remember { mutableStateOf<String?>(null) }
    var more by remember { mutableStateOf(false) }
    var okDownAt by remember { mutableStateOf(0L) }
    val focus = remember { FocusRequester() }

    // Pictures: start the capture card, then about one picture a second.
    LaunchedEffect(current.id) {
        runCatching { client.box("POST", "/kvm/view") }.onFailure { pictureProblem = BoxProblem.from(it).message }
        var misses = 0
        while (isActive) {
            try {
                val bytes = client.captureFrame()
                val bitmap = bytes?.let { withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(it, 0, it.size) } }
                if (bitmap != null) {
                    picture = bitmap.asImageBitmap()
                    pictureProblem = null
                    misses = 0
                } else {
                    misses++
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                misses++
                if (misses % 6 == 0) {
                    // The capture card may have stopped; ask the box to start it again.
                    runCatching { client.box("POST", "/kvm/view") }.onFailure { pictureProblem = BoxProblem.from(it).message }
                }
            }
            if (misses >= 4) {
                picture = null
                if (pictureProblem == null) pictureProblem = "No picture. Check the HDMI cable and that the PC is on."
            }
            delay(800)
        }
    }
    // Keys and the screen line, every 4 seconds.
    LaunchedEffect(current.id) {
        while (isActive) {
            pcKeys.look()
            screen = runCatching { screenLabel(client.box("GET", "/kvm/screen")) }.getOrNull()
            delay(4000)
        }
    }
    DisposableEffect(current.id) { onDispose { pcKeys.giveBack() } }
    LaunchedEffect(more) { if (!more) runCatching { focus.requestFocus() } }

    // Back is Esc on the PC while the picture shows; it closes the panel when open.
    BackHandler(enabled = true) {
        if (more) more = false else pcKeys.press("esc")
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(focus)
            .onPreviewKeyEvent { ev ->
                if (more) return@onPreviewKeyEvent false
                val code = ev.key.nativeKeyCode
                val down = ev.type == KeyEventType.KeyDown
                val up = ev.type == KeyEventType.KeyUp
                val arrow = when (code) {
                    AndroidKeyEvent.KEYCODE_DPAD_UP -> "up"
                    AndroidKeyEvent.KEYCODE_DPAD_DOWN -> "down"
                    AndroidKeyEvent.KEYCODE_DPAD_LEFT -> "left"
                    AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> "right"
                    else -> null
                }
                when {
                    arrow != null -> { if (down) pcKeys.press(arrow); true }
                    code == AndroidKeyEvent.KEYCODE_DPAD_CENTER || code == AndroidKeyEvent.KEYCODE_ENTER -> {
                        // Short press = Enter; holding OK opens more.
                        if (down && okDownAt == 0L) okDownAt = System.currentTimeMillis()
                        if (up) {
                            val held = System.currentTimeMillis() - okDownAt
                            okDownAt = 0L
                            if (held >= 600) more = true else pcKeys.press("enter")
                        }
                        true
                    }
                    code == AndroidKeyEvent.KEYCODE_MENU || code == AndroidKeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                        if (up) more = true
                        true
                    }
                    else -> false
                }
            }
            .focusable(),
    ) {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                val bmp = picture
                if (bmp != null) {
                    Image(bitmap = bmp, contentDescription = "The PC's screen", contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                } else {
                    Text(pictureProblem ?: "Getting the PC's picture…", color = TvColors.White, fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            // Status line: which PC, who has the keys, what the screen shows.
            Row(
                Modifier.fillMaxWidth().background(TvColors.Card).heightIn(min = 72.dp).padding(horizontal = 48.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(28.dp),
            ) {
                Text(current.name, color = TvColors.TextPrimary, fontSize = 22.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Text(
                    pcKeys.notice ?: when (val k = pcKeys.keys) {
                        Keys.Checking -> "Keys: checking…"
                        Keys.Mine -> "Keys: this TV"
                        Keys.Free -> "Keys: nobody has them. Press a key to use this TV."
                        Keys.Other -> "Another device controls this PC."
                        is Keys.Problem -> k.problem.message
                    },
                    color = TvColors.TextSecondary, fontSize = 20.sp, maxLines = 2, modifier = Modifier.weight(1f),
                )
                screen?.let { Text(it, color = TvColors.TextSecondary, fontSize = 20.sp, maxLines = 1) }
                Text("Back: Esc · hold OK: more", color = TvColors.TextMuted, fontSize = 18.sp)
            }
        }
        if (more) {
            MorePanel(
                store = store,
                onKey = { pcKeys.press(it) },
                onBack = { more = false },
                onLeave = { more = false; nav.popBackStack() },
            )
        }
    }
}

@Composable
private fun MorePanel(store: TvStore, onKey: (String) -> Unit, onBack: () -> Unit, onLeave: () -> Unit) {
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f)), contentAlignment = Alignment.Center) {
        Column(
            Modifier.widthIn(max = 1100.dp).background(TvColors.Bg, RoundedCornerShape(18.dp)).padding(32.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Text("Keys", color = TvColors.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.weight(1f))
                TvTextButton(label = "Back to the PC", onClick = onBack)
                TvTextButton(label = "Leave", onClick = onLeave)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                listOf("esc" to "Esc", "f2" to "F2", "f12" to "F12", "delete" to "Del", "ctrl+alt+delete" to "Ctrl+Alt+Del").forEach { (key, label) ->
                    TvTextButton(label = label, onClick = { onKey(key) })
                }
            }
            PcPowerPanel(store = store)
        }
    }
}
