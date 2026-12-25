package io.yaver.wear.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import android.content.Intent
import androidx.lifecycle.lifecycleScope
import io.yaver.wear.Backend
import io.yaver.wear.BoxLifecycle
import io.yaver.wear.Dictation
import io.yaver.wear.Haptics
import io.yaver.wear.PhoneBridge
import io.yaver.wear.SessionClient
import io.yaver.wear.StandaloneStore
import io.yaver.wear.WatchProtocol
import io.yaver.wear.WatchState
import kotlinx.coroutines.launch

/**
 * The single Compose-hosting activity.
 *
 * Flow it drives:
 *   raise / tap record → system dictation → transcript →
 *   send over the DEFAULT phone-paired transport (PhoneBridge) →
 *   show a brief "On it" + haptic → async working → wake on summary (the
 *   ReplyListenerService delivers replies into WatchState even when this UI is
 *   backgrounded; while foregrounded the Compose tree just collects them).
 *
 * The watch NEVER blocks on the remote task. Dictation returns, we fire-and-
 * forget the turn, and the wrist is immediately interactive again.
 *
 * Transport policy: phone-paired first. If no phone node is reachable AND the
 * user has opted into standalone mode (StandaloneStore), fall back to
 * SessionClient — which drives a LIVE coding session via
 * POST /runner/session/turn (docs/yaver-watch-surface.md §4.2), NOT the
 * task-spawning /watch/turn. The standalone path holds a token; the phone-
 * paired path holds nothing.
 */
class MainActivity : ComponentActivity() {

    private lateinit var phoneBridge: PhoneBridge
    private lateinit var haptics: Haptics
    private lateinit var dictationLauncher: ActivityResultLauncher<Intent>
    private var sessionClient: SessionClient? = null

    /** The box this watch signed in to, or null (shows the sign-in prompt). */
    private val pcConfig = androidx.compose.runtime.mutableStateOf<io.yaver.wear.StandaloneEndpointConfig?>(null)

    /** The last transcript we tried to send — re-sent once a wake completes so
     *  the user doesn't have to speak it again after the box comes back. */
    private var pendingTranscript: String? = null

    /** When [pendingTranscript] was queued. A queued command older than
     *  [pendingTranscriptMaxAgeMs] is stale — the user has moved on — and is
     *  dropped instead of firing hours later at a freshly-woken box. */
    private var pendingTranscriptAt: Long = 0L
    private val pendingTranscriptMaxAgeMs: Long = 10 * 60 * 1000L

    private fun backend(): Backend = Backend(
        StandaloneStore.privateVpsUrl(this).ifEmpty { Backend.DEFAULT_CONVEX_ORIGIN },
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        phoneBridge = PhoneBridge(applicationContext)
        haptics = Haptics(applicationContext)
        WatchState.setAppearanceTheme(StandaloneStore.appearanceTheme(this))

        // Resolve the standalone session client once if the user has opted in
        // and has creds. If phone-paired is available, we won't use it — but
        // it's cheap to hold and ready as an instant fallback.
        if (StandaloneStore.isReady(this)) {
            sessionClient = SessionClient(
                endpointConfig = StandaloneStore.endpointConfig(this),
                bearerToken = StandaloneStore.token(this),
            )
            refreshStandaloneSessionOnLaunch()
            pcConfig.value = StandaloneStore.endpointConfig(this)
        }

        // Register the dictation result callback. On a good transcript we send a
        // turn; on cancel we drop back to idle.
        dictationLauncher = registerForActivityResult(Dictation.contract) { result ->
            val transcript = Dictation.parseResult(result.resultCode, result.data)
            if (transcript == null) {
                WatchState.setPhase(WatchState.Phase.Idle)
                WatchState.setLine("Didn't catch that")
                return@registerForActivityResult
            }
            onTranscript(transcript)
        }

        // The old SSH entry is out of the watch app (box product, 25.12.2026).
        setContent {
            WearApp(
                onRecord = { startDictation() },
                onConfirm = { token -> onConfirm(token, WatchProtocol.ConfirmReply.CONFIRM) },
                onCancel = { token -> onConfirm(token, WatchProtocol.ConfirmReply.CANCEL) },
                onIntent = { intent -> onIntent(intent) },
                onWake = { onWake() },
                onDismissWake = { BoxLifecycle.reset() },
                canRemoveDevice = StandaloneStore.isReady(this@MainActivity),
                onRemoveDevice = { removeStandaloneDevice() },
                onAppearance = { setAppearance(it) },
                privateVpsUrl = StandaloneStore.privateVpsUrl(this@MainActivity),
                onPrivateVps = { value ->
                    StandaloneStore.clear(this@MainActivity)
                    StandaloneStore.setPrivateVpsUrl(this@MainActivity, value)
                    sessionClient = null
                    pcConfig.value = null
                    WatchState.setLine("VPS saved — sign in again")
                },
                pcConfig = pcConfig.value,
                pcToken = StandaloneStore.token(this@MainActivity),
                backend = backend(),
                onSignedIn = { token, boxUrl ->
                    StandaloneStore.save(this@MainActivity, token = token, boxUrl = boxUrl)
                    StandaloneStore.setOptIn(this@MainActivity, true)
                    sessionClient = SessionClient(
                        endpointConfig = StandaloneStore.endpointConfig(this@MainActivity),
                        bearerToken = token,
                    )
                    pcConfig.value = StandaloneStore.endpointConfig(this@MainActivity)
                    haptics.success()
                },
            )
        }

        // Probe phone reachability once so the UI can hint standalone if needed.
        // Cheap, non-blocking — the record button works regardless.
        lifecycleScope.launch {
            val reachable = phoneBridge.isPhoneReachable()
            WatchState.setPhoneReachable(reachable)
            if (reachable) {
                runCatching { phoneBridge.syncAppearance() }
            } else {
                val token = StandaloneStore.token(this@MainActivity)
                if (token.isNotEmpty()) runCatching {
                    val saved = backend().loadAppearance(token)
                    WatchState.setAppearanceTheme(saved)
                    StandaloneStore.setAppearanceTheme(this@MainActivity, saved)
                }
            }
        }
    }

    private fun setAppearance(theme: String) {
        val next = if (theme == "light") "light" else "dark"
        val previous = WatchState.appearanceTheme.value
        WatchState.setAppearanceTheme(next)
        StandaloneStore.setAppearanceTheme(this, next)
        lifecycleScope.launch {
            val saved = runCatching {
                if (phoneBridge.isPhoneReachable()) {
                    phoneBridge.syncAppearance(next)
                    next
                } else {
                    val token = StandaloneStore.token(this@MainActivity)
                    if (token.isEmpty()) throw PhoneBridge.PhoneUnreachableException("Phone not reachable")
                    backend().saveAppearance(token, next)
                }
            }
            saved.onFailure {
                // The picker is optimistic so the wrist responds immediately,
                // but the durable setting is the cross-surface contract. A
                // failed phone/backend write must restore both the pixels and
                // cache instead of showing a value that will silently flip on
                // the next launch.
                WatchState.setAppearanceTheme(previous)
                StandaloneStore.setAppearanceTheme(this@MainActivity, previous)
                WatchState.setLine("Couldn't sync appearance — reconnect and try again")
            }
        }
    }

    /**
     * Netflix contract for standalone watches: extend the 1-year session every
     * launch so an opted-in wrist never re-prompts for OAuth. Extend-only — see
     * Backend.refreshSession for the no-rotation rationale. On the off chance the
     * server ever returns a rotated token, persist it back (keeping the existing
     * box URL + machine id). Fire-and-forget; any failure is a silent no-op.
     */
    private fun refreshStandaloneSessionOnLaunch() {
        val current = StandaloneStore.token(this)
        if (current.isEmpty()) return
        lifecycleScope.launch {
            val rotated = backend().refreshSession(current)
            if (!rotated.isNullOrEmpty() && rotated != current) {
                StandaloneStore.save(
                    ctx = this@MainActivity,
                    token = rotated,
                    boxUrl = StandaloneStore.boxUrl(this@MainActivity),
                    machineId = StandaloneStore.machineId(this@MainActivity),
                )
            }
        }
    }

    /** Tap / raise → launch system dictation. */
    private fun startDictation() {
        haptics.click()
        WatchState.listening()
        Dictation.launch(dictationLauncher, prompt = "What should Yaver do?")
    }

    private fun removeStandaloneDevice() {
        val token = StandaloneStore.token(this)
        if (token.isEmpty()) return
        haptics.click()
        WatchState.setPhase(WatchState.Phase.Working("remove-device"))
        WatchState.setLine("Removing box…")
        lifecycleScope.launch {
            try {
                backend().removeConfiguredDevice(
                    token = token,
                    boxUrl = StandaloneStore.boxUrl(this@MainActivity),
                    idHint = StandaloneStore.machineId(this@MainActivity),
                )
                StandaloneStore.clear(this@MainActivity)
                sessionClient = null
                pcConfig.value = null
                WatchState.setPhase(WatchState.Phase.Idle)
                WatchState.setLine("Box removed from Yaver")
                haptics.success()
            } catch (error: Throwable) {
                WatchState.setPhase(WatchState.Phase.Idle)
                WatchState.setLine(error.message ?: "Couldn't remove box")
                haptics.failure()
            }
        }
    }

    /** Got a transcript → echo it, fire-and-forget to the phone, stay snappy. */
    private fun onTranscript(transcript: String) {
        WatchState.sending(transcript)
        haptics.click()
        lifecycleScope.launch {
            try {
                if (phoneBridge.isPhoneReachable()) {
                    phoneBridge.sendTranscript(transcript)
                    // The actual reply (ack/working/summary) arrives async via
                    // ReplyListenerService → WatchState. Nothing to await here.
                } else {
                    // Phone not reachable — fall back to standalone SessionClient
                    // if the user has opted in + has creds.
                    val client = sessionClient
                    if (client == null) {
                        WatchState.setPhoneReachable(false)
                        WatchState.setPhase(WatchState.Phase.Idle)
                        WatchState.setLine("Phone not reachable")
                        haptics.failure()
                    } else {
                        // Drive the live session directly. The reply is
                        // synchronous (the endpoint waits + reads the pane),
                        // so we apply it right here. If the box is unreachable
                        // (self-parked), this surfaces "Box asleep — Wake".
                        val reply = client.sendText(transcript)
                        applyStandaloneReply(reply, retryTranscript = transcript)
                    }
                }
            } catch (_: PhoneBridge.PhoneUnreachableException) {
                fallBackOrFail(transcript, isChoice = false)
            } catch (_: Throwable) {
                WatchState.setPhase(WatchState.Phase.Idle)
                WatchState.setLine("Couldn't send")
                haptics.failure()
            }
        }
    }

    /** Confirm / cancel a confirm-needed prompt. */
    private fun onConfirm(token: String, reply: WatchProtocol.ConfirmReply) {
        haptics.click()
        WatchState.setPhase(WatchState.Phase.Idle)
        WatchState.setLine(
            if (reply == WatchProtocol.ConfirmReply.CONFIRM) "Confirmed" else "Cancelled"
        )
        lifecycleScope.launch {
            try {
                if (phoneBridge.isPhoneReachable()) {
                    phoneBridge.sendConfirm(token, reply)
                } else {
                    val client = sessionClient
                    if (client == null) {
                        WatchState.setLine("Phone not reachable")
                        haptics.failure()
                    } else {
                        // Session choice: confirm → "1", cancel → "2".
                        val r = client.sendConfirm(reply)
                        applyStandaloneReply(r, retryTranscript = null)
                    }
                }
            } catch (_: Throwable) {
                WatchState.setLine("Couldn't send")
                haptics.failure()
            }
        }
    }

    /** A fixed one-tap intent (run-tests / deploy / status). */
    private fun onIntent(intent: WatchProtocol.FixedIntent) {
        haptics.click()
        WatchState.setPhase(WatchState.Phase.Sending)
        WatchState.setLine(intent.wire.replace('-', ' '))
        lifecycleScope.launch {
            try {
                if (phoneBridge.isPhoneReachable()) {
                    phoneBridge.sendIntent(intent)
                } else {
                    val client = sessionClient
                    if (client == null) {
                        WatchState.setPhase(WatchState.Phase.Idle)
                        WatchState.setLine("Phone not reachable")
                        haptics.failure()
                    } else {
                        // Expand the intent to a transcript and send as a session prompt.
                        val text = intentToTranscript(intent)
                        val r = client.sendText(text)
                        applyStandaloneReply(r, retryTranscript = text)
                    }
                }
            } catch (_: Throwable) {
                WatchState.setPhase(WatchState.Phase.Idle)
                WatchState.setLine("Phone not reachable")
                haptics.failure()
            }
        }
    }

    /** Fall back to standalone when the phone is unreachable, or surface the error. */
    private fun fallBackOrFail(transcript: String, isChoice: Boolean) {
        val client = sessionClient
        if (client == null) {
            WatchState.setPhoneReachable(false)
            WatchState.setPhase(WatchState.Phase.Idle)
            WatchState.setLine("Phone not reachable")
            haptics.failure()
        } else {
            lifecycleScope.launch {
                val r = client.sendText(transcript)
                applyStandaloneReply(r, retryTranscript = transcript)
            }
        }
    }

    /**
     * Apply a standalone (box) reply. If the box was unreachable — a self-parked
     * managed box — don't show a bare error: surface "Box asleep — Wake" and
     * remember the transcript so we can re-send it once the box comes back.
     */
    private fun applyStandaloneReply(reply: WatchProtocol.Reply, retryTranscript: String?) {
        if (reply is WatchProtocol.Reply.Error && reply.boxUnreachable) {
            pendingTranscript = retryTranscript
            pendingTranscriptAt = System.currentTimeMillis()
            WatchState.setPhase(WatchState.Phase.Idle)
            BoxLifecycle.markAsleep()
            haptics.failure()
            return
        }
        WatchState.applyReply(reply)
        Haptics(applicationContext).fire(WatchState.hapticFor(reply))
    }

    /**
     * Wake a self-parked box. The watch can't reach the control plane, so it
     * routes the intent to the paired phone (a wake turn on Data Layer PATH_TURN); the phone
     * runs the real resume. We then drive the wrist progress ladder by polling
     * the box's /health (see [BoxLifecycle]). If no phone is reachable, tell the
     * user to open Yaver on their phone.
     */
    private fun onWake() {
        haptics.click()
        lifecycleScope.launch {
            try {
                if (!phoneBridge.isPhoneReachable()) {
                    BoxLifecycle.markPhoneNeeded()
                    haptics.failure()
                    return@launch
                }
                phoneBridge.sendWakeBox(StandaloneStore.machineId(applicationContext))
                // Drive the ladder. Use the standalone box URL for the /health
                // confirmation when we have one (null in pure phone-paired mode).
                val boxUrl = StandaloneStore.boxUrl(this@MainActivity).takeIf { it.isNotEmpty() }
                BoxLifecycle.startWake(
                    scope = lifecycleScope,
                    boxBaseUrl = boxUrl,
                    onReady = {
                        haptics.success()
                        // Re-send the command the box missed while it was asleep —
                        // but only while it is still fresh. A transcript queued
                        // before a long/retried wake is stale; the user has moved
                        // on and firing it hours later would surprise them.
                        val t = pendingTranscript
                        val age = System.currentTimeMillis() - pendingTranscriptAt
                        pendingTranscript = null
                        pendingTranscriptAt = 0L
                        if (t != null && age <= pendingTranscriptMaxAgeMs) {
                            onTranscript(t)
                        }
                    },
                    onTimeout = {
                        // The wake never completed — drop the queued command so it
                        // can't fire at a later, unrelated wake. Speak again.
                        pendingTranscript = null
                        pendingTranscriptAt = 0L
                        haptics.failure()
                    },
                )
            } catch (_: PhoneBridge.PhoneUnreachableException) {
                BoxLifecycle.markPhoneNeeded()
                haptics.failure()
            } catch (_: Throwable) {
                BoxLifecycle.markAsleep()
                haptics.failure()
            }
        }
    }

    /** Expand a complication intent to a transcript (mirrors watch_risk.go). */
    private fun intentToTranscript(intent: WatchProtocol.FixedIntent): String =
        when (intent) {
            WatchProtocol.FixedIntent.RUN_TESTS ->
                "run the tests on the primary device and tell me if they pass"
            WatchProtocol.FixedIntent.DEPLOY -> "deploy"
            WatchProtocol.FixedIntent.STATUS -> "give me a one-line status of the current work"
        }
}
