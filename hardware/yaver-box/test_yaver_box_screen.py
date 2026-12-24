import json
import tempfile
import unittest
from pathlib import Path

import yaver_box_screen as s


class FakeBox:
    def __init__(self, folder, owned=True, kind="cable", internet=True):
        self.agent_dir, self.mine, self.kind, self.internet, self.asked = Path(folder), owned, kind, internet, 0

    def owned(self):
        return self.mine

    def name(self):
        return "Yaver Box A1B2"

    def ports(self):
        self.asked += 1
        return {"eth0": {"kind": self.kind, "internet": self.internet}}

    def way_out(self):
        return "eth0"

    def agent(self, pc="on", people=0, at=1000):
        (self.agent_dir / "box-screen.json").write_text(json.dumps({"pc": pc, "people": people, "at": at}))


class ScreenTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.box, self.lock = FakeBox(folder.name), s.Lock(Path(folder.name) / "lock" / "locked")
        self.shown, self.darkened = [], 0
        self.face = s.Face(self.box, self.lock, lambda content, locked: self.shown.append((content, locked)), self.go_dark)

    def go_dark(self):
        self.darkened += 1

    def words(self):
        return " | ".join(text for text, _ in self.shown[-1][0]["rows"])

    def test_button(self):
        press = s.Press()
        self.assertEqual([press.feed(d, t) for d, t in ((True, 0), (True, .3), (False, .4))], [None, None, "short"])
        self.assertEqual([press.feed(d, t) for d, t in ((True, 1), (True, 2.9), (True, 3.1), (True, 9), (False, 9.1))],
                         [None, None, "hold", None, None])
        self.assertEqual([press.feed(d, t) for d, t in ((True, 10), (False, 10.01))], [None, None])  # a spark, not a press

    def test_lock_stays_until_the_button_is_held_again(self):
        self.assertTrue(self.lock.turn())
        self.assertTrue(s.Lock(self.lock.path).on())  # as after a restart
        self.assertFalse(self.lock.turn())
        self.assertFalse(self.lock.on())

    def test_what_it_says(self):
        self.box.agent(people=2)
        self.face.step(0, 1001)
        self.assertEqual(self.words(), "PC is on | Home cable | 2 people connected")
        self.box.kind = "sim"
        self.box.agent(pc="off")
        self.face.step(11, 1005)
        self.assertEqual(self.words(), "PC is off or asleep | SIM | Nobody is connected")
        self.box.internet = False
        self.face.step(30, 9999)
        self.assertEqual(self.words(), "Not ready yet | No internet | Nobody is connected")

    def test_new_box_says_its_name_and_stays_lit(self):
        self.box.mine = False
        self.face.step(0, 1)
        self.face.step(5000, 1)
        self.assertEqual((self.shown[-1][0]["title"], self.darkened), ("Yaver Box A1B2", 0))

    def test_sleeps_and_lights_up_when_somebody_connects(self):
        self.box.agent()
        self.face.step(0, 1000)
        self.face.step(125, 1010)
        self.assertEqual(self.darkened, 1)
        self.face.button("short", 126)
        self.face.step(126, 1010)
        self.assertEqual(len(self.shown), 2)
        self.face.button("short", 127)
        self.face.step(127, 1010)
        self.assertEqual(self.darkened, 2)
        self.box.agent(people=1)
        self.face.step(130, 1010)
        self.assertIn("Someone is connected", self.words())

    def test_locking_shows_at_once(self):
        self.box.agent()
        self.face.step(0, 1000)
        self.face.button("hold", 1)
        self.face.step(1, 1000)
        self.assertEqual((self.shown[-1][0]["title"], self.shown[-1][1]), ("Locked", True))
        self.face.button("hold", 4)
        self.face.step(4, 1000)
        self.assertEqual(self.shown[-1][0]["title"], "Yaver Box A1B2")

    def test_asks_for_the_network_rarely_while_dark(self):
        self.box.agent()
        for t in range(0, 600, 2):
            self.face.step(t, 1000)
        self.assertLessEqual(self.box.asked, 21)

    def test_picture(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("pillow")
        self.assertEqual(s.screen_bytes(Image.new("RGB", (2, 1), "#ff0000")), b"\xf8\x00\xf8\x00")
        self.assertEqual(s.screen_bytes(Image.new("RGB", (1, 1), "#00ff00")), b"\x07\xe0")
        page = s.Picture().paint(s.lines(self.box, True, 0, ("", "")), True)
        self.assertEqual(len(s.screen_bytes(page)), 320 * 240 * 2)


if __name__ == "__main__":
    unittest.main()
