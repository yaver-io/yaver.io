#!/usr/bin/env python3
"""Yaver Box setup over Bluetooth, plus the box's optional own Wi-Fi.

The phone finds the box, sends it the Wi-Fi password and makes the box its own.
No screen, no keyboard and no cable are needed. Protocol: README.md beside this file.

Who may talk to it:
  new box    anyone close enough to use Bluetooth, until it has an owner
  owned box  only a phone that has the setup key, or the secret on the box's QR
             label, and only for 10 minutes after power-on or while it is offline

Everything after "hello" is encrypted with a key made for that one connection.
"""
import base64
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path

SERVICE = "59415645-0011-4d65-7368-0000000000a0"
WRITE = "59415645-0012-4d65-7368-0000000000a0"
NOTIFY = "59415645-0013-4d65-7368-0000000000a0"

AGENT_DIR = Path(os.environ.get("YAVER_BOX_AGENT_DIR", "/var/lib/yaver/.yaver"))
STATE_DIR = Path(os.environ.get("YAVER_BOX_STATE_DIR", "/var/lib/yaver-box"))
PROFILES = Path("/etc/NetworkManager/system-connections")
HOTSPOT = "yaver-hotspot"
SIM, PC_TEST, PC_SHARE = "yaver-sim", "yaver-pc-test", "yaver-pc"
# A SIM stick that acts as a small router, or an Android phone sharing over USB.
SIM_DRIVERS = ("rndis_host", "cdc_ether", "cdc_ncm")
CONNECTIVITY = Path("/etc/NetworkManager/conf.d/90-yaver.conf")
HOTSPOT_MODES = ("off", "auto", "on")
MAX_MESSAGE = 8192


class Refused(Exception):
    """An answer the phone can show: a code, and what to do."""

    def __init__(self, code, text):
        super().__init__(text)
        self.code = code


def b64(raw):
    return base64.b64encode(raw).decode()


def unb64(text):
    return base64.b64decode(str(text), validate=True)


def read_json(path):
    try:
        value = json.loads(Path(path).read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_private(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".new")
    handle = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(handle, "w") as out:
        out.write(text)
    os.replace(temporary, path)


def run(*command, timeout=45):
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                              env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
        return done.returncode, done.stdout, done.stderr
    except (OSError, subprocess.TimeoutExpired) as problem:
        return 1, "", str(problem)


def split_nmcli(line):
    """nmcli -t escapes ':' and '\\' inside values."""
    fields, current, escaped = [], "", False
    for char in line:
        if escaped:
            current += char
            escaped = False
        elif char == "\\":
            escaped = True
        elif char == ":":
            fields.append(current)
            current = ""
        else:
            current += char
    return fields + [current]


def keyfile_text(value):
    """GKeyFile escaping, so a password can never add a line to the profile."""
    value = value.replace("\\", "\\\\")
    return "\\s" + value[1:] if value.startswith(" ") else value


def wifi_profile(name, ssid, password, sae=False):
    lines = ["[connection]", f"id={name}", "type=wifi", "autoconnect=true", "",
             "[wifi]", "mode=infrastructure",
             "ssid=" + "".join(f"{byte};" for byte in ssid.encode()), ""]
    if password:
        lines += ["[wifi-security]", "key-mgmt=" + ("sae" if sae else "wpa-psk"),
                  "psk=" + keyfile_text(password), ""]
    return "\n".join(lines + ["[ipv4]", "method=auto", "", "[ipv6]", "method=auto", ""])


def hotspot_profile(ssid, password):
    return "\n".join([
        "[connection]", f"id={HOTSPOT}", "type=wifi", "autoconnect=false", "",
        "[wifi]", "mode=ap", "band=bg", "ssid=" + "".join(f"{byte};" for byte in ssid.encode()), "",
        "[wifi-security]", "key-mgmt=wpa-psk", "proto=rsn;", "pairwise=ccmp;", f"psk={password}", "",
        "[ipv4]", "method=shared", "address1=10.42.0.1/24", "", "[ipv6]", "method=disabled", ""])


def cable_profile(name, *lines, ipv4=(), ipv6="auto"):
    return "\n".join(["[connection]", f"id={name}", "type=ethernet", *lines, "",
                      "[ipv4]", *ipv4, "", "[ipv6]", f"method={ipv6}", ""])


class Box:
    """Everything the box can do. No Bluetooth in here, so it can be tested."""

    def __init__(self, agent_dir=AGENT_DIR, state_dir=STATE_DIR, profiles=PROFILES, runner=run,
                 net=Path("/sys/class/net")):
        self.agent_dir, self.state_dir, self.profiles = Path(agent_dir), Path(state_dir), Path(profiles)
        self.run, self.net = runner, Path(net)
        self.lock = threading.Lock()
        self.offline_since = None

    # identity
    def seed(self):
        return read_json(self.agent_dir / "provision.json") or read_json("/boot/firmware/yaver-provision.json")

    def owned(self):
        return bool(str(read_json(self.agent_dir / "config.json").get("auth_token") or "").strip())

    def state(self):
        saved = read_json(self.state_dir / "state.json")
        if not saved.get("id"):
            saved["id"] = secrets.token_hex(2).upper()
            self.save(saved)
        return saved

    def save(self, saved):
        write_private(self.state_dir / "state.json", json.dumps(saved))

    def name(self):
        return "Yaver Box " + self.state()["id"]

    def allowed(self, key):
        if not self.owned():
            return True
        given = str(key or "")
        if not given:
            return False
        want = str(self.state().get("keyHash") or "")
        if want and hmac.compare_digest(hashlib.sha256(given.encode()).hexdigest(), want):
            return True
        label = str(self.seed().get("claimSecret") or "")
        return bool(label) and hmac.compare_digest(given.encode(), label.encode())

    # commands
    def handle(self, command, args):
        actions = {"wifi_list": self.wifi_list, "wifi_join": self.wifi_join, "online": self.online,
                   "owner": self.owner, "pair": self.pair, "hotspot_get": self.hotspot_get,
                   "hotspot_set": self.hotspot_set, "network_get": self.network_get,
                   "network_set": self.network_set, "network_check": self.network_check}
        if command not in actions:
            raise Refused("UNKNOWN", "This box does not know that step. Update the box.")
        with self.lock:
            return actions[command](args)

    def scan(self):
        code, out, _ = self.run("nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "yes")
        if code:
            raise Refused("NO_WIFI_RADIO", "The box cannot look for Wi-Fi. Use a network cable, or restart the box.")
        best = {}
        for line in out.splitlines():
            fields = split_nmcli(line)
            if len(fields) < 4 or not fields[1]:
                continue
            signal = int(fields[2]) if fields[2].isdigit() else 0
            if fields[1] not in best or signal > best[fields[1]]["signal"]:
                best[fields[1]] = {"ssid": fields[1], "signal": signal, "security": fields[3].strip(), "current": fields[0] == "*"}
        return best

    def wifi_list(self, _args):
        found = sorted(self.scan().values(), key=lambda item: -item["signal"])[:20]
        return {"networks": [{"ssid": n["ssid"], "signal": n["signal"], "current": n["current"],
                              "locked": n["security"] not in ("", "--"),
                              "company": "802.1X" in n["security"]} for n in found]}

    def wifi_join(self, args):
        ssid, password = str(args.get("ssid") or ""), str(args.get("password") or "")
        if not 1 <= len(ssid.encode()) <= 32:
            raise Refused("BAD_NAME", "Choose a Wi-Fi network.")
        if password and (not 8 <= len(password) <= 63 or not all(" " <= c <= "~" for c in password)):
            raise Refused("BAD_PASSWORD", "A Wi-Fi password has 8 to 63 letters, digits or signs.")
        country = str(args.get("country") or "")
        if re.fullmatch("[A-Z]{2}", country):
            self.run("raspi-config", "nonint", "do_wifi_country", country)
            self.run("rfkill", "unblock", "wifi")
        self.run("nmcli", "connection", "down", HOTSPOT)
        security = self.scan().get(ssid, {}).get("security", "")
        if "802.1X" in security:
            raise Refused("COMPANY_WIFI", "This Wi-Fi needs a user name. Use a normal Wi-Fi or a network cable.")
        name = "yaver-" + hashlib.sha256(ssid.encode()).hexdigest()[:12]
        path = self.profiles / f"{name}.nmconnection"
        before = path.read_text() if path.exists() else None
        write_private(path, wifi_profile(name, ssid, password, sae="WPA3" in security and "WPA2" not in security))
        self.run("nmcli", "connection", "load", str(path))
        code, _, problem = self.run("nmcli", "--wait", "30", "connection", "up", "id", name)
        if code == 0:
            return {"joined": True, **self.online({})}
        # Keep what worked before; never leave a wrong password behind.
        if before is None:
            self.run("nmcli", "connection", "delete", "id", name)
            path.unlink(missing_ok=True)
        else:
            write_private(path, before)
            self.run("nmcli", "connection", "load", str(path))
        if "secrets were required" in problem.lower() or "802-11-wireless-security" in problem:
            raise Refused("WRONG_PASSWORD", "The Wi-Fi password is not right. Type it again.")
        if not security and ssid not in self.scan():
            raise Refused("NOT_FOUND", "The box cannot see this Wi-Fi. Move the box closer to the router.")
        raise Refused("JOIN_FAILED", "The box could not join this Wi-Fi. Check the password, or try again closer to the router.")

    def online(self, _args):
        _, out, _ = self.run("nmcli", "networking", "connectivity", "check", timeout=15)
        return {"online": out.strip() == "full", "network": out.strip() or "none"}

    def owner(self, _args):
        """What the phone needs to make this new box its own."""
        if self.owned():
            raise Refused("HAS_OWNER", "This box already has an owner.")
        key, saved = secrets.token_urlsafe(24), self.state()
        saved["keyHash"] = hashlib.sha256(key.encode()).hexdigest()
        answer = {"setupKey": key, "name": self.name()}
        seed, waiting = self.seed(), read_json(self.agent_dir / "box-setup.json")
        if seed.get("claimSecret") and seed.get("deviceId"):
            answer.update(way="claim", deviceId=seed["deviceId"], claimSecret=seed["claimSecret"],
                          convexSiteUrl=seed.get("convexSiteUrl", ""))
        elif waiting.get("code") and waiting.get("publicKey"):
            answer.update(way="pair", publicKey=waiting["publicKey"])
        else:
            raise Refused("STARTING", "The box is still starting. Try again in a minute.")
        self.save(saved)
        return answer

    def pair(self, args):
        """Hands the phone's encrypted sign-in to the agent. This service cannot read it."""
        if self.owned():
            raise Refused("HAS_OWNER", "This box already has an owner.")
        waiting = read_json(self.agent_dir / "box-setup.json")
        body = json.dumps({"code": waiting.get("code", ""), "encrypted": str(args.get("encrypted") or ""),
                           "senderPublicKey": str(args.get("senderPublicKey") or "")})
        try:
            link = http.client.HTTPConnection("127.0.0.1", int(waiting.get("port") or 18080), timeout=10)
            link.request("POST", "/auth/pair/encrypted", body, {"Content-Type": "application/json"})
            status = link.getresponse().status
            link.close()
        except (OSError, ValueError):
            raise Refused("STARTING", "The box is still starting. Try again in a minute.") from None
        if status != 200:
            raise Refused("PAIR_FAILED", "The box did not accept the sign-in. Try again.")
        return {"paired": True}

    # the box's own Wi-Fi
    def hotspot_get(self, _args):
        saved = self.state()
        if not saved.get("hotspotPassword"):
            saved["hotspotPassword"] = "".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(12))
            self.save(saved)
        return {"mode": saved.get("hotspot", "off"), "ssid": "Yaver-" + saved["id"],
                "password": saved["hotspotPassword"], "address": "10.42.0.1", "active": self.hotspot_active()}

    def hotspot_active(self):
        _, out, _ = self.run("nmcli", "-t", "-f", "NAME", "connection", "show", "--active")
        return HOTSPOT in out.splitlines()

    def hotspot_set(self, args):
        mode = args.get("mode")
        if mode not in HOTSPOT_MODES:
            raise Refused("BAD_MODE", "Choose off, automatic or always on.")
        info, saved = self.hotspot_get({}), self.state()
        saved["hotspot"] = mode
        self.save(saved)
        path = self.profiles / f"{HOTSPOT}.nmconnection"
        write_private(path, hotspot_profile(info["ssid"], info["password"]))
        self.run("nmcli", "connection", "load", str(path))
        if mode == "off" and self.hotspot_active():
            self.run("nmcli", "connection", "down", HOTSPOT)
        return {**info, "mode": mode}

    # Home internet in, the PC out, and a SIM that takes over. NetworkManager does the
    # work: it gives the PC its address (dnsmasq), passes its traffic on (NAT), checks
    # every way out each 30 s and moves to the next one when a way out is dead.
    def prepare(self, connectivity=CONNECTIVITY):
        """Once at start. Without the first file NetworkManager believes any router has internet."""
        if not connectivity.exists():
            connectivity.parent.mkdir(parents=True, exist_ok=True)
            connectivity.write_text("[connectivity]\nuri=http://cp.cloudflare.com/generate_204\nresponse=\ninterval=30\n")
            self.run("nmcli", "general", "reload")
        for name, text in {
            # Behind a cable (100) and Wi-Fi (600), so the SIM is only used when both fail.
            SIM: cable_profile(SIM, "autoconnect-priority=50", "multi-connect=3", "", "[match]",
                               "driver=" + "".join(f"{d};" for d in SIM_DRIVERS),
                               ipv4=("method=auto", "route-metric=700"), ipv6="disabled"),
            PC_TEST: cable_profile(PC_TEST, "autoconnect=false", ipv4=("method=auto", "dhcp-timeout=8"), ipv6="disabled"),
            PC_SHARE: cable_profile(PC_SHARE, "autoconnect=false",
                                    ipv4=("method=shared", "address1=10.43.0.1/24"), ipv6="disabled"),
        }.items():
            path = self.profiles / f"{name}.nmconnection"
            if not path.exists() or path.read_text() != text:
                write_private(path, text)
                self.run("nmcli", "connection", "load", str(path))

    def ports(self):
        """Every way in or out: {name: {kind, state, connection, internet}}."""
        _, rows, _ = self.run("nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device")
        _, checks, _ = self.run("nmcli", "-t", "-f", "GENERAL.DEVICE,GENERAL.IP4-CONNECTIVITY", "device", "show")
        full, name = set(), ""
        for line in checks.splitlines():
            field, _, value = line.partition(":")
            if field == "GENERAL.DEVICE":
                name = value
            elif field == "GENERAL.IP4-CONNECTIVITY" and "full" in value:
                full.add(name)
        found = {}
        for line in rows.splitlines():
            fields = split_nmcli(line)
            if len(fields) < 4 or fields[1] not in ("ethernet", "wifi"):
                continue
            try:
                driver = (self.net / fields[0] / "device" / "driver").resolve().name
            except OSError:
                driver = ""
            kind = "wifi" if fields[1] == "wifi" else "sim" if driver in SIM_DRIVERS else "cable"
            found[fields[0]] = {"kind": kind, "state": fields[2], "connection": fields[3], "internet": fields[0] in full}
        return found

    def pc_port(self, ports):
        """The PC's port is the second one. A box with one port can use it when home is on Wi-Fi."""
        cables = sorted(name for name, port in ports.items() if port["kind"] == "cable")
        if len(cables) > 1:
            return cables[-1] if cables[0] == "eth0" else next((n for n in cables if n != "eth0"), "")
        home_on_wifi = any(p["kind"] == "wifi" and p["internet"] for p in ports.values())
        shared = any(p["connection"] == PC_SHARE for p in ports.values())
        return cables[0] if cables and (home_on_wifi or shared) else ""

    def way_out(self):
        """The port the box's own traffic leaves by."""
        _, out, _ = self.run("ip", "-4", "route", "show", "default")
        ways = []
        for line in out.splitlines():
            words = line.split()
            if "dev" in words:
                metric = words[words.index("metric") + 1] if "metric" in words else "0"
                ways.append((int(metric), words[words.index("dev") + 1]))
        return min(ways)[1] if ways else ""

    def network_get(self, _args):
        saved, ports, out = self.state(), self.ports(), self.way_out()
        pc = self.pc_port(ports)
        return {"using": ports.get(out, {}).get("kind", "none"), "online": ports.get(out, {}).get("internet", False),
                "sim": any(p["kind"] == "sim" for p in ports.values()), "pcPort": bool(pc),
                "forPc": bool(saved.get("forPc")), "simForPc": saved.get("simForPc", True),
                "swapped": bool(saved.get("pcPortIsHome")),
                "pcConnected": bool(pc) and ports[pc]["connection"] == PC_SHARE}

    def network_set(self, args):
        saved = self.state()
        for name in ("forPc", "simForPc"):
            if isinstance(args.get(name), bool):
                saved[name] = args[name]
        saved.pop("pcPortIsHome", None)  # look at the cables again
        self.save(saved)
        self.pc_tick()
        return self.network_get({})

    def pc_tick(self):
        saved, ports = self.state(), self.ports()
        port = self.pc_port(ports)
        active = [name for name, p in ports.items() if p["connection"] == PC_SHARE]
        on_sim = ports.get(self.way_out(), {}).get("kind") == "sim"
        wanted = saved.get("forPc") and not (on_sim and not saved.get("simForPc", True))
        if not wanted:
            if active:
                self.run("nmcli", "connection", "down", "id", PC_SHARE)
            return
        if active or not port or saved.get("pcPortIsHome") or ports[port]["state"] in ("unavailable", "unmanaged"):
            return
        # Never hand out addresses on somebody's home network: ask first whether a
        # router answers on this cable. If one does, the cables are swapped.
        answered = ports[port]["state"] == "connected"
        if not answered:
            code, _, _ = self.run("nmcli", "--wait", "12", "connection", "up", "id", PC_TEST, "ifname", port)
            answered = code == 0
        if answered:
            saved["pcPortIsHome"] = True
            self.save(saved)
            return
        self.run("nmcli", "--wait", "15", "connection", "up", "id", PC_SHARE, "ifname", port)

    def network_check(self, _args):
        """Each step in plain words; the first one that is not ok is the problem."""
        ports, out = self.ports(), self.way_out()
        names = {"cable": "Network cable", "wifi": "Wi-Fi", "sim": "SIM"}
        _, address, _ = self.run("ip", "-4", "-o", "addr", "show", "dev", out or "lo")
        mine = re.search(r"inet ([\d.]+)", address) if out else None
        _, route, _ = self.run("ip", "-4", "route", "show", "default", "dev", out or "lo")
        router = re.search(r"via ([\d.]+)", route)
        steps = [{"name": "Connected by", "ok": bool(out), "value": names.get(ports.get(out, {}).get("kind"), "Nothing"),
                  "help": "" if out else "Check the cable or the Wi-Fi."},
                 {"name": "Box address", "ok": bool(mine), "value": mine.group(1) if mine else "None",
                  "help": "" if mine else "The router gave no address. Restart the router."}]

        def step(name, helping, *command):
            code, text, _ = self.run(*command, timeout=8)
            took = re.search(r"time=([\d.]+) ms", text)
            steps.append({"name": name, "ok": code == 0, "value": (f"{float(took.group(1)):.0f} ms" if took else "OK") if code == 0 else "No answer",
                          "help": "" if code == 0 else helping})
        if router:
            step(f"Router {router.group(1)}", "Some routers never answer this. If the next line is OK, ignore it.",
                 "ping", "-c", "1", "-W", "2", router.group(1))
        step("Internet", "The router has no internet. Restart it, or ask your provider.", "ping", "-c", "1", "-W", "3", "1.1.1.1")
        step("Names (DNS)", "The router cannot look up names. Restart the router.", "getent", "ahostsv4", "yaver.io")
        return {"steps": steps}

    def tick(self, now):
        """Once every 15 s. 'auto' opens the box's own Wi-Fi after 90 s without any
        network, and every 5 minutes closes it briefly to look for the normal one,
        unless somebody is using it."""
        if not self.lock.acquire(blocking=False):
            return
        try:
            self.pc_tick()
            mode, active = self.state().get("hotspot", "off"), self.hotspot_active()
            linked = self.online({})["network"] in ("full", "limited", "portal") and not active
            self.offline_since = None if linked else (self.offline_since or now)
            if mode == "on" and not active:
                self.run("nmcli", "connection", "up", "id", HOTSPOT)
            elif mode == "auto" and not active and not linked and now - self.offline_since >= 90:
                self.run("nmcli", "connection", "up", "id", HOTSPOT)
                self.offline_since = now
            elif mode == "auto" and active and now - (self.offline_since or now) >= 300 and not self.hotspot_used():
                self.run("nmcli", "connection", "down", HOTSPOT)
                self.run("nmcli", "--wait", "20", "device", "connect", "wlan0")
                self.offline_since = now
        finally:
            self.lock.release()

    def hotspot_used(self):
        _, out, _ = self.run("iw", "dev", "wlan0", "station", "dump")
        return "Station " in out


class Conversation:
    """One phone connection: a hello in the clear, then sealed messages."""

    def __init__(self, box):
        self.box, self.seal, self.last = box, None, 0
        from nacl.public import PrivateKey
        self.secret = PrivateKey.generate()

    def hello(self):
        public, seed = bytes(self.secret.public_key), self.box.seed()
        answer = {"v": 1, "name": self.box.name(), "state": "owned" if self.box.owned() else "new", "pk": b64(public)}
        if seed.get("ed25519Seed") and seed.get("deviceId"):
            # Lets a phone that scanned the label check it is talking to that box.
            from nacl.signing import SigningKey
            answer["deviceId"] = seed["deviceId"]
            text = f"yaver-box-setup|{seed['deviceId']}|{answer['pk']}".encode()
            answer["sig"] = b64(SigningKey(unb64(seed["ed25519Seed"])).sign(text).signature)
        return answer

    def answer(self, raw):
        try:
            message = json.loads(raw)
            if message.get("t") == "hello":
                return json.dumps(self.hello()).encode()
            from nacl.public import Box as Seal, PublicKey
            if self.seal is None:
                self.seal = Seal(self.secret, PublicKey(unb64(message["pk"])))
            inner = json.loads(self.seal.decrypt(unb64(message["b"]), unb64(message["n"])))
        except Exception:  # noqa: BLE001 - anything unreadable gets the same answer
            return json.dumps({"error": "UNREADABLE"}).encode()
        try:
            if not isinstance(inner.get("seq"), int) or inner["seq"] <= self.last:
                raise Refused("REPEATED", "Start the setup again.")
            self.last = inner["seq"]
            if not self.box.allowed(inner.get("key")):
                raise Refused("NOT_OWNER", "This box belongs to somebody. Scan the QR code on the box.")
            result = {"ok": True, **self.box.handle(inner.get("cmd"), inner.get("args") or {})}
        except Refused as problem:
            result = {"ok": False, "code": problem.code, "error": str(problem)}
        except Exception as problem:  # noqa: BLE001
            print(f"[yaver-box] {inner.get('cmd')}: {type(problem).__name__}", file=sys.stderr, flush=True)
            result = {"ok": False, "code": "BOX_ERROR", "error": "The box had a problem. Restart it and try again."}
        import nacl.utils
        nonce = nacl.utils.random(24)
        sealed = self.seal.encrypt(json.dumps(result).encode(), nonce).ciphertext
        return json.dumps({"n": b64(nonce), "b": b64(sealed)}).encode()


def frames(message_id, data, size):
    """[id][sequence, 2 bytes][1 = last] + part"""
    count = max(1, (len(data) + size - 1) // size)
    for number in range(count):
        yield bytes([message_id, number >> 8, number & 255, int(number == count - 1)]) + data[number * size:(number + 1) * size]


class Joiner:
    def __init__(self):
        self.id, self.next, self.data = None, 0, b""

    def feed(self, frame):
        if len(frame) < 4:
            return None
        number = frame[1] << 8 | frame[2]
        if number == 0:
            self.id, self.next, self.data = frame[0], 0, b""
        if frame[0] != self.id or number != self.next or len(self.data) + len(frame) > MAX_MESSAGE:
            self.id = None
            return None
        self.data += frame[4:]
        self.next += 1
        if not frame[3] & 1:
            return None
        done, self.id = (self.id, self.data), None
        return done


def serve(box):
    from bluezero import adapter, async_tools, peripheral
    started = time.monotonic()
    radio = next(iter(adapter.Adapter.available()))
    talk = {"with": Conversation(box), "join": Joiner(), "out": None, "size": 20 - 4}

    def fresh(*_args):
        talk.update({"with": Conversation(box), "join": Joiner(), "out": None})

    def written(value, options):
        if options and options.get("mtu"):
            talk["size"] = max(16, min(240, int(options["mtu"]) - 3 - 4))
        done = talk["join"].feed(bytes(value))
        if done:
            threading.Thread(target=reply, args=(talk["with"], *done), daemon=True).start()

    def reply(conversation, message_id, data):
        answer = conversation.answer(data)
        parts = list(frames(message_id, answer, talk["size"]))

        def send():
            if talk["with"] is not conversation or not talk["out"] or not parts:
                return False
            talk["out"].set_value(list(parts.pop(0)))
            return bool(parts)
        async_tools.add_timer_ms(12, send)

    def listening(on, characteristic):
        talk["out"] = characteristic if on else None

    service = peripheral.Peripheral(radio.address, local_name=box.name())
    service.add_service(srv_id=1, uuid=SERVICE, primary=True)
    service.add_characteristic(srv_id=1, chr_id=1, uuid=WRITE, value=[], notifying=False,
                               flags=["write"], write_callback=written)
    service.add_characteristic(srv_id=1, chr_id=2, uuid=NOTIFY, value=[], notifying=False,
                               flags=["notify"], notify_callback=listening)
    service.on_connect = fresh
    service.on_disconnect = fresh

    def close_when_done():
        # An owned box that is online stops showing itself 10 minutes after power-on.
        if box.owned() and box.offline_since is None and time.monotonic() - started > 600:
            async_tools.EventLoop().quit()
            return False
        return True
    async_tools.add_timer_seconds(30, close_when_done)
    service.publish()


def main():
    box = Box()
    box.prepare()

    def watch():
        while True:
            time.sleep(15)
            try:
                box.tick(time.monotonic())
            except Exception as problem:  # noqa: BLE001
                print(f"[yaver-box] network check: {type(problem).__name__}", file=sys.stderr, flush=True)
    threading.Thread(target=watch, daemon=True).start()
    serve(box)
    while not (box.offline_since and time.monotonic() - box.offline_since > 120) and box.owned():
        time.sleep(15)
    sys.exit(0)  # systemd starts it again, and with it the Bluetooth setup


if __name__ == "__main__":
    main()
