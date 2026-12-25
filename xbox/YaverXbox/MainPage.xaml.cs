using System;
using System.Net.Http;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Windows.Data.Json;
using Windows.Security.Credentials;
using Windows.Storage.Streams;
using Windows.System;
using Windows.UI.Xaml;
using Windows.UI.Xaml.Controls;
using Windows.UI.Xaml.Input;
using Windows.UI.Xaml.Media.Imaging;
using YaverXbox.Services;

namespace YaverXbox
{
    public sealed partial class MainPage : Page
    {
        private const string VaultResource = "io.yaver.xbox.session";
        private readonly YaverApiClient api = new YaverApiClient();
        private CancellationTokenSource polling;
        private string token;
        private MachineRow selectedMachine;
        private RelayRoute relay;
        private CancellationTokenSource pcLoop;
        private string keysId;
        private bool keysTakenByOther;

        public MainPage()
        {
            InitializeComponent();
            Loaded += async (_, __) => await RestoreAsync();
        }

        public void Pause() { polling?.Cancel(); StopPc(); }
        public async void Resume()
        {
            if (!string.IsNullOrWhiteSpace(token)) await LoadMachinesAsync();
        }

        private async Task RestoreAsync()
        {
            try
            {
                var vault = new PasswordVault();
                var credential = vault.Retrieve(VaultResource, "session");
                credential.RetrievePassword();
                token = credential.Password;
            }
            catch { token = null; }

            if (string.IsNullOrWhiteSpace(token))
            {
                ShowSignedOut();
                StartSignInButton.Focus(FocusState.Programmatic);
                return;
            }
            await LoadMachinesAsync();
        }

        private async void StartSignIn_Click(object sender, RoutedEventArgs e)
        {
            polling?.Cancel();
            polling = new CancellationTokenSource();
            SetStatus("Requesting a secure device code…");
            try
            {
                var start = await api.StartDeviceCodeAsync();
                UserCodeText.Text = start.UserCode;
                VerifyUrlText.Text = "Open yaver.io/auth/device and enter this code";
                SetStatus("Waiting for approval on your trusted device…");
                token = await api.WaitForTokenAsync(start.DeviceCode, polling.Token);
                SaveToken(token);
                await LoadMachinesAsync();
            }
            catch (OperationCanceledException) { SetStatus("Sign-in paused."); }
            catch (Exception ex) { SetStatus("Sign-in unavailable: " + ex.Message); }
        }

        private async void RefreshMachines_Click(object sender, RoutedEventArgs e) => await LoadMachinesAsync();

        // ── The chosen PC: picture, keys, power (box product, 25.12.2026) ────

        private void MachineList_ItemClick(object sender, ItemClickEventArgs e)
        {
            var row = e.ClickedItem as MachineRow;
            if (row == null) return;
            StopPc();
            selectedMachine = row;
            PcTitle.Text = row.Name;
            PcPanel.Visibility = Visibility.Visible;
            PictureText.Text = "Getting the PC's picture…";
            PcPicture.Source = null;
            pcLoop = new CancellationTokenSource();
            var cancel = pcLoop.Token;
            _ = RunPcAsync(cancel);
            PictureFrame.Focus(FocusState.Programmatic);
        }

        private async Task RunPcAsync(CancellationToken cancel)
        {
            try { relay = relay ?? await api.GetRelayAsync(token); }
            catch (Exception ex) { PictureText.Text = "The box can't be reached: " + ex.Message; return; }
            try { await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Post, "/kvm/view", new JsonObject()); }
            catch (Exception ex) { PictureText.Text = BoxText(ex.Message); }
            var tick = 0;
            var misses = 0;
            while (!cancel.IsCancellationRequested)
            {
                try
                {
                    var bytes = await api.FrameAsync(token, selectedMachine, relay);
                    if (cancel.IsCancellationRequested) return;
                    if (bytes != null) { await ShowPictureAsync(bytes); misses = 0; }
                    else misses++;
                }
                catch { misses++; }
                if (misses >= 4) { PcPicture.Source = null; PictureText.Text = "No picture. Check the HDMI cable and that the PC is on."; }
                // Every 4 seconds: keep the keys and read the power state.
                if (tick++ % 4 == 0) { await KeepKeysAsync(); await LoadPowerAsync(); }
                try { await Task.Delay(1000, cancel); } catch (OperationCanceledException) { return; }
            }
        }

        private async Task ShowPictureAsync(byte[] bytes)
        {
            using (var stream = new InMemoryRandomAccessStream())
            {
                await stream.WriteAsync(bytes.AsBuffer());
                stream.Seek(0);
                var image = new BitmapImage();
                await image.SetSourceAsync(stream);
                PcPicture.Source = image;
                PictureText.Text = "";
            }
        }

        private void StopPc()
        {
            pcLoop?.Cancel();
            pcLoop = null;
            if (keysId != null && selectedMachine != null && relay != null)
            {
                keysId = null;
                var machine = selectedMachine;
                _ = api.BoxAsync(token, machine, relay, HttpMethod.Post, "/kvm/session/close", new JsonObject()).ContinueWith(_t => { });
            }
            keysId = null;
            keysTakenByOther = false;
        }

        private async Task KeepKeysAsync()
        {
            if (keysId == null) return;
            try
            {
                var body = new JsonObject { ["sessionId"] = JsonValue.CreateStringValue(keysId) };
                await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Post, "/kvm/session/heartbeat", body);
            }
            catch (Exception ex)
            {
                keysId = null;
                if (ex.Message.Contains("KVM_TAKEN_OVER")) keysTakenByOther = true;
                KeysText.Text = BoxText(ex.Message);
            }
        }

        private async Task<bool> HaveKeysAsync()
        {
            if (keysId != null) return true;
            try
            {
                var status = await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Get, "/kvm/status");
                var input = status.ContainsKey("input") && status["input"].ValueType == JsonValueType.Object ? status["input"].GetObject() : null;
                var held = input != null && input.ContainsKey("leaseActive") && input["leaseActive"].ValueType == JsonValueType.Boolean && input["leaseActive"].GetBoolean();
                if (held)
                {
                    keysTakenByOther = true;
                    KeysText.Text = "Another device controls this PC now.";
                    return false;
                }
                var opened = await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Post, "/kvm/session/open", new JsonObject());
                keysId = opened.ContainsKey("sessionId") && opened["sessionId"].ValueType == JsonValueType.String ? opened["sessionId"].GetString() : null;
                if (keysId == null) { KeysText.Text = "The box gave no control. Try again."; return false; }
                keysTakenByOther = false;
                KeysText.Text = "Keys: this Xbox. D-pad = arrows, A = Enter, B = Esc.";
                return true;
            }
            catch (Exception ex) { KeysText.Text = BoxText(ex.Message); return false; }
        }

        private async Task PressAsync(string key)
        {
            if (selectedMachine == null || relay == null) return;
            if (!await HaveKeysAsync()) return;
            try
            {
                var body = new JsonObject
                {
                    ["sessionId"] = JsonValue.CreateStringValue(keysId),
                    ["kind"] = JsonValue.CreateStringValue("key"),
                    ["key"] = JsonValue.CreateStringValue(key),
                };
                await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Post, "/kvm/action", body);
            }
            catch (Exception ex)
            {
                if (ex.Message.Contains("KVM_TAKEN_OVER") || ex.Message.Contains("KVM_LEASE_REQUIRED")) keysId = null;
                KeysText.Text = BoxText(ex.Message);
            }
        }

        private async void Picture_KeyDown(object sender, KeyRoutedEventArgs e)
        {
            string key = null;
            switch (e.Key)
            {
                case VirtualKey.GamepadDPadUp: case VirtualKey.Up: key = "up"; break;
                case VirtualKey.GamepadDPadDown: case VirtualKey.Down: key = "down"; break;
                case VirtualKey.GamepadDPadLeft: case VirtualKey.Left: key = "left"; break;
                case VirtualKey.GamepadDPadRight: case VirtualKey.Right: key = "right"; break;
                case VirtualKey.GamepadB: case VirtualKey.Escape: key = "esc"; break;
            }
            if (key == null) return;
            e.Handled = true;
            await PressAsync(key);
        }

        private async void Picture_Click(object sender, RoutedEventArgs e) => await PressAsync("enter");

        private async void Key_Click(object sender, RoutedEventArgs e)
        {
            var key = (sender as Button)?.Tag as string;
            if (!string.IsNullOrEmpty(key)) await PressAsync(key);
        }

        private async Task LoadPowerAsync()
        {
            try
            {
                var p = await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Get, "/kvm/power");
                string Str(string k) => p.ContainsKey(k) && p[k].ValueType == JsonValueType.String ? p[k].GetString() : "";
                bool Flag(string k, bool fallback) => p.ContainsKey(k) && p[k].ValueType == JsonValueType.Boolean ? p[k].GetBoolean() : fallback;
                PowerText.Text = Str("doing") == "restart" ? "The PC is restarting"
                    : Str("pc") == "on" ? "The PC is on"
                    : Str("pc") == "off" ? "The PC is off or asleep"
                    : "The box can't see whether the PC is on";
                TurnOnButton.IsEnabled = Flag("canOn", true);
                RestartButton.IsEnabled = Flag("canRestart", true);
                ForceOffButton.Visibility = Flag("canForce", false) ? Visibility.Visible : Visibility.Collapsed;
            }
            catch (Exception ex) { PowerText.Text = BoxText(ex.Message); }
        }

        private async void Power_Click(object sender, RoutedEventArgs e)
        {
            var action = (sender as Button)?.Tag as string;
            if (string.IsNullOrEmpty(action) || selectedMachine == null || relay == null) return;
            string title, text, yes;
            switch (action)
            {
                case "on": title = "Turn the PC on?"; text = "The box presses the PC's power button."; yes = "Turn on"; break;
                case "restart": title = "Restart the PC?"; text = "Open work on the PC may be lost."; yes = "Restart"; break;
                case "force_off": title = "Force the PC off?"; text = "The box holds the power button for 6 seconds. Open work on the PC is lost."; yes = "Force off"; break;
                default: title = "Turn the PC off?"; text = "Open work on the PC may be lost."; yes = "Turn off"; break;
            }
            if (!await AskAsync(title, text, yes)) return;
            await SetPowerAsync(action, false);
        }

        private async Task SetPowerAsync(string action, bool sure)
        {
            try
            {
                var body = new JsonObject { ["do"] = JsonValue.CreateStringValue(action), ["sure"] = JsonValue.CreateBooleanValue(sure) };
                await api.BoxAsync(token, selectedMachine, relay, HttpMethod.Post, "/kvm/power", body);
                PowerText.Text = action == "on" ? "Turning the PC on…" : action == "restart" ? "Restarting the PC. This can take two minutes." : "Turning the PC off…";
            }
            catch (Exception ex)
            {
                if (action == "on" && !sure && ex.Message.Contains("KVM_POWER_UNSURE"))
                {
                    if (await AskAsync("Is the PC off?", "The box can't see it. If the PC is on, this turns it off.", "It is off, turn it on"))
                        await SetPowerAsync("on", true);
                    return;
                }
                PowerText.Text = BoxText(ex.Message);
            }
        }

        private static async Task<bool> AskAsync(string title, string text, string yes)
        {
            var dialog = new ContentDialog
            {
                Title = title,
                Content = text,
                PrimaryButtonText = yes,
                CloseButtonText = "Cancel",
                DefaultButton = ContentDialogButton.Close,
            };
            return await dialog.ShowAsync() == ContentDialogResult.Primary;
        }

        /// The phone's words for the box's reasons (mobile/src/lib/pcRescue.ts).
        private static string BoxText(string message)
        {
            var m = Regex.Match(message ?? "", "KVM_[A-Z0-9_]+");
            if (!m.Success) return "The box didn't answer. Check its power and internet.";
            switch (m.Value)
            {
                case "KVM_LOCKED": return "The box is locked with its button. Nobody can see or control the PC until it is unlocked at the box.";
                case "KVM_TAKEN_OVER": return "Another device controls this PC now.";
                case "KVM_LOCAL_ARM_REQUIRED": return "Press the button on the USB stick to allow control for 60 seconds, or hold it for 3 seconds to always allow this box.";
                case "KVM_OFF": return "Remote control is switched off. Press the button on the USB stick to switch it on.";
                case "KVM_USB_NOT_READY": return "Waiting for the PC to see the USB stick. Is the PC starting?";
                case "KVM_NOT_PAIRED": return "This box has no USB stick yet. You can still watch the screen.";
                case "KVM_KEYS_ONLY": return "The PC is in its BIOS, which only listens to keys. Use the arrows and Enter.";
                case "KVM_CAPTURE_NO_FRAME": return "No picture. Check the HDMI cable and that the PC is on.";
                case "KVM_POWER_ALREADY_ON": return "The PC is already on.";
                case "KVM_POWER_ALREADY_OFF": return "The PC is already off or asleep.";
                case "KVM_POWER_BUSY": return "The box is still busy with the last power action.";
                case "KVM_POWER_NO_WAY_ON": return "The box cannot turn this PC on yet. Set it up under \"Turning the PC on\" in the box settings.";
                case "KVM_POWER_DID_NOT_WAKE": return "The PC did not wake up. Add the power cable or its network address under \"Turning the PC on\" in the box settings.";
                case "KVM_POWER_STILL_ON": return "The PC did not turn off. It may be asking about open programs. Look at its screen.";
                case "KVM_ACCESS_ENDED": return "You no longer have access to this box.";
                case "KVM_GUEST_NOT_ALLOWED": return "Only the owner of this box can do that.";
                default: return "The box could not do that.";
            }
        }

        private async Task LoadMachinesAsync()
        {
            SetStatus("Looking for your PCs…");
            try
            {
                MachineList.ItemsSource = await api.GetMachinesAsync(token);
                SignedOutPanel.Visibility = Visibility.Collapsed;
                SignedInPanel.Visibility = Visibility.Visible;
                SetStatus(MachineList.Items.Count == 0
                    ? "No box on your account yet. Add one with the Yaver app on your phone."
                    : MachineList.Items.Count + " PC(s) on your account.");
                MachineList.Focus(FocusState.Programmatic);
            }
            catch (UnauthorizedAccessException)
            {
                ForgetToken();
                ShowSignedOut();
                SetStatus("You were signed out. Approve this Xbox again.");
            }
            catch (Exception ex) { SetStatus("Your PCs can't be loaded: " + ex.Message); }
        }

        private void SignOut_Click(object sender, RoutedEventArgs e)
        {
            polling?.Cancel();
            ForgetToken();
            ShowSignedOut();
            SetStatus("Signed out. This Xbox no longer has access to your PCs.");
            StartSignInButton.Focus(FocusState.Programmatic);
        }

        private void SaveToken(string value)
        {
            ForgetToken();
            new PasswordVault().Add(new PasswordCredential(VaultResource, "session", value));
        }

        private void ForgetToken()
        {
            token = null;
            try
            {
                var vault = new PasswordVault();
                vault.Remove(vault.Retrieve(VaultResource, "session"));
            }
            catch { }
        }

        private void ShowSignedOut()
        {
            SignedOutPanel.Visibility = Visibility.Visible;
            SignedInPanel.Visibility = Visibility.Collapsed;
            StopPc();
            MachineList.ItemsSource = null;
            PcPanel.Visibility = Visibility.Collapsed;
            selectedMachine = null;
            relay = null;
        }

        private void SetStatus(string text) => StatusText.Text = text;
    }
}
