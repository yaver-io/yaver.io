import base64
import json
import tempfile
import unittest
from pathlib import Path

import nacl.utils
from nacl.public import Box as Seal, PrivateKey, PublicKey
from nacl.signing import SigningKey

import yaver_box_setup as y


class FakePi:
    def __init__(self):
        self.calls, self.join, self.active, self.net = [], (0, "", ""), "", "none"
        self.devices, self.full, self.route, self.router_on_pc_port = "", (), "", False
        self.wifi = "*:Home:80:WPA2\n:Home:40:WPA2\n:Caf\\:e:30:\n:Work:60:WPA2 802.1X\n:New3:50:WPA3\n"

    def __call__(self, *command, timeout=45):
        self.calls.append(command)
        if command[-1] == "device":
            return 0, self.devices, ""
        if "show" in command and "device" in command:
            return 0, "".join(f"GENERAL.DEVICE:{d}\nGENERAL.IP4-CONNECTIVITY:4 (full)\n\n" for d in self.full), ""
        if command[:5] == ("ip", "-4", "route", "show", "default"):
            return 0, self.route, ""
        if y.PC_TEST in command:
            return (0 if self.router_on_pc_port else 4), "", ""
        if y.PC_SHARE in command:
            self.devices = self.devices.replace("eth1:ethernet:disconnected:", f"eth1:ethernet:connected:{y.PC_SHARE}")
            return 0, "", ""
        if "list" in command:
            return 0, self.wifi, ""
        if command[-1] == "check":
            return 0, self.net + "\n", ""
        if "--active" in command:
            return 0, self.active, ""
        if "up" in command and "--wait" in command:
            return self.join
        return 0, "", ""


class Phone:
    def __init__(self, conversation):
        self.c, self.key, self.seq = conversation, PrivateKey.generate(), 0
        self.hello = json.loads(conversation.answer(b'{"t":"hello"}'))
        self.seal = Seal(self.key, PublicKey(base64.b64decode(self.hello["pk"])))

    def pack(self, cmd, key=None, seq=None, **args):
        self.seq += 1
        nonce = nacl.utils.random(24)
        inner = {"seq": seq or self.seq, "cmd": cmd, "args": args, "key": key}
        return json.dumps({"pk": y.b64(bytes(self.key.public_key)), "n": y.b64(nonce),
                           "b": y.b64(self.seal.encrypt(json.dumps(inner).encode(), nonce).ciphertext)}).encode()

    def ask(self, cmd, **kw):
        return self.open(self.c.answer(self.pack(cmd, **kw)))

    def open(self, raw):
        out = json.loads(raw)
        return json.loads(self.seal.decrypt(base64.b64decode(out["b"]), base64.b64decode(out["n"])))


class SetupTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        (self.dir / "net").mkdir()
        (self.dir / "agent").mkdir()
        self.pi = FakePi()
        self.box = y.Box(self.dir / "agent", self.dir / "state", self.dir / "net", self.pi, self.dir / "sys")

    def agent(self, name, value):
        (self.dir / "agent" / name).write_text(json.dumps(value))

    def phone(self):
        return Phone(y.Conversation(self.box))

    def test_list_and_join(self):
        self.pi.net = "full"
        phone = self.phone()
        names = [n["ssid"] for n in phone.ask("wifi_list")["networks"]]
        self.assertEqual(names, ["Home", "Work", "New3", "Caf:e"])
        self.assertTrue(phone.ask("wifi_join", ssid="Home", password="correct horse", country="TR")["online"])
        profile = next((self.dir / "net").glob("yaver-*"))
        self.assertEqual(profile.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("correct horse", str(self.pi.calls))

    def test_wrong_password_leaves_nothing(self):
        self.pi.join = (4, "", "Error: Secrets were required, but not provided.")
        self.assertEqual(self.phone().ask("wifi_join", ssid="Home", password="wrongwrong")["code"], "WRONG_PASSWORD")
        self.assertEqual(list((self.dir / "net").iterdir()), [])

    def test_wrong_password_keeps_the_old_one(self):
        self.phone().ask("wifi_join", ssid="Home", password="firstpassword")
        self.pi.join = (4, "", "Secrets were required")
        self.phone().ask("wifi_join", ssid="Home", password="wrongwrong")
        self.assertIn("firstpassword", next((self.dir / "net").glob("yaver-*")).read_text())

    def test_password_cannot_add_lines(self):
        self.assertEqual(self.phone().ask("wifi_join", ssid="Home", password="12345678\n[x]")["code"], "BAD_PASSWORD")
        self.assertIn("psk=\\sa\\\\b", y.wifi_profile("n", "s", " a\\b"))
        self.assertIn("ssid=97;10;98;", y.wifi_profile("n", "a\nb", ""))
        self.assertIn("key-mgmt=sae", y.wifi_profile("n", "s", "12345678", sae=True))

    def test_owner_of_a_new_box_then_locked(self):
        self.agent("box-setup.json", {"code": "ABC123", "publicKey": "cHVi", "port": 1})
        got = self.phone().ask("owner")
        self.assertEqual(got["way"], "pair")
        self.assertNotIn("ABC123", json.dumps(got))
        self.agent("config.json", {"auth_token": "t"})
        self.assertEqual(self.phone().ask("wifi_list")["code"], "NOT_OWNER")
        self.assertEqual(self.phone().ask("wifi_list", key="guess")["code"], "NOT_OWNER")
        self.assertTrue(self.phone().ask("wifi_list", key=got["setupKey"])["ok"])
        self.assertEqual(self.phone().ask("owner", key=got["setupKey"])["code"], "HAS_OWNER")

    def test_label_box_proves_itself(self):
        key = SigningKey.generate()
        self.agent("provision.json", {"deviceId": "d1", "claimSecret": "label", "ed25519Seed": y.b64(bytes(key))})
        phone = self.phone()
        key.verify_key.verify(f"yaver-box-setup|d1|{phone.hello['pk']}".encode(), base64.b64decode(phone.hello["sig"]))
        self.assertEqual(phone.ask("owner")["way"], "claim")
        self.agent("config.json", {"auth_token": "t"})
        self.assertTrue(self.phone().ask("wifi_list", key="label")["ok"])

    def test_repeat_and_foreign_message(self):
        phone = self.phone()
        sent = phone.pack("hotspot_get")
        phone.c.answer(sent)
        self.assertEqual(phone.open(phone.c.answer(sent))["code"], "REPEATED")
        self.assertEqual(json.loads(self.phone().c.answer(sent)), {"error": "UNREADABLE"})

    def test_hotspot_opens_only_when_offline(self):
        self.phone().ask("hotspot_set", mode="auto")
        ups = lambda: [c for c in self.pi.calls if "up" in c]
        self.pi.net = "full"
        self.box.tick(0); self.box.tick(200)
        self.assertEqual(ups(), [])
        self.pi.net = "none"
        self.box.tick(300); self.box.tick(380)
        self.assertEqual(ups(), [])
        self.box.tick(391)
        self.assertEqual(len(ups()), 1)

    def wires(self):
        for name, driver in {"eth0": "bcmgenet", "eth1": "r8152", "usb0": "rndis_host"}.items():
            (self.dir / "sys" / name / "device").mkdir(parents=True)
            (self.dir / "drivers" / driver).mkdir(parents=True)
            (self.dir / "sys" / name / "device" / "driver").symlink_to(self.dir / "drivers" / driver)
        self.pi.devices = ("eth0:ethernet:connected:Wired\neth1:ethernet:disconnected:\n"
                           "usb0:ethernet:connected:yaver-sim\nlo:loopback:unmanaged:\n")
        self.pi.full = ("eth0", "usb0")
        self.pi.route = "default via 192.168.1.1 dev eth0 proto dhcp metric 100\ndefault via 192.168.8.1 dev usb0 metric 700\n"

    def shares(self):
        return [c for c in self.pi.calls if y.PC_SHARE in c]

    def test_pc_port_is_off_until_asked_then_shared(self):
        self.wires()
        self.box.tick(0)
        self.assertEqual(self.shares(), [])
        got = self.phone().ask("network_set", forPc=True)
        self.assertEqual((got["using"], got["pcConnected"], got["swapped"], got["sim"]), ("cable", True, False, True))
        self.box.tick(15)
        self.assertEqual(len(self.shares()), 1)

    def test_never_gives_addresses_on_a_home_network(self):
        self.wires()
        self.pi.router_on_pc_port = True
        self.assertTrue(self.phone().ask("network_set", forPc=True)["swapped"])
        self.pi.router_on_pc_port = False  # the router restarts
        self.box.tick(15); self.box.tick(30)
        self.assertEqual(self.shares(), [])

    def test_home_internet_dies_and_the_sim_takes_over(self):
        self.wires()
        self.phone().ask("network_set", forPc=True)
        self.pi.full = ("usb0",)
        self.pi.route = self.pi.route.replace("metric 100", "metric 20100")
        self.box.tick(15)
        got = self.phone().ask("network_get", key=None)
        self.assertEqual((got["using"], got["online"], got["pcConnected"]), ("sim", True, True))
        self.phone().ask("network_set", simForPc=False)
        self.assertIn("down", self.shares()[-1])

    def test_prepare_writes_once(self):
        conf = self.dir / "conf" / "90.conf"
        self.box.prepare(conf)
        self.assertIn("interval=30", conf.read_text())
        self.assertIn("route-metric=700", (self.dir / "net" / "yaver-sim.nmconnection").read_text())
        before = len(self.pi.calls)
        self.box.prepare(conf)
        self.assertEqual(len(self.pi.calls), before)

    def test_check_names_the_broken_step(self):
        self.wires()
        steps = self.phone().ask("network_check")["steps"]
        self.assertEqual([s["name"] for s in steps], ["Connected by", "Box address", "Router 192.168.1.1", "Internet", "Names (DNS)"])
        self.assertFalse(steps[1]["ok"])

    def test_frames(self):
        data, joiner, done = bytes(range(256)) * 5, y.Joiner(), None
        for part in y.frames(7, data, 16):
            done = joiner.feed(part)
        self.assertEqual(done, (7, data))
        parts = list(y.frames(8, data, 16))
        joiner = y.Joiner()
        self.assertIsNone([joiner.feed(p) for p in parts[:3] + parts[4:]][-1])


if __name__ == "__main__":
    unittest.main()
