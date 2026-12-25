package io.yaver.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.yaver.tv.BoxLifecycle
import io.yaver.tv.BoxTarget
import io.yaver.tv.TvStore
import kotlinx.coroutines.delay

/**
 * DashboardScreen — the TV's home for the box product (25.12.2026), the same
 * shape as tvos/YaverTV/Views/DashboardView.swift:
 *
 *  - no PC chosen yet → the list of PCs (MachinePickerScreen, as home);
 *  - a PC chosen → its card, "Show the PC's screen", and power with a yes.
 *
 * Chat, Vibing, Studio, SSH and Settings are out of the navigation; their
 * screens stay in the code until the old product is removed on its own.
 */
@Composable
fun DashboardScreen(store: TvStore, nav: NavHostController) {
    val scope = rememberCoroutineScope()
    val selectedBox by store.selectedBox.collectAsState()
    val autoConnecting by store.autoConnecting.collectAsState()
    val autoConnectTarget by store.autoConnectTarget.collectAsState()

    val lifecycle = remember { BoxLifecycle(scope) }
    val reachable by lifecycle.reachable.collectAsState()
    val clientBlocked by lifecycle.clientBlocked.collectAsState()

    // Whether the chosen box answers, checked when the choice changes.
    LaunchedEffect(selectedBox?.id) {
        selectedBox?.let { box ->
            lifecycle.refreshReachability(box)
            // Not answering on the address we have: look up a fresh one once.
            delay(2500)
            if (lifecycle.reachable.value == false) store.healReachability()
        }
    }

    // On launch, reconnect to the PC used last time and say which one.
    LaunchedEffect(Unit) { store.autoConnectOnLaunch() }

    if (selectedBox == null && !autoConnecting) {
        MachinePickerScreen(store = store, nav = nav, isHome = true)
        return
    }

    Column(
        modifier = Modifier.fillMaxSize().background(TvColors.Bg).verticalScroll(rememberScrollState()).padding(56.dp),
        verticalArrangement = Arrangement.spacedBy(32.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Yaver", color = TvColors.TextPrimary, fontSize = 48.sp, fontWeight = FontWeight.Black)
                Text(
                    selectedBox?.let { "PC: ${it.name}" } ?: "Finding your PC",
                    color = TvColors.TextSecondary,
                    fontSize = 20.sp,
                )
            }
            Spacer(Modifier.weight(1f))
            TvTextButton(label = "Sign out", danger = true, onClick = { store.signOut() })
        }

        val box = selectedBox
        if (box == null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                CircularProgressIndicator(modifier = Modifier.size(32.dp), color = TvColors.Accent, strokeWidth = 3.dp)
                Text(
                    autoConnectTarget?.let { "Connecting to $it…" } ?: "Looking for your PC…",
                    color = TvColors.TextPrimary,
                    fontSize = 26.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            TvTextButton(label = "Choose a PC myself", onClick = {
                store.cancelAutoConnect()
                nav.navigate(Routes.MACHINES)
            })
        } else {
            PcCard(box, reachable, onOtherPcs = { nav.navigate(Routes.MACHINES) })
            when {
                clientBlocked != null -> Notice("This TV blocked the connection", clientBlocked!!)
                reachable == false -> Notice(
                    "The box is not answering",
                    "${box.name} does not answer. Check the box's power and its internet. The PC itself may still be on.",
                )
            }
            TvTile(icon = "🖥", title = "Show the PC's screen", onClick = { nav.navigate(Routes.PC) })
            PcPowerPanel(store = store)
        }
    }
}

@Composable
private fun PcCard(box: BoxTarget, reachable: Boolean?, onOtherPcs: () -> Unit) {
    val (color, chip) = when (reachable) {
        true -> TvColors.Green to "Box online"
        false -> TvColors.Orange to "Box not answering"
        null -> TvColors.TextMuted to "Checking…"
    }
    Row(
        modifier = Modifier.fillMaxWidth().background(TvColors.Card, RoundedCornerShape(18.dp)).padding(24.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier.size(54.dp).background(color.copy(alpha = 0.16f), RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Text("🖥", fontSize = 28.sp)
        }
        Row(
            Modifier.padding(horizontal = 22.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(box.name, color = TvColors.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold, maxLines = 1)
            box.aliasLabel?.let { Text(it, color = TvColors.TextSecondary, fontSize = 19.sp, fontWeight = FontWeight.SemiBold) }
            StatusChip(chip, color)
        }
        Spacer(Modifier.weight(1f))
        TvTextButton(label = "Other PCs", onClick = onOtherPcs)
    }
}

@Composable
private fun Notice(title: String, text: String) {
    Column(
        modifier = Modifier.fillMaxWidth().background(TvColors.Card, RoundedCornerShape(20.dp)).padding(28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(title, color = TvColors.Orange, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Text(text, color = TvColors.TextSecondary, fontSize = 19.sp)
    }
}
