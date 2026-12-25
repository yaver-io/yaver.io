#include <Arduino.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <Update.h>
#include <USB.h>
#include <USBHIDKeyboard.h>
#include <USBHIDMouse.h>
#include <USBHIDSystemControl.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <class/hid/hid_device.h>
#include <esp32-hal-tinyusb.h>
#include <esp_system.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>
#ifdef YAVER_KVM_STICKS3
#include <M5Unified.h>
#endif

#ifndef YAVER_KVM_VERSION
#define YAVER_KVM_VERSION "dev"
#endif

// Two boards, one firmware. Both are ESP32-S3 with native USB OTG, so either
// enumerates as a real keyboard+mouse without a second MCU.
//   M5Stack AtomS3U:  button=GPIO41, RGB data=GPIO35, USB-A plug.
//   M5Stack M5StickS3: front button and screen through M5Unified, USB-C.
#ifdef YAVER_KVM_STICKS3
static constexpr const char *kBoard = "m5sticks3";
#else
static constexpr const char *kBoard = "atoms3u";
static constexpr uint8_t kArmButton = 41;
static constexpr uint8_t kLedPin = 35;
#endif
static constexpr uint16_t kPort = 8348;
static constexpr uint16_t kBeaconPort = 19838;
static constexpr uint32_t kArmMs = 60000;
static constexpr uint32_t kTrustHoldMs = 3000;
static constexpr uint32_t kEraseHoldMs = 8000;
static constexpr uint32_t kLeaseMaxMs = 10000;
static constexpr uint32_t kHeartbeatGraceMs = 1500;
static constexpr size_t kMaxTextBytes = 256;
// BIOS keyboard polling can miss a press shorter than one poll interval.
static constexpr uint32_t kKeyHoldMs = 30;
static constexpr uint32_t kTypeHoldMs = 10;
static constexpr uint32_t kTypeGapMs = 6;
static constexpr size_t kMaxStrokes = 64;
static constexpr uint32_t kRepeatEveryMs = 150;
static constexpr uint32_t kRepeatMaxMs = 120000;
static constexpr uint32_t kResumeRepeatMs = 30000;

// A BIOS only listens to a "boot keyboard", and the Arduino USB library announces
// a generic input device instead. The two hooks below (see --wrap in
// platformio.ini) correct that: the first marks our interface as a boot keyboard,
// the second sends the plain 8-byte keyboard report while the BIOS asks for it.
// Windows, macOS and Linux keep using the full reports with mouse and wheel.
static tinyusb_descriptor_cb_t hidDescriptor = nullptr;

static uint16_t bootKeyboardDescriptor(uint8_t *dst, uint8_t *itf) {
  const uint16_t length = hidDescriptor(dst, itf);
  // dst starts with the 9-byte interface descriptor: [5] class, [6] subclass, [7] protocol.
  if (length >= 9 && dst[1] == TUSB_DESC_INTERFACE && dst[5] == TUSB_CLASS_HID) {
    dst[6] = HID_SUBCLASS_BOOT;
    dst[7] = HID_ITF_PROTOCOL_KEYBOARD;
  }
  return length;
}

static bool hostIsBios() { return tud_hid_n_get_protocol(0) == HID_PROTOCOL_BOOT; }

extern "C" {
esp_err_t __real_tinyusb_enable_interface(tinyusb_interface_t interface, uint16_t length, tinyusb_descriptor_cb_t cb);
esp_err_t __wrap_tinyusb_enable_interface(tinyusb_interface_t interface, uint16_t length, tinyusb_descriptor_cb_t cb) {
  if (interface != USB_INTERFACE_HID) return __real_tinyusb_enable_interface(interface, length, cb);
  hidDescriptor = cb;
  return __real_tinyusb_enable_interface(interface, length, bootKeyboardDescriptor);
}

bool __real_tud_hid_n_report(uint8_t instance, uint8_t id, void const *report, uint16_t length);
bool __wrap_tud_hid_n_report(uint8_t instance, uint8_t id, void const *report, uint16_t length) {
  if (!hostIsBios()) return __real_tud_hid_n_report(instance, id, report, length);
  if (id != HID_REPORT_ID_KEYBOARD) return false; // a BIOS would read a mouse report as keys
  return __real_tud_hid_n_report(instance, 0, report, length);
}
}

USBHIDKeyboard Keyboard;
USBHIDMouse Mouse;
USBHIDSystemControl PowerKeys;

// USBHIDMouse is relative-only. Remote video controls produce absolute pixel
// coordinates, so expose a second standards-compliant absolute pointer report
// rather than guessing from the host's current cursor position or acceleration.
class AbsoluteMouse : public USBHIDDevice {
 public:
  AbsoluteMouse() {
    static bool registered = false;
    if (!registered) {
      registered = true;
      USBHID::addDevice(this, sizeof(reportDescriptor));
    }
  }
  void begin() { hid.begin(); }
  void release() { send(0, x, y, 0); }
  void moveTo(uint16_t nextX, uint16_t nextY) {
    x = nextX;
    y = nextY;
    send(0, x, y, 0);
  }
  void click(uint8_t buttons) {
    send(buttons, x, y, 0);
    send(0, x, y, 0);
  }
  void dragTo(uint16_t startX, uint16_t startY, uint16_t endX, uint16_t endY, uint16_t durationMs) {
    moveTo(startX, startY);
    send(MOUSE_LEFT, startX, startY, 0);
    const uint8_t steps = constrain(durationMs / 16, 2, 60);
    for (uint8_t i = 1; i <= steps; ++i) {
      x = startX + (static_cast<int32_t>(endX) - startX) * i / steps;
      y = startY + (static_cast<int32_t>(endY) - startY) * i / steps;
      send(MOUSE_LEFT, x, y, 0);
      delay(16);
    }
    send(0, x, y, 0);
  }
  uint16_t _onGetDescriptor(uint8_t *buffer) override {
    memcpy(buffer, reportDescriptor, sizeof(reportDescriptor));
    return sizeof(reportDescriptor);
  }

 private:
  struct __attribute__((packed)) Report {
    uint8_t buttons;
    uint16_t x;
    uint16_t y;
    int8_t wheel;
  };
  static constexpr uint8_t kReportID = 8;
  static const uint8_t reportDescriptor[65];
  USBHID hid;
  uint16_t x = 0;
  uint16_t y = 0;
  void send(uint8_t buttons, uint16_t px, uint16_t py, int8_t wheel) {
    const Report report{buttons, px, py, wheel};
    hid.SendReport(kReportID, &report, sizeof(report));
  }
};

const uint8_t AbsoluteMouse::reportDescriptor[65] = {
    0x05, 0x01,        // Usage Page (Generic Desktop)
    0x09, 0x02,        // Usage (Mouse)
    0xA1, 0x01,        // Collection (Application)
    0x85, 0x08,        // Report ID (8)
    0x09, 0x01,        // Usage (Pointer)
    0xA1, 0x00,        // Collection (Physical)
    0x05, 0x09,        // Usage Page (Buttons)
    0x19, 0x01, 0x29, 0x05,
    0x15, 0x00, 0x25, 0x01,
    0x95, 0x05, 0x75, 0x01,
    0x81, 0x02,        // 5 button bits
    0x95, 0x01, 0x75, 0x03,
    0x81, 0x03,        // padding
    0x05, 0x01,
    0x09, 0x30, 0x09, 0x31,  // X, Y
    0x15, 0x00,
    0x26, 0xFF, 0x7F,  // logical max 32767
    0x75, 0x10, 0x95, 0x02,
    0x81, 0x02,        // absolute data
    0x09, 0x38,        // Wheel
    0x15, 0x81, 0x25, 0x7F,
    0x75, 0x08, 0x95, 0x01,
    0x81, 0x06,        // relative data
    0xC0, 0xC0};

AbsoluteMouse Absolute;
WebServer server(kPort);
WiFiUDP beacon;
Preferences prefs;

String deviceId;
String bearerToken;
String wifiSSID;
String wifiPassword;
String leaseId;
uint32_t armedUntil = 0;
// Set only by holding the physical button: the paired box may then send input at
// any time. Survives power loss, because the target PC powers this stick.
bool boxTrusted = false;
// Set by pressing the button while control is allowed: no input, and the box also
// stops the picture. Survives power loss; only another press clears it.
bool switchedOff = false;
uint32_t leaseUntil = 0;
uint32_t lastSequence = 0;
bool usbMounted = false;
bool usbAsleep = false;
volatile bool capsLockOn = false;
bool buttonWasDown = false;
bool controllerPaired = false;
String pairedControllerId;
String authNonce;
uint32_t authNonceUntil = 0;
bool otaOK = false;
String otaError;
mbedtls_sha256_context otaSHA;

static bool beforeDeadline(uint32_t deadline) {
  return deadline != 0 && static_cast<int32_t>(deadline - millis()) > 0;
}

static String randomHex(size_t bytes) {
  static const char *hex = "0123456789abcdef";
  String out;
  out.reserve(bytes * 2);
  for (size_t i = 0; i < bytes; ++i) {
    uint8_t value = static_cast<uint8_t>(esp_random());
    out += hex[value >> 4];
    out += hex[value & 0x0f];
  }
  return out;
}

static String bytesHex(const uint8_t *bytes, size_t count) {
  static const char *hex = "0123456789abcdef";
  String out;
  out.reserve(count * 2);
  for (size_t i = 0; i < count; ++i) {
    out += hex[bytes[i] >> 4];
    out += hex[bytes[i] & 0x0f];
  }
  return out;
}

static String tokenHMAC(const String &message) {
  uint8_t digest[32];
  const mbedtls_md_info_t *info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_hmac(info,
                  reinterpret_cast<const uint8_t *>(bearerToken.c_str()), bearerToken.length(),
                  reinterpret_cast<const uint8_t *>(message.c_str()), message.length(), digest);
  return bytesHex(digest, sizeof(digest));
}

static String sha256Hex(const uint8_t *data, size_t length) {
  uint8_t digest[32];
  mbedtls_sha256_ret(data, length, digest, 0);
  return bytesHex(digest, sizeof(digest));
}

// One request at a time, from Wi-Fi (HTTP) or from the cable to the box. The
// handlers below do not know which one it is, so both get the same checks.
struct WireRequest {
  bool active = false;
  uint32_t id = 0;
  String method, path, body, nonce, controllerId, signature;
};
static WireRequest wire;

static String requestHeader(const char *name) {
  if (!wire.active) return server.header(name);
  const String key = name;
  if (key == "X-Yaver-Nonce") return wire.nonce;
  if (key == "X-Yaver-Controller-ID") return wire.controllerId;
  if (key == "X-Yaver-Signature") return wire.signature;
  return "";
}

static String requestPath() { return wire.active ? wire.path : server.uri(); }
static bool requestHasBody() { return wire.active ? !wire.body.isEmpty() : server.hasArg("plain"); }
static String requestBody() { return wire.active ? wire.body : (server.hasArg("plain") ? server.arg("plain") : String()); }

static uint32_t crc32Of(const char *data, size_t length) {
  uint32_t crc = 0xffffffffu;
  for (size_t i = 0; i < length; ++i) {
    crc ^= static_cast<uint8_t>(data[i]);
    for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
  }
  return crc ^ 0xffffffffu;
}

static void wireSend(char kind, uint32_t id, JsonDocument &doc) {
  String body;
  serializeJson(doc, body);
  char head[32];
  snprintf(head, sizeof(head), "Y1 %c %lu %08lx ", kind, static_cast<unsigned long>(id),
           static_cast<unsigned long>(crc32Of(body.c_str(), body.length())));
  Serial1.print(head);
  Serial1.print(body);
  Serial1.print('\n');
}

static String requestMethod() {
  if (wire.active) return wire.method;
  switch (server.method()) {
    case HTTP_GET: return "GET";
    case HTTP_POST: return "POST";
    case HTTP_DELETE: return "DELETE";
    default: return "OTHER";
  }
}

static bool constantTimeEqual(const String &a, const String &b) {
  if (a.length() != b.length()) return false;
  uint8_t diff = 0;
  for (size_t i = 0; i < a.length(); ++i) diff |= static_cast<uint8_t>(a[i] ^ b[i]);
  return diff == 0;
}

// "Keep pressing F2" while the target restarts. The target drops USB during a
// restart, which ends the lease, so this deliberately outlives the lease. It is
// bounded by time and by the local arm window, and any other input cancels it.
// The target may also cut USB power, which reboots this stick. The key is kept
// in flash only while the window is open, and is resumed once after such a boot,
// before Wi-Fi, because the BIOS prompt is gone in seconds.
static uint8_t repeatKey = 0;
static uint32_t repeatUntil = 0;
static uint32_t repeatNext = 0;

static void saveRepeat(uint8_t key) {
  prefs.begin("yaver-kvm", false);
  if (key) prefs.putUChar("bootkey", key);
  else prefs.remove("bootkey");
  prefs.end();
}

static void stopRepeat() {
  if (repeatKey) saveRepeat(0);
  repeatKey = 0;
  repeatUntil = 0;
}

static void releaseAll() {
  Keyboard.releaseAll();
  Mouse.release(MOUSE_ALL);
  Absolute.release();
}

// Keyboard/mouse input only. Pairing, unpairing and firmware updates always
// need a fresh button press (armedUntil), so trust never widens to those.
static bool inputAllowed() {
  return !switchedOff && (beforeDeadline(armedUntil) || (boxTrusted && controllerPaired));
}

static void setSwitchedOff(bool off) {
  switchedOff = off;
  prefs.begin("yaver-kvm", false);
  if (off) prefs.putBool("off", true);
  else prefs.remove("off");
  prefs.end();
}

static void setTrusted(bool trusted) {
  boxTrusted = trusted;
  prefs.begin("yaver-kvm", false);
  if (trusted) prefs.putBool("trusted", true);
  else prefs.remove("trusted");
  prefs.end();
}

static void closeLease() {
  releaseAll();
  leaseId = "";
  leaseUntil = 0;
  lastSequence = 0;
}

static void reply(int status, JsonDocument &doc) {
  String body;
  serializeJson(doc, body);
  if (wire.active) {
    JsonDocument out;
    out["status"] = status;
    out["body"] = body;
    wireSend('R', wire.id, out);
    return;
  }
  server.send(status, "application/json", body);
}

static void errorReply(int status, const char *code, const char *message, const char *remedy) {
  JsonDocument doc;
  doc["ok"] = false;
  doc["code"] = code;
  doc["error"] = message;
  if (remedy && remedy[0]) doc["remedy"] = remedy;
  reply(status, doc);
}

static void lockedReply() {
  if (switchedOff) errorReply(423, "KVM_OFF", "Remote control is switched off.", "Press the stick's button to switch it on.");
  else errorReply(423, "KVM_LOCAL_ARM_REQUIRED", "Remote input is locally locked.", "Press the stick's button to allow input for 60 seconds, or hold it for 3 seconds to always allow this box.");
}

static bool authenticatedForHash(const String &bodyHash) {
  if (bearerToken.isEmpty()) {
    errorReply(409, "KVM_NOT_COMMISSIONED", "The input bridge is not commissioned.", "Connect to its setup Wi-Fi and finish setup.");
    return false;
  }
  const String nonce = requestHeader("X-Yaver-Nonce");
  const String controllerId = requestHeader("X-Yaver-Controller-ID");
  const String signature = requestHeader("X-Yaver-Signature");
  const bool nonceOK = !authNonce.isEmpty() && beforeDeadline(authNonceUntil) && constantTimeEqual(nonce, authNonce);
  const String canonical = nonce + "\n" + controllerId + "\n" + requestMethod() + "\n" + requestPath() + "\n" + bodyHash;
  const bool signatureOK = !controllerId.isEmpty() && constantTimeEqual(signature, tokenHMAC(canonical));
  // Consume before verdict so a valid or invalid attempt can never replay it.
  authNonce = "";
  authNonceUntil = 0;
  if (!nonceOK || !signatureOK || (controllerPaired && !constantTimeEqual(controllerId, pairedControllerId))) {
    errorReply(401, "KVM_AUTH_REQUIRED", "The input bridge rejected this credential.", "Pair the bridge again from Yaver.");
    return false;
  }
  if (!controllerPaired && requestPath() != "/v1/pair") {
    errorReply(409, "KVM_PAIR_REQUIRED", "The input bridge is not paired to a Pi controller.", "Press the AtomS3U button and pair it from Yaver.");
    return false;
  }
  return true;
}

static bool authenticated() {
  const String body = requestBody();
  return authenticatedForHash(sha256Hex(reinterpret_cast<const uint8_t *>(body.c_str()), body.length()));
}

static bool readJSON(JsonDocument &doc) {
  if (!requestHasBody() || deserializeJson(doc, requestBody())) {
    errorReply(400, "KVM_BAD_JSON", "The request body is not valid JSON.", "Retry the action.");
    return false;
  }
  return true;
}

static bool requireReadyLease(JsonDocument &doc) {
  if (!authenticated() || !readJSON(doc)) return false;
  if (!usbMounted) {
    errorReply(409, "KVM_USB_NOT_READY", "The M5Stack is not enumerated as USB HID.", "Connect AtomS3U directly to the target PC with its USB plug.");
    return false;
  }
  if (!inputAllowed()) {
    closeLease();
    lockedReply();
    return false;
  }
  if (leaseId.isEmpty() || !beforeDeadline(leaseUntil) || String(doc["leaseId"] | "") != leaseId) {
    closeLease();
    errorReply(409, "KVM_LEASE_REQUIRED", "The input lease is missing or expired.", "Acquire a new control lease.");
    return false;
  }
  uint32_t seq = doc["sequence"] | 0;
  if (seq == 0 || seq <= lastSequence) {
    errorReply(409, "KVM_SEQUENCE_REJECTED", "This input action is stale or duplicated.", "Send the next sequence number from the active lease.");
    return false;
  }
  lastSequence = seq;
  leaseUntil = millis() + kLeaseMaxMs;
  return true;
}

static uint8_t namedKey(const String &name) {
  if (name == "ctrl" || name == "control") return KEY_LEFT_CTRL;
  if (name == "shift") return KEY_LEFT_SHIFT;
  if (name == "alt" || name == "option") return KEY_LEFT_ALT;
  if (name == "gui" || name == "meta" || name == "cmd" || name == "command" || name == "win" || name == "windows") return KEY_LEFT_GUI;
  if (name == "enter" || name == "return") return KEY_RETURN;
  if (name == "escape" || name == "esc") return KEY_ESC;
  if (name == "tab") return KEY_TAB;
  if (name == "backspace") return KEY_BACKSPACE;
  if (name == "delete" || name == "del") return KEY_DELETE;
  if (name == "insert") return KEY_INSERT;
  if (name == "space") return ' ';
  if (name == "altgr") return KEY_RIGHT_ALT;
  // This keyboard library numbers plain keys as USB usage + 0x88.
  if (name == "capslock") return 0x39 + 0x88;
  if (name == "printscreen") return 0x46 + 0x88;
  if (name == "pause") return 0x48 + 0x88;
  if (name == "menu") return 0x65 + 0x88;
  if (name == "up") return KEY_UP_ARROW;
  if (name == "down") return KEY_DOWN_ARROW;
  if (name == "left") return KEY_LEFT_ARROW;
  if (name == "right") return KEY_RIGHT_ARROW;
  if (name == "home") return KEY_HOME;
  if (name == "end") return KEY_END;
  if (name == "pageup") return KEY_PAGE_UP;
  if (name == "pagedown") return KEY_PAGE_DOWN;
  if (name.length() >= 2 && name.length() <= 3 && name[0] == 'f' && isDigit(name[1]) && name[1] != '0' &&
      (name.length() == 2 || isDigit(name[2]))) {
    const int number = name.substring(1).toInt();
    // KEY_F1..KEY_F12 are consecutive in USBHIDKeyboard.h.
    return number <= 12 ? static_cast<uint8_t>(KEY_F1 + number - 1) : 0;
  }
  if (name.length() == 1) return static_cast<uint8_t>(name[0]);
  return 0;
}

static void tapKey(uint8_t key) {
  // press() sends nothing for a modifier alone, and Win alone opens the Start menu.
  const bool modifier = key >= 0x80 && key < 0x88;
  if (modifier) Keyboard.pressRaw(0xE0 + (key - 0x80));
  else Keyboard.press(key);
  delay(kKeyHoldMs);
  if (modifier) Keyboard.releaseRaw(0xE0 + (key - 0x80));
  else Keyboard.release(key);
}

// With Caps Lock on, a password would arrive with its letters swapped.
static void setCapsLock(bool on) {
  if (hostIsBios() || capsLockOn == on) return;
  Keyboard.pressRaw(HID_KEY_CAPS_LOCK);
  delay(120); // a Mac ignores a short press of this key
  Keyboard.releaseRaw(HID_KEY_CAPS_LOCK);
  delay(40);
}

// Physical keys, so the client can type for the keyboard layout the PC uses.
static void typeStroke(uint8_t usage, uint8_t modifiers) {
  for (uint8_t bit = 0; bit < 8; ++bit) {
    if (modifiers & (1 << bit)) Keyboard.pressRaw(0xE0 + bit);
  }
  if (usage) Keyboard.pressRaw(usage);
  delay(hostIsBios() ? kKeyHoldMs : kTypeHoldMs);
  Keyboard.releaseAll();
  delay(hostIsBios() ? kKeyHoldMs : kTypeGapMs);
}

static void pollRepeat() {
  if (!repeatKey) return;
  if (!beforeDeadline(repeatUntil) || !inputAllowed()) {
    stopRepeat();
    return;
  }
  if (!usbMounted || beforeDeadline(repeatNext)) return;
  repeatNext = millis() + kRepeatEveryMs;
  tapKey(repeatKey);
}

static bool sendKeyChord(String chord) {
  chord.trim();
  chord.toLowerCase();
  if (chord.isEmpty() || chord.length() > 64) return false;
  if (chord.indexOf('+') < 0) {
    const uint8_t key = namedKey(chord);
    if (!key) return false;
    tapKey(key);
    return true;
  }
  uint8_t pressed = 0;
  int start = 0;
  while (start < chord.length() && pressed < 6) {
    int end = chord.indexOf('+', start);
    if (end < 0) end = chord.length();
    String token = chord.substring(start, end);
    token.trim();
    const uint8_t key = namedKey(token);
    if (!key) {
      Keyboard.releaseAll();
      return false;
    }
    Keyboard.press(key);
    pressed++;
    start = end + 1;
  }
  if (start < chord.length() || pressed < 2) {
    Keyboard.releaseAll();
    return false;
  }
  delay(kKeyHoldMs);
  Keyboard.releaseAll();
  return true;
}

static bool supportedUSBText(const String &value) {
  for (size_t i = 0; i < value.length(); ++i) {
    const uint8_t byte = static_cast<uint8_t>(value[i]);
    if (byte > 0x7e || (byte < 0x20 && byte != '\n' && byte != '\t')) return false;
  }
  return true;
}

static void writeStatus() {
  JsonDocument doc;
  doc["ok"] = true;
  doc["protocol"] = "yaver-physical-kvm-v1";
  doc["version"] = YAVER_KVM_VERSION;
  doc["deviceId"] = deviceId;
	doc["mode"] = "keyboard";
	doc["pairingState"] = controllerPaired ? "paired" : "unpaired";
	doc["keyboardLayout"] = "us";
  doc["ip"] = WiFi.localIP().toString();
  doc["usbReady"] = usbMounted;
  doc["asleep"] = usbAsleep;
  doc["bios"] = usbMounted && hostIsBios();
  // The PC's Caps Lock light, as the PC last set it (also in its BIOS). False
  // while the PC has not said anything since the stick was plugged in. A PC
  // that answers a Caps Lock press by changing this is not frozen.
  doc["capsLock"] = usbMounted && capsLockOn;
  doc["armed"] = inputAllowed();
  doc["trusted"] = boxTrusted && controllerPaired;
  doc["board"] = kBoard;
  doc["off"] = switchedOff;
  doc["leaseActive"] = !leaseId.isEmpty() && beforeDeadline(leaseUntil);
  doc["leaseRemainingMs"] = beforeDeadline(leaseUntil) ? leaseUntil - millis() : 0;
  reply(200, doc);
}

static void handleStatus() {
	if (!authenticated()) return;
	writeStatus();
}

static void handlePair() {
	if (!authenticated()) return;
	if (!beforeDeadline(armedUntil)) {
		errorReply(423, "KVM_LOCAL_ARM_REQUIRED", "Pairing is locally locked.", "Press the AtomS3U button, then retry within 60 seconds.");
		return;
	}
	JsonDocument in;
	if (!readJSON(in)) return;
	const String controllerId = String(in["controllerId"] | "");
	if (controllerId.isEmpty() || controllerId.length() > 128 || controllerId != requestHeader("X-Yaver-Controller-ID")) {
		errorReply(400, "KVM_CONTROLLER_ID_INVALID", "The Pi controller identity is missing or invalid.", "Enroll the Pi, then retry pairing.");
		return;
	}
	prefs.begin("yaver-kvm", false);
	prefs.putBool("paired", true);
	prefs.putString("controller", controllerId);
	prefs.end();
	controllerPaired = true;
	pairedControllerId = controllerId;
	setTrusted(false);
	writeStatus();
}

static void handleUnpair() {
	if (!authenticated()) return;
	if (!beforeDeadline(armedUntil)) {
		errorReply(423, "KVM_LOCAL_ARM_REQUIRED", "Unpairing is locally locked.", "Press the AtomS3U button, then retry within 60 seconds.");
		return;
	}
	closeLease();
	prefs.begin("yaver-kvm", false);
	prefs.remove("paired");
	prefs.remove("controller");
	prefs.end();
	controllerPaired = false;
	pairedControllerId = "";
	setTrusted(false);
	writeStatus();
}

static void handleChallenge() {
  authNonce = randomHex(24);
  authNonceUntil = millis() + 5000;
  JsonDocument out;
  out["ok"] = true;
  out["nonce"] = authNonce;
  out["expiresInMs"] = 5000;
  reply(200, out);
}

static void handleOpen() {
  if (!authenticated()) return;
  JsonDocument in;
  if (!readJSON(in)) return;
  if (!usbMounted) {
    errorReply(409, "KVM_USB_NOT_READY", "The M5Stack is not enumerated as USB HID.", "Connect AtomS3U directly to the target PC.");
    return;
  }
  if (!inputAllowed()) {
    lockedReply();
    return;
  }
  closeLease();
  leaseId = randomHex(16);
  leaseUntil = millis() + kLeaseMaxMs;
  JsonDocument out;
  out["ok"] = true;
  out["leaseId"] = leaseId;
  out["nonce"] = String(in["nonce"] | "");
  out["expiresInMs"] = kLeaseMaxMs;
  reply(200, out);
}

static void handleHeartbeat() {
  if (!authenticated()) return;
  JsonDocument in;
  if (!readJSON(in)) return;
  if (leaseId.isEmpty() || String(in["leaseId"] | "") != leaseId || !inputAllowed()) {
    closeLease();
    errorReply(409, "KVM_LEASE_REQUIRED", "The input lease is missing or expired.", "Acquire a new control lease.");
    return;
  }
  leaseUntil = millis() + kLeaseMaxMs;
  JsonDocument out;
  out["ok"] = true;
  out["expiresInMs"] = kLeaseMaxMs;
  reply(200, out);
}

static void handleClose() {
  if (!authenticated()) return;
  stopRepeat();
  closeLease();
  JsonDocument out;
  out["ok"] = true;
  reply(200, out);
}

static void handleReleaseAll() {
  if (!authenticated()) return;
  stopRepeat();
  closeLease();
  JsonDocument out;
  out["ok"] = true;
  reply(200, out);
}

// Wakes a sleeping PC the way a key press on a USB keyboard does.
static void handleWake() {
  if (!authenticated()) return;
  if (!inputAllowed()) {
    lockedReply();
    return;
  }
  JsonDocument out;
  out["ok"] = true;
  out["sent"] = usbAsleep && tud_remote_wakeup();
  reply(200, out);
}

static void handleAction() {
  JsonDocument in;
  if (!requireReadyLease(in)) return;
  const String kind = String(in["kind"] | "");
  // Ctrl+Alt+Del that restarts the PC must not cancel the key it is meant for.
  if (!(in["keepRepeat"] | false)) stopRepeat();
  if (hostIsBios() && (kind == "move" || kind == "click" || kind == "button" || kind == "tap" || kind == "drag" || kind == "wheel")) {
    // A zero move is how the client stops the start-up key; that already happened.
    if (kind != "move" || (in["dx"] | 0) || (in["dy"] | 0)) {
      errorReply(409, "KVM_KEYS_ONLY", "The PC is in its BIOS, which only listens to keys here.", "Use the arrow keys and Enter.");
      return;
    }
  } else if (kind == "text") {
    const String value = String(in["text"] | "");
    if (value.length() == 0 || value.length() > kMaxTextBytes) {
      errorReply(400, "KVM_TEXT_BOUNDS", "Text input must be 1-256 bytes.", "Send shorter text chunks.");
      return;
    }
    if (!supportedUSBText(value)) {
      errorReply(400, "KVM_TEXT_LAYOUT_UNSUPPORTED", "USB text supports US-layout printable ASCII, tab, and newline in v0.", "Use the target PC's paste/input method for Unicode text.");
      return;
    }
    const bool caps = capsLockOn;
    setCapsLock(false);
    Keyboard.print(value);
    if (caps) setCapsLock(true);
  } else if (kind == "strokes") {
    // [[usage, modifiers], ...]; modifiers in USB bit order, 0x40 = AltGr.
    const JsonArrayConst strokes = in["strokes"].as<JsonArrayConst>();
    bool valid = strokes.size() > 0 && strokes.size() <= kMaxStrokes;
    for (JsonVariantConst stroke : strokes) {
      const int usage = stroke[0] | -1, modifiers = stroke[1] | -1;
      if (usage < 0 || usage > 0xA4 || modifiers < 0 || modifiers > 0xFF || (!usage && !modifiers)) valid = false;
    }
    if (!valid) { // checked first: half a line typed is worse than none
      errorReply(400, "KVM_TEXT_BOUNDS", "Send 1-64 keys at a time.", "Send shorter text chunks.");
      return;
    }
    const bool caps = capsLockOn;
    setCapsLock(false);
    for (JsonVariantConst stroke : strokes) typeStroke(stroke[0].as<uint8_t>(), stroke[1].as<uint8_t>());
    if (caps) setCapsLock(true);
  } else if (kind == "key") {
    if (!sendKeyChord(String(in["key"] | ""))) {
      errorReply(400, "KVM_KEY_UNSUPPORTED", "That key name is not supported.", "Use a printable character or a named navigation key.");
      return;
    }
  } else if (kind == "key_repeat") {
    String name = String(in["key"] | "");
    name.trim();
    name.toLowerCase();
    const uint8_t key = namedKey(name);
    if (!key) {
      errorReply(400, "KVM_KEY_UNSUPPORTED", "That key name is not supported.", "Use one named key such as f2, f12, del, or esc.");
      return;
    }
    repeatKey = key;
    saveRepeat(key);
    repeatNext = millis();
    repeatUntil = millis() + constrain(in["durationMs"] | 15000, 1000, static_cast<int>(kRepeatMaxMs));
  } else if (kind == "power") {
    // The "power" key some keyboards have. The PC decides what it does with it:
    // usually it shuts down, or goes to sleep.
    const String what = String(in["do"] | "");
    if (what != "off" && what != "sleep") {
      errorReply(400, "KVM_ACTION_UNSUPPORTED", "That power key is not supported.", "Use off or sleep.");
      return;
    }
    PowerKeys.press(what == "off" ? SYSTEM_CONTROL_POWER_OFF : SYSTEM_CONTROL_STANDBY);
    delay(kKeyHoldMs);
    PowerKeys.release();
  } else if (kind == "move") {
    int dx = constrain(in["dx"] | 0, -127, 127);
    int dy = constrain(in["dy"] | 0, -127, 127);
    Mouse.move(dx, dy, 0);
  } else if (kind == "click") {
    const String button = String(in["button"] | "left");
    uint8_t value = button == "right" ? MOUSE_RIGHT : button == "middle" ? MOUSE_MIDDLE : MOUSE_LEFT;
    Mouse.click(value);
  } else if (kind == "button") {
    // Held until released, or until control ends (closeLease lets everything go).
    const String button = String(in["button"] | "left");
    const uint8_t value = button == "right" ? MOUSE_RIGHT : button == "middle" ? MOUSE_MIDDLE : MOUSE_LEFT;
    if (in["down"] | false) Mouse.press(value);
    else Mouse.release(value);
  } else if (kind == "tap") {
    const int width = in["width"] | 0;
    const int height = in["height"] | 0;
    const int px = in["x"] | -1;
    const int py = in["y"] | -1;
    if (width <= 0 || height <= 0 || px < 0 || py < 0 || px >= width || py >= height) {
      errorReply(400, "KVM_COORDINATES_INVALID", "Tap coordinates are outside the captured frame.", "Refresh the frame geometry and retry.");
      return;
    }
    const uint16_t ax = static_cast<uint32_t>(px) * 32767U / static_cast<uint32_t>(width - 1 > 0 ? width - 1 : 1);
    const uint16_t ay = static_cast<uint32_t>(py) * 32767U / static_cast<uint32_t>(height - 1 > 0 ? height - 1 : 1);
    Absolute.moveTo(ax, ay);
    const String button = String(in["button"] | "left");
    Absolute.click(button == "right" ? MOUSE_RIGHT : button == "middle" ? MOUSE_MIDDLE : MOUSE_LEFT);
  } else if (kind == "drag") {
    const int width = in["width"] | 0;
    const int height = in["height"] | 0;
    const int x1 = in["x1"] | -1;
    const int y1 = in["y1"] | -1;
    const int x2 = in["x2"] | -1;
    const int y2 = in["y2"] | -1;
    if (width <= 0 || height <= 0 || x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 ||
        x1 >= width || x2 >= width || y1 >= height || y2 >= height) {
      errorReply(400, "KVM_COORDINATES_INVALID", "Drag coordinates are outside the captured frame.", "Refresh the frame geometry and retry.");
      return;
    }
    auto scaleX = [width](int value) -> uint16_t { return static_cast<uint32_t>(value) * 32767U / static_cast<uint32_t>(width - 1 > 0 ? width - 1 : 1); };
    auto scaleY = [height](int value) -> uint16_t { return static_cast<uint32_t>(value) * 32767U / static_cast<uint32_t>(height - 1 > 0 ? height - 1 : 1); };
    Absolute.dragTo(scaleX(x1), scaleY(y1), scaleX(x2), scaleY(y2), constrain(in["durationMs"] | 250, 32, 2000));
  } else if (kind == "wheel") {
    Mouse.move(0, 0, constrain(in["delta"] | 0, -127, 127));
  } else {
    errorReply(400, "KVM_ACTION_UNSUPPORTED", "That input action is not supported.", "Use text, strokes, key, key_repeat, power, tap, drag, move, click, button, or wheel.");
    return;
  }
  JsonDocument out;
  out["ok"] = true;
  out["sequence"] = lastSequence;
  reply(200, out);
}

static void saveCommissioning(const String &ssid, const String &password, const String &token) {
  prefs.begin("yaver-kvm", false);
  prefs.putString("ssid", ssid);
  prefs.putString("password", password);
  prefs.putString("token", token);
  prefs.remove("paired");
  prefs.remove("controller");
  prefs.remove("trusted");
  prefs.end();
}

static void handleCommission() {
  // Commissioning is reachable only before a credential exists. Recommission
  // requires a physical 8-second button hold, which erases Wi-Fi and token.
  if (!bearerToken.isEmpty()) {
    errorReply(403, "KVM_ALREADY_COMMISSIONED", "This bridge is already paired.", "Hold its button for 8 seconds to reset pairing.");
    return;
  }
	if (!beforeDeadline(armedUntil)) {
	  errorReply(423, "KVM_LOCAL_ARM_REQUIRED", "Commissioning is locally locked.", "Press the AtomS3U button, then retry within 60 seconds.");
	  return;
	}
  JsonDocument in;
  if (!readJSON(in)) return;
  const String ssid = String(in["ssid"] | "");
  const String password = String(in["password"] | "");
  if (wire.active && ssid.isEmpty()) {
    // Cable only: the box carries everything, so this stick needs no Wi-Fi.
    bearerToken = randomHex(32);
    saveCommissioning("", "", bearerToken);
    WiFi.mode(WIFI_OFF);
    JsonDocument out;
    out["ok"] = true;
    out["deviceId"] = deviceId;
    out["token"] = bearerToken; // once, over the cable
    reply(200, out);
    return;
  }
  if (ssid.isEmpty() || ssid.length() > 32 || password.length() < 8 || password.length() > 63) {
    errorReply(400, "KVM_WIFI_INVALID", "A Wi-Fi name and an 8-63 byte WPA2 password are required.", "Enter a secured 2.4 GHz Wi-Fi network.");
    return;
  }
  const String token = randomHex(32);
  saveCommissioning(ssid, password, token);
  JsonDocument out;
  out["ok"] = true;
  out["deviceId"] = deviceId;
  out["token"] = token; // shown once on the physically-local setup AP
  out["next"] = "Reconnect to your normal Wi-Fi, then pair this device in Yaver.";
  reply(200, out);
  delay(500);
  ESP.restart();
}

static void handleFirmwareUpload() {
  HTTPUpload &upload = server.upload();
  if (upload.status == UPLOAD_FILE_START) {
    otaOK = false;
    otaError = "";
    const String expectedSHA = server.header("X-Yaver-SHA256");
    const String expectedMAC = server.header("X-Yaver-HMAC");
    if (!authenticatedForHash(expectedSHA)) {
      otaError = "KVM_AUTH_REQUIRED: signed firmware request rejected";
    } else if (!beforeDeadline(armedUntil)) {
      otaError = "KVM_LOCAL_ARM_REQUIRED: press the AtomS3U button before firmware update";
    } else if (expectedSHA.length() != 64 || !constantTimeEqual(tokenHMAC(expectedSHA), expectedMAC)) {
      otaError = "KVM_FIRMWARE_AUTH_INVALID: checksum authentication failed";
    } else if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) {
      otaError = "KVM_FIRMWARE_BEGIN_FAILED";
    } else {
      closeLease();
      mbedtls_sha256_init(&otaSHA);
      mbedtls_sha256_starts_ret(&otaSHA, 0);
    }
  } else if (upload.status == UPLOAD_FILE_WRITE && otaError.isEmpty()) {
    if (Update.write(upload.buf, upload.currentSize) != upload.currentSize) {
      otaError = "KVM_FIRMWARE_WRITE_FAILED";
      Update.abort();
    } else {
      mbedtls_sha256_update_ret(&otaSHA, upload.buf, upload.currentSize);
    }
  } else if (upload.status == UPLOAD_FILE_END && otaError.isEmpty()) {
    uint8_t digest[32];
    mbedtls_sha256_finish_ret(&otaSHA, digest);
    mbedtls_sha256_free(&otaSHA);
    if (!constantTimeEqual(bytesHex(digest, sizeof(digest)), server.header("X-Yaver-SHA256"))) {
      otaError = "KVM_FIRMWARE_CHECKSUM_MISMATCH";
      Update.abort();
    } else if (!Update.end(true)) {
      otaError = "KVM_FIRMWARE_FINALIZE_FAILED";
    } else {
      otaOK = true;
    }
  } else if (upload.status == UPLOAD_FILE_ABORTED) {
    otaError = "KVM_FIRMWARE_UPLOAD_ABORTED";
    Update.abort();
  }
}

static void handleFirmwareComplete() {
  if (!otaOK) {
    errorReply(400, "KVM_FIRMWARE_UPDATE_FAILED", otaError.c_str(), "Keep the bridge powered, arm it locally, and retry the verified Yaver OTA image.");
    return;
  }
  JsonDocument out;
  out["ok"] = true;
  out["restarting"] = true;
  reply(200, out);
  delay(400);
  ESP.restart();
}

static void startSetupAP() {
  const String suffix = deviceId.substring(deviceId.length() - 6);
  const String apName = "Yaver-KVM-" + suffix;
  const String apPassword = "yv" + suffix + "!";
  WiFi.mode(WIFI_AP);
  WiFi.softAP(apName.c_str(), apPassword.c_str());
  Serial.printf("Yaver KVM setup Wi-Fi: %s\n", apName.c_str());
  Serial.printf("Setup password: %s\n", apPassword.c_str());
  Serial.printf("POST http://192.168.4.1:%u/v1/commission with {ssid,password}\n", kPort);
}

static void loadConfig() {
  prefs.begin("yaver-kvm", true);
  wifiSSID = prefs.getString("ssid", "");
  wifiPassword = prefs.getString("password", "");
	bearerToken = prefs.getString("token", "");
	controllerPaired = prefs.getBool("paired", false);
	pairedControllerId = prefs.getString("controller", "");
	boxTrusted = prefs.getBool("trusted", false);
	switchedOff = prefs.getBool("off", false);
	const uint8_t resumeKey = prefs.getUChar("bootkey", 0);
	if (controllerPaired && pairedControllerId.isEmpty()) controllerPaired = false;
  prefs.end();
  if (resumeKey) {
    // Single use: a stick moved to another PC tomorrow must not press keys.
    saveRepeat(0);
    if (boxTrusted && controllerPaired) {
      repeatKey = resumeKey;
      repeatNext = millis();
      repeatUntil = millis() + kResumeRepeatMs;
    }
  }
}

static void usbEvent(void *, esp_event_base_t, int32_t event, void *) {
  if (event == ARDUINO_USB_STARTED_EVENT || event == ARDUINO_USB_RESUME_EVENT) {
    usbMounted = true;
    usbAsleep = false;
  }
  if (event == ARDUINO_USB_STOPPED_EVENT || event == ARDUINO_USB_SUSPEND_EVENT) {
    usbMounted = false;
    capsLockOn = false; // the PC tells it again when it is back
    usbAsleep = event == ARDUINO_USB_SUSPEND_EVENT;
    closeLease();
  }
}

static void ledEvent(void *, esp_event_base_t, int32_t, void *data) {
  const uint8_t leds = static_cast<arduino_usb_hid_keyboard_event_data_t *>(data)->leds;
  if (!hostIsBios()) capsLockOn = leds & LED_CAPSLOCK;
}

// The lights in the BIOS. A BIOS sends the keyboard lights as one bare byte
// without a report id (boot protocol). The Arduino USB library looks for a
// report id and drops that byte, or reads it as an id and the next byte as the
// lights. This hook (see --wrap in platformio.ini) reads the byte itself while
// the PC is in its BIOS and leaves every other report to the library.
extern "C" {
void __real_tud_hid_set_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, uint8_t const *buffer, uint16_t bufsize);
void __wrap_tud_hid_set_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, uint8_t const *buffer, uint16_t bufsize) {
  const bool bootLights = instance == 0 && hostIsBios() && report_id == 0 && buffer && bufsize >= 1 &&
                          (report_type == HID_REPORT_TYPE_OUTPUT || report_type == HID_REPORT_TYPE_INVALID);
  if (bootLights) {
    capsLockOn = buffer[0] & KEYBOARD_LED_CAPSLOCK;
    return;
  }
  __real_tud_hid_set_report_cb(instance, report_id, report_type, buffer, bufsize);
}
}

static void wireBegin() {
#ifdef YAVER_KVM_STICKS3
  const int rx = M5.getPin(m5::pin_name_t::port_a_scl);
  const int tx = M5.getPin(m5::pin_name_t::port_a_sda);
#else
  const int rx = 1; // white Grove wire
  const int tx = 2; // yellow Grove wire
#endif
  Serial1.setRxBufferSize(4096);
  Serial1.setTxBufferSize(4096);
  Serial1.begin(460800, SERIAL_8N1, rx, tx);
}

static void wireHello() {
  JsonDocument doc;
  doc["deviceId"] = deviceId;
  doc["version"] = YAVER_KVM_VERSION;
  doc["board"] = kBoard;
  doc["commissioned"] = !bearerToken.isEmpty();
  wireSend('H', 0, doc);
}

static void wireDispatch() {
  static const struct {
    const char *method;
    const char *path;
    void (*handler)();
  } routes[] = {
      {"POST", "/v1/commission", handleCommission},
      {"GET", "/v1/challenge", handleChallenge},
      {"GET", "/v1/status", handleStatus},
      {"POST", "/v1/pair", handlePair},
      {"POST", "/v1/unpair", handleUnpair},
      {"POST", "/v1/session/open", handleOpen},
      {"POST", "/v1/session/heartbeat", handleHeartbeat},
      {"POST", "/v1/session/close", handleClose},
      {"POST", "/v1/release-all", handleReleaseAll},
      {"POST", "/v1/wake", handleWake},
      {"POST", "/v1/action", handleAction},
  };
  for (const auto &route : routes) {
    if (wire.method == route.method && wire.path == route.path) {
      route.handler();
      return;
    }
  }
  errorReply(404, "KVM_ROUTE_NOT_FOUND", "Unknown bridge route.", "Update Yaver and the stick firmware together.");
}

static void wireLine(const String &line) {
  // Y1 Q <id> <crc> <json>; anything else is noise.
  if (!line.startsWith("Y1 Q ")) return;
  const int idEnd = line.indexOf(' ', 5);
  if (idEnd < 0 || line.length() < static_cast<size_t>(idEnd) + 11 || line[idEnd + 9] != ' ') return;
  const char *json = line.c_str() + idEnd + 10;
  const size_t length = line.length() - idEnd - 10;
  if (strtoul(line.substring(idEnd + 1, idEnd + 9).c_str(), nullptr, 16) != crc32Of(json, length)) return;
  JsonDocument doc;
  if (deserializeJson(doc, json, length)) return;
  wire.active = true;
  wire.id = strtoul(line.substring(5, idEnd).c_str(), nullptr, 10);
  wire.method = String(doc["method"] | "");
  wire.path = String(doc["path"] | "");
  wire.body = String(doc["body"] | "");
  wire.nonce = String(doc["headers"]["X-Yaver-Nonce"] | "");
  wire.controllerId = String(doc["headers"]["X-Yaver-Controller-ID"] | "");
  wire.signature = String(doc["headers"]["X-Yaver-Signature"] | "");
  wireDispatch();
  wire = WireRequest();
}

static void pollWire() {
  static String line;
  static bool skip = false;
  static uint32_t nextHello = 0;
  while (Serial1.available()) {
    const char c = static_cast<char>(Serial1.read());
    if (c == '\n') {
      if (!skip) wireLine(line);
      line = "";
      skip = false;
    } else if (line.length() >= 4000) {
      skip = true;
    } else if (!skip && c != '\r') {
      line += c;
    }
  }
  if (!beforeDeadline(nextHello)) {
    nextHello = millis() + 1000;
    wireHello();
  }
}

static void sendBeacon() {
  if (WiFi.status() != WL_CONNECTED || bearerToken.isEmpty()) return;
  JsonDocument doc;
  doc["protocol"] = "yaver-physical-kvm-v1";
  doc["deviceId"] = deviceId;
  doc["address"] = WiFi.localIP().toString();
  doc["port"] = kPort;
	doc["mode"] = "keyboard";
	doc["pairingState"] = controllerPaired ? "paired" : "unpaired";
	doc["keyboardLayout"] = "us";
  doc["usbReady"] = usbMounted;
  doc["armed"] = inputAllowed();
  doc["trusted"] = boxTrusted && controllerPaired;
  doc["board"] = kBoard;
  String body;
  serializeJson(doc, body);
  beacon.beginPacket(IPAddress(255, 255, 255, 255), kBeaconPort);
  beacon.write(reinterpret_cast<const uint8_t *>(body.c_str()), body.length());
  beacon.endPacket();
}

void setup() {
  Serial.begin(115200);
  char deviceBuffer[20];
  snprintf(deviceBuffer, sizeof(deviceBuffer), "m5-%012llx", static_cast<unsigned long long>(ESP.getEfuseMac() & 0xffffffffffffULL));
  deviceId = deviceBuffer;
#ifdef YAVER_KVM_STICKS3
  auto config = M5.config();
  config.internal_mic = false;
  config.internal_spk = false;
  M5.begin(config);
  M5.Display.setRotation(0);
#else
  pinMode(kArmButton, INPUT_PULLUP);
#endif
  USB.onEvent(usbEvent);
  Mouse.begin();
  Keyboard.onEvent(ARDUINO_USB_HID_KEYBOARD_LED_EVENT, ledEvent);
  Keyboard.begin();
  Absolute.begin();
  PowerKeys.begin();
  USB.productName("Yaver Physical KVM");
  USB.manufacturerName("Yaver");
  USB.usbAttributes(TUSB_DESC_CONFIG_ATT_SELF_POWERED | TUSB_DESC_CONFIG_ATT_REMOTE_WAKEUP);
  USB.begin();
  loadConfig();
  wireBegin();

  const char *headers[] = {"X-Yaver-Nonce", "X-Yaver-Controller-ID", "X-Yaver-Signature", "X-Yaver-SHA256", "X-Yaver-HMAC"};
  server.collectHeaders(headers, 5);
  server.on("/v1/commission", HTTP_POST, handleCommission);
  server.on("/v1/challenge", HTTP_GET, handleChallenge);
  server.on("/v1/status", HTTP_GET, handleStatus);
  server.on("/v1/pair", HTTP_POST, handlePair);
	server.on("/v1/unpair", HTTP_POST, handleUnpair);
  server.on("/v1/session/open", HTTP_POST, handleOpen);
  server.on("/v1/session/heartbeat", HTTP_POST, handleHeartbeat);
  server.on("/v1/session/close", HTTP_POST, handleClose);
  server.on("/v1/release-all", HTTP_POST, handleReleaseAll);
  server.on("/v1/wake", HTTP_POST, handleWake);
  server.on("/v1/action", HTTP_POST, handleAction);
  server.on("/v1/firmware", HTTP_POST, handleFirmwareComplete, handleFirmwareUpload);
  server.onNotFound([]() { errorReply(404, "KVM_ROUTE_NOT_FOUND", "Unknown bridge route.", "Update Yaver and the M5Stack firmware together."); });

  if (bearerToken.isEmpty()) {
    startSetupAP();
  } else if (!wifiSSID.isEmpty()) {
    WiFi.mode(WIFI_STA);
    WiFi.begin(wifiSSID.c_str(), wifiPassword.c_str());
    const uint32_t deadline = millis() + 15000;
    while (WiFi.status() != WL_CONNECTED && beforeDeadline(deadline)) {
      pollRepeat();
      pollWire();
      delay(5);
    }
  }
  server.begin();
}

static bool buttonDown() {
#ifdef YAVER_KVM_STICKS3
  M5.update();
  return M5.BtnA.isPressed();
#else
  // The contact bounces, and one press must never count as two.
  static bool raw = false, stable = false;
  static uint32_t changedAt = 0;
  const bool now = digitalRead(kArmButton) == LOW;
  if (now != raw) {
    raw = now;
    changedAt = millis();
  }
  if (millis() - changedAt >= 30) stable = raw;
  return stable;
#endif
}

// 0 locked, 1 allowed for 60 s, 2 always allowed for the paired box, 3 in use, 4 off.
static void showState() {
  static int shown = -1;
  const int state = switchedOff ? 4 : !leaseId.isEmpty() ? 3 : (boxTrusted && controllerPaired) ? 2 : beforeDeadline(armedUntil) ? 1 : 0;
  if (state == shown) return;
  shown = state;
#ifdef YAVER_KVM_STICKS3
  static const char *lines[] = {"Locked", "Allowed\n60 sec", "Always\nallowed", "In use", "Off"};
  static const uint16_t colors[] = {TFT_BLACK, TFT_ORANGE, TFT_BLUE, TFT_RED, TFT_BLACK};
  M5.Display.fillScreen(colors[state]);
  M5.Display.setTextColor(TFT_WHITE, colors[state]);
  M5.Display.setTextSize(2);
  M5.Display.setCursor(0, 20);
  M5.Display.println("Yaver");
  M5.Display.println();
  M5.Display.println(lines[state]);
  if (bearerToken.isEmpty()) M5.Display.println("\nSetup");
#else
  static const uint8_t rgb[][3] = {{0, 0, 0}, {40, 20, 0}, {0, 0, 40}, {40, 0, 0}, {0, 0, 0}};
  neopixelWrite(kLedPin, rgb[state][0], rgb[state][1], rgb[state][2]);
#endif
}

void loop() {
  server.handleClient();
  pollWire();
  const bool down = buttonDown();
  static uint32_t buttonDownAt = 0;
  static bool pressStopped = false;
  if (down && !buttonWasDown) {
    buttonDownAt = millis();
    pressStopped = controllerPaired && inputAllowed();
    if (pressStopped) { // at once, not on release
      stopRepeat();
      closeLease();
      armedUntil = 0;
      setSwitchedOff(true);
    }
  }
  if (!down && buttonWasDown) {
    // Decided on release, so an 8 s erase never also changes trust.
    if (buttonDownAt && millis() - buttonDownAt >= kTrustHoldMs && controllerPaired) {
      // Held while always allowed: forget that. Held otherwise: always allow.
      const bool trust = !(pressStopped && boxTrusted);
      setTrusted(trust);
      setSwitchedOff(false);
    } else if (!pressStopped) {
      setSwitchedOff(false);
      armedUntil = millis() + kArmMs;
    }
    buttonDownAt = 0;
  }
  if (down && buttonDownAt && millis() - buttonDownAt > kEraseHoldMs) {
    closeLease();
    prefs.begin("yaver-kvm", false);
    prefs.clear();
    prefs.end();
    delay(250);
    ESP.restart();
  }
  buttonWasDown = down;
  if (!leaseId.isEmpty() && (!beforeDeadline(leaseUntil + kHeartbeatGraceMs) || !inputAllowed())) closeLease();
  pollRepeat();
  showState();
  static uint32_t lastBeacon = 0;
  if (millis() - lastBeacon > 2000) {
    lastBeacon = millis();
    sendBeacon();
  }
  delay(2);
}
