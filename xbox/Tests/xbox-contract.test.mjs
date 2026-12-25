import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const manifest = read("YaverXbox/Package.appxmanifest");
const client = read("YaverXbox/Services/YaverApiClient.cs");
const page = read("YaverXbox/MainPage.xaml");
const packageWorkflow = fs.readFileSync(path.resolve(root, "..", ".github/workflows/xbox-store-package.yml"), "utf8");

assert.match(manifest, /TargetDeviceFamily Name="Windows\.Xbox"/);
assert.doesNotMatch(manifest, /runFullTrust|broadFileSystemAccess/);
assert.doesNotMatch(manifest, /privateNetworkClientServer/);
assert.match(client, /\/auth\/device-code/);
assert.match(client, /\/auth\/device-code\/claim/);
assert.match(client, /\/devices\/list/);
assert.match(client, /controlPlaneStatus/);
assert.match(client, /sign-in needed/);
assert.match(client, /reporting · no relay path/);
assert.match(client, /\/config/);
assert.match(client, /\/tasks/);
assert.match(client, /\/vibing\/preview\/clip\//);
assert.match(client, /X-Relay-Password/);
assert.match(client, /PasswordVault|X-Yaver-Surface/);
assert.match(client, /Too many sign-in attempts/);
assert.doesNotMatch(page, /WebView|PasswordBox/);
assert.match(page, /Start sign-in/);
// Box product (25.12.2026): the PCs, the chosen PC's picture, keys and power.
const code = read("YaverXbox/MainPage.xaml.cs");
assert.match(page, /Your PCs/);
assert.match(page, /x:Name="PcPicture"/);
assert.match(page, /Click="Power_Click"/);
assert.doesNotMatch(page, /Verified tasks|MediaElement/);
assert.doesNotMatch(page, /Full task and preview controls follow/);
assert.match(page, /ItemClick="MachineList_ItemClick"/);
assert.match(client, /\/capture\/frame\.jpg/);
for (const route of ["/kvm/view", "/kvm/status", "/kvm/session/open", "/kvm/session/heartbeat", "/kvm/session/close", "/kvm/action", "/kvm/power"]) {
  assert.ok(code.includes(`"${route}"`), `MainPage calls ${route}`);
}
assert.match(code, /KVM_POWER_UNSURE/);
assert.match(code, /ContentDialog/);
assert.doesNotMatch(page + code, /\b(KVM|lease|token|agent|runner|session)\b[^"]*"\s*\/>/i);
assert.match(packageWorkflow, /UapAppxPackageBuildMode=StoreUpload/);
assert.match(packageWorkflow, /AppxPackageSigningEnabled=false/);
assert.match(packageWorkflow, /BUILD YAVER XBOX/);
assert.match(packageWorkflow, /XBOX_DISPLAY_NAME/);
assert.match(packageWorkflow, /Properties\.DisplayName = \$env:XBOX_DISPLAY_NAME/);
assert.match(packageWorkflow, /VisualElements\.DisplayName = \$env:XBOX_DISPLAY_NAME/);
assert.match(packageWorkflow, /Inspect the built Store upload/);
assert.match(packageWorkflow, /Windows[.]Xbox/);
assert.doesNotMatch(packageWorkflow, /microsoft-store-submission|ALLOW_SUBMIT|submit.*Partner Center/i);

console.log("ok — Yaver Xbox identity, auth, least-privilege, PC screen/keys/power, and manual Store package contract");
