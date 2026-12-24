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
        self.wifi = "*:Home:80:WPA2\n:Home:40:WPA2\n:Caf\\:e:30:\n:Work:60:WPA2 802.1X\n:New3:50:WPA3\n"

    def __call__(self, *command, timeout=45):
        self.calls.append(command)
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
        self.box = y.Box(self.dir / "agent", self.dir / "state", self.dir / "net", self.pi)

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
