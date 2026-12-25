package io.yaver.wear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.CircularProgressIndicator
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import io.yaver.wear.Backend
import io.yaver.wear.StandaloneEndpointConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

// The PC behind the Yaver box, on the wrist (box product, 25.12.2026): is the
// PC on, turn it on, restart it. No picture. Same box route as the phone
// (mobile/app/pc-rescue.tsx) and the Apple Watch (watch/YaverWatch/PcPower.swift):
//
//   GET  /kvm/power → {pc, canOn, canRestart, doing, problem}
//   POST /kvm/power {do: on|restart, sure}
//
// Reach: the box this watch signed in to, at its address on the network, then
// through the account's relay when one is saved. Through the paired phone is
// not wired yet (needs a new message on the phone side, mobile/).

private object PcPowerClient {
    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .build()
    private val json = "application/json; charset=utf-8".toMediaType()

    class Refusal(message: String) : Exception(message)

    suspend fun call(cfg: StandaloneEndpointConfig, token: String, body: JSONObject?): JSONObject = withContext(Dispatchers.IO) {
        var last: Throwable = Refusal("The box didn't answer.")
        for (endpoint in cfg.endpoints("/kvm/power")) {
            val b = Request.Builder().url(endpoint.url)
                .header("Authorization", "Bearer $token")
                .header("X-Yaver-Surface", "wear")
            val req = if (body == null) b.get().build() else b.post(body.toString().toRequestBody(json)).build()
            try {
                http.newCall(req).execute().use { resp ->
                    val text = resp.body?.string().orEmpty()
                    val obj = runCatching { JSONObject(text) }.getOrNull() ?: JSONObject()
                    if (resp.isSuccessful) return@withContext obj
                    val code = obj.optString("code")
                    val err = obj.optString("error")
                    // A box that answered with a reason: stop here, do not try the relay.
                    if (code.isNotEmpty() || err.isNotEmpty()) {
                        throw Refusal(listOf(code, err).filter { it.isNotEmpty() }.joinToString(": "))
                    }
                    last = Refusal("The box answered ${resp.code}.")
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Refusal) {
                throw e
            } catch (e: Throwable) {
                last = e
            }
        }
        throw last
    }
}

/** What the wrist says after a refusal. Texts are the phone's (pcRescue.ts). */
private object PcPowerText {
    const val NOT_SURE = "KVM_POWER_UNSURE"
    private val known = mapOf(
        "KVM_LOCKED" to "The box is locked with its button.",
        "KVM_POWER_ALREADY_ON" to "The PC is already on.",
        "KVM_POWER_ALREADY_OFF" to "The PC is already off or asleep.",
        "KVM_POWER_BUSY" to "The box is still busy with the last power action.",
        "KVM_POWER_NO_WAY_ON" to "The box cannot turn this PC on yet. Set it up in the phone app.",
        "KVM_POWER_NO_CABLE" to "This needs the power cable.",
        "KVM_POWER_DID_NOT_WAKE" to "The PC did not wake up.",
        "KVM_POWER_STILL_ON" to "The PC did not turn off. Look at its screen.",
        "KVM_POWER_CABLE_FAILED" to "The box could not use the power cable.",
        "KVM_POWER_WAKE_FAILED" to "The wake-up message could not be sent.",
        "KVM_POWER_STICK_NEEDED" to "The USB stick doesn't answer.",
        "KVM_POWER_UNSURE" to "The box can't see whether the PC is on.",
        "KVM_ACCESS_ENDED" to "You no longer have access to this box.",
        "KVM_GUEST_NOT_ALLOWED" to "Only the owner of this box can do that.",
    )
    private val re = Regex("KVM_[A-Z0-9_]+")
    fun code(text: String?): String? = text?.let { re.find(it)?.value }
    fun message(text: String?): String = code(text)?.let { known[it] ?: "The box could not do that." }
        ?: "The box didn't answer. Check its power and internet."
}

private data class Ask(val prompt: String, val action: () -> Unit)

/** Is the PC on, Turn on, Restart — each action after a yes. */
@Composable
fun PcPowerScreen(cfg: StandaloneEndpointConfig, token: String, onSettings: () -> Unit) {
    val scope = rememberCoroutineScope()
    var pc by remember { mutableStateOf<JSONObject?>(null) }
    var line by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Ask?>(null) }

    LaunchedEffect(cfg) {
        while (isActive) {
            try {
                val o = PcPowerClient.call(cfg, token, null)
                pc = o
                line = o.optString("problem").takeIf { it.isNotEmpty() }?.let { PcPowerText.message(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                line = PcPowerText.message(e.message)
            }
            delay(10_000)
        }
    }

    fun set(action: String, sure: Boolean = false) {
        busy = true
        scope.launch {
            try {
                PcPowerClient.call(cfg, token, JSONObject().put("do", action).put("sure", sure))
                line = if (action == "on") "Turning the PC on…" else "Restarting the PC…"
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (PcPowerText.code(e.message) == PcPowerText.NOT_SURE && action == "on" && !sure) {
                    ask = Ask("Is the PC off? If it is on, this turns it off.") { set("on", true) }
                } else {
                    line = PcPowerText.message(e.message)
                }
            } finally {
                busy = false
            }
        }
    }

    val q = ask
    if (q != null) {
        ConfirmScreen(
            prompt = q.prompt,
            onConfirm = { ask = null; q.action() },
            onCancel = { ask = null },
        )
        return
    }

    val title = when {
        pc == null -> "Checking the PC…"
        pc?.optString("doing") == "restart" -> "Restarting"
        pc?.optString("pc") == "on" -> "PC is on"
        pc?.optString("pc") == "off" -> "PC is off"
        else -> "PC state unknown"
    }
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, textAlign = TextAlign.Center, style = MaterialTheme.typography.title3)
        line?.let {
            Text(it, textAlign = TextAlign.Center, style = MaterialTheme.typography.caption2, maxLines = 3)
        }
        Spacer(Modifier.height(6.dp))
        if (busy) {
            CircularProgressIndicator()
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (pc?.optBoolean("canOn", true) != false) {
                    Button(onClick = { ask = Ask("Turn the PC on?") { set("on") } }) { Text("On") }
                }
                if (pc?.optBoolean("canRestart", true) != false) {
                    Button(onClick = { ask = Ask("Restart the PC? Open work may be lost.") { set("restart") } }) { Text("Restart") }
                }
            }
        }
        Chip(label = { Text("Settings") }, onClick = onSettings, colors = ChipDefaults.secondaryChipColors())
    }
}

/**
 * Sign-in on the watch, then the box's address. Before 25.12.2026 the
 * device-code screen existed but nothing ever showed it, so a Wear watch
 * without the phone app could never reach a box.
 */
@Composable
fun BoxSignInScreen(backend: Backend, onDone: (token: String, boxUrl: String) -> Unit, onClose: () -> Unit) {
    var code by remember { mutableStateOf<Backend.DeviceCode?>(null) }
    var token by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }

    LaunchedEffect(attempt) {
        error = null
        code = null
        try {
            val c = backend.requestDeviceCode()
            code = c
            val t = backend.pollUntilApproved(c)
            if (t.isNullOrEmpty()) error = "The code ran out. Try again." else token = t
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            error = "Couldn't reach Yaver. Check the watch's internet."
        }
    }

    val t = token
    when {
        t != null -> BoxAddressScreen(onSave = { onDone(t, it) }, onClose = onClose)
        error != null -> Column(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Text(error!!, textAlign = TextAlign.Center, style = MaterialTheme.typography.caption1)
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Button(onClick = { attempt++ }) { Text("Again") }
                Button(onClick = onClose) { Text("Back") }
            }
        }
        code != null -> SignInScreen(deviceCode = code!!)
        else -> CircularProgressIndicator()
    }
}

@Composable
private fun BoxAddressScreen(onSave: (String) -> Unit, onClose: () -> Unit) {
    var draft by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    Column(
        modifier = Modifier.fillMaxSize().padding(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text("Box address", style = MaterialTheme.typography.title3)
        BasicTextField(
            value = draft,
            onValueChange = { draft = it; error = null },
            singleLine = true,
            textStyle = MaterialTheme.typography.caption1.copy(color = MaterialTheme.colors.onBackground),
            modifier = Modifier.background(MaterialTheme.colors.surface).padding(6.dp),
        )
        error?.let { Text(it, color = MaterialTheme.colors.error, style = MaterialTheme.typography.caption2) }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Button(onClick = {
                val url = boxUrlFrom(draft)
                if (url == null) error = "Type the box's address" else onSave(url)
            }) { Text("Save") }
            Button(onClick = onClose) { Text("Back") }
        }
        Text("The address the phone app shows for the box", style = MaterialTheme.typography.caption2, textAlign = TextAlign.Center)
    }
}

/** "192.168.1.20" → "http://192.168.1.20:18080"; a full URL is kept as typed. */
internal fun boxUrlFrom(typed: String): String? {
    val t = typed.trim().trimEnd('/')
    if (t.isEmpty() || t.contains(' ')) return null
    if (t.startsWith("http://") || t.startsWith("https://")) return t
    return if (t.contains(':')) "http://$t" else "http://$t:18080"
}
