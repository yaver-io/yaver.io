package io.yaver.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.yaver.tv.AgentError
import io.yaver.tv.MachineRegistry
import io.yaver.tv.RegisteredDevice
import io.yaver.tv.TvStore
import kotlinx.coroutines.launch

/**
 * MachinePickerScreen — the account's PCs (one Yaver box each), as a grid:
 * Chosen (blue), Online (green), Same network only (orange), Offline (gray).
 * With no PC chosen yet it is the home screen (isHome: no Back, Sign out
 * here). Choosing a PC opens its screen. Mirrors
 * tvos/YaverTV/Views/MachinePickerView.swift.
 *
 * There is no Wake here: a box is woken by nobody, and the PC is turned on
 * from the PC's screen, through its box.
 */
@Composable
fun MachinePickerScreen(store: TvStore, nav: NavHostController, isHome: Boolean = false) {
    val scope = rememberCoroutineScope()
    val token by store.token.collectAsState()
    val devices by store.devices.collectAsState()
    val boxes by store.boxes.collectAsState()
    val selectedBox by store.selectedBox.collectAsState()
    val settings by store.settings.collectAsState()

    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var removingId by remember { mutableStateOf<String?>(null) }

    suspend fun reload() {
        loading = true
        error = null
        try {
            store.refreshDevices()
        } catch (e: Throwable) {
            error = e.message ?: "Couldn't load your PCs. Check this TV's internet."
        } finally {
            loading = false
        }
    }

    LaunchedEffect(Unit) { reload() }

    Column(
        modifier = Modifier.fillMaxSize().background(TvColors.Bg).padding(48.dp),
        verticalArrangement = Arrangement.spacedBy(28.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (isHome) {
                    Text("Your PCs", color = TvColors.TextPrimary, fontSize = 44.sp, fontWeight = FontWeight.Black)
                    Text("Choose a PC to see its screen.", color = TvColors.TextSecondary, fontSize = 18.sp)
                } else {
                    BackBar(title = "Your PCs", subtitle = "Choose a PC to see its screen.", onBack = { nav.popBackStack() })
                }
            }
            TvTextButton(label = "Refresh", onClick = { scope.launch { reload() } })
            TvTextButton(label = "Type the box's address", onClick = { nav.navigate(Routes.ADD_BOX) })
            if (isHome) TvTextButton(label = "Sign out", danger = true, onClick = { store.signOut() })
        }

        error?.let { ErrorPanel(message = it, onRetry = { scope.launch { reload() } }) }

        val allRows = devices.ifEmpty {
            boxes.map { b ->
                RegisteredDevice(
                    deviceId = b.id,
                    name = b.name,
                    alias = b.alias,
                    machineId = b.machineId,
                )
            }
        }
        val rows = allRows

        if (!loading && rows.isEmpty()) {
            Text(
                "No box on your account yet. Add a box with the Yaver app on your phone. It shows up here.",
                color = TvColors.TextSecondary,
                fontSize = 19.sp,
            )
        }

        LazyVerticalGrid(
            columns = GridCells.Fixed(4),
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(20.dp),
            horizontalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            items(rows.sortedWith(compareByDescending<RegisteredDevice> { it.isOnline }.thenBy { it.name.lowercase() })) { device ->
                MachineCard(
                    device = device,
                    isSelected = device.deviceId == selectedBox?.id,
                    onSelect = {
                        store.selectBox(device.toBox(settings?.relayUrl, settings?.relayPassword))
                        // From the list as home, the home screen turns into
                        // this PC by itself; from "Other PCs", go back to it.
                        if (!isHome) nav.popBackStack()
                        nav.navigate(Routes.PC)
                    },
                    onRemove = {
                        scope.launch {
                            removingId = device.deviceId
                            try {
                                if (device.isManaged) {
                                    device.machineId?.let { MachineRegistry.decommissionCloudMachine(it, token) }
                                } else {
                                    MachineRegistry.removeDevice(device.deviceId, token)
                                }
                                store.removeBox(device.deviceId)
                            } catch (e: Throwable) {
                                error = (e as? AgentError)?.message ?: (e.message ?: "Couldn't remove this box.")
                            } finally {
                                removingId = null
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun MachineCard(
    device: RegisteredDevice,
    isSelected: Boolean,
    onSelect: () -> Unit,
    onRemove: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val now = System.currentTimeMillis()

    val online = device.controlPlaneState?.let { it != "offline" }
        ?: (device.isOnline && (device.lastHeartbeat?.let { now - it < 15 * 60 * 1000 } ?: true))
    val badge: Pair<String, Color> = when {
        isSelected -> "Chosen" to TvColors.Blue
        device.needsAuth || device.controlPlaneState == "needs-auth" -> "Signed out" to TvColors.Orange
        online && device.relayConnected == false -> "Same network only" to TvColors.Orange
        online -> "Online" to TvColors.Green
        else -> "Offline" to TvColors.TextMuted
    }

    Column(
        modifier = Modifier
            .background(if (focused) TvColors.AccentSoft else TvColors.Card, RoundedCornerShape(18.dp))
            .padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("🖥", fontSize = 24.sp)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(device.name, color = TvColors.TextPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                device.alias?.let { Text("@$it", color = TvColors.TextSecondary, fontSize = 16.sp, maxLines = 1) }
            }
        }
        StatusChip(badge.first, badge.second)
        // The box's platform is the box's, not the PC's, so it is not shown.
        Text(
            device.agentVersion?.let { "Box $it" } ?: "Yaver box",
            color = TvColors.TextSecondary,
            fontSize = 15.sp,
            maxLines = 1,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TvTextButton(label = "Show screen", onClick = onSelect)
            TvTextButton(label = "Remove", danger = true, onClick = onRemove)
        }
    }
}
