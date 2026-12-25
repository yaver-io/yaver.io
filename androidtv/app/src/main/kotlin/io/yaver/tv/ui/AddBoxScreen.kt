package io.yaver.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.yaver.tv.TvStore

/**
 * AddBoxScreen — manual "type an address" box entry. Three fields (Name, LAN
 * host/IP, optional Machine ID enabling Wake) + Save (disabled on empty host).
 * Manual boxes get id = host, so they can never be addressed by
 * /devices/request-update. Mirrors tvos/YaverTV/AddBoxView.swift.
 */
@Composable
fun AddBoxScreen(store: TvStore, nav: NavHostController) {
    var name by remember { mutableStateOf("") }
    var host by remember { mutableStateOf("") }

    Column(
        modifier = Modifier.fillMaxSize().background(TvColors.Bg).padding(48.dp),
        verticalArrangement = Arrangement.spacedBy(28.dp),
    ) {
        BackBar(title = "Type the box's address", subtitle = "A box on the same network as this TV", onBack = { nav.popBackStack() })
        Text(
            "A box added with the Yaver app on your phone shows up in Your PCs by itself. Type an address only for a box on this network that the list does not show.",
            color = TvColors.TextSecondary,
            fontSize = 18.sp,
        )

        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text("Name (e.g. Office PC)") },
                singleLine = true,
                colors = fieldColors(),
            )
            OutlinedTextField(
                value = host,
                onValueChange = { host = it },
                label = { Text("Box address on this network (e.g. 192.168.1.20)") },
                singleLine = true,
                colors = fieldColors(),
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            TvTextButton(
                label = "Save",
                onClick = {
                    if (host.isNotBlank()) {
                        store.addBox(name, host, null)
                        nav.popBackStack()
                    }
                },
            )
            TvTextButton(label = "Cancel", onClick = { nav.popBackStack() })
        }
    }
}

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = TvColors.TextPrimary,
    unfocusedTextColor = TvColors.TextPrimary,
    focusedBorderColor = TvColors.Accent,
    unfocusedBorderColor = TvColors.Border,
)
