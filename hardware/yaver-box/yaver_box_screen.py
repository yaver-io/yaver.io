#!/usr/bin/env python3
"""The box's own small screen and the button on its side.

Short press   the screen goes on or off
Hold 2 s      locks the box: nobody sees or controls the PC from afar; hold again to unlock

The lock is a file only this service (root) can write. The agent reads it, see
desktop/agent/box_lock.go. It stays after a power cut.

Screen: 240x320 ST7789 on SPI0. Pins (BCM): DIN 10, CLK 11, CS 8, DC 25, RST 27, BL 18.
Button: GPIO23 to ground. GPIO17 is the PC's power button, 14 and 15 are the USB stick.
"""
import array
import json
import os
import sys
import threading
import time
from pathlib import Path

from yaver_box_setup import Box, read_json

LOCK = Path(os.environ.get("YAVER_BOX_LOCK", "/var/lib/yaver-box-lock/locked"))
DC, RESET, BACKLIGHT, BUTTON = 25, 27, 18, 23
WIDTH, HEIGHT = 320, 240
HOLD, AWAKE, OLD = 2.0, 120, 30

BLUE, WHITE, GREY, GREEN, YELLOW, RED = "#1f2bd6", "#ffffff", "#a9a9b3", "#7dffb0", "#ffd34d", "#ff8a80"
WAYS = {"cable": "Home cable", "wifi": "Home Wi-Fi", "sim": "SIM"}


class Lock:
    def __init__(self, path=LOCK):
        self.path = Path(path)

    def on(self):
        return self.path.exists()

    def turn(self):
        if self.on():
            self.path.unlink()
        else:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.touch(0o644)
            os.sync()  # a power cut right after must not unlock it
        return self.on()


class Press:
    """Turns the button's up and down into 'short' or 'hold'. A hold counts while still held."""

    def __init__(self):
        self.since, self.told = None, False

    def feed(self, down, now):
        if not down:
            short = self.since is not None and not self.told and now - self.since >= 0.03
            self.since, self.told = None, False
            return "short" if short else None
        if self.since is None:
            self.since = now
        if not self.told and now - self.since >= HOLD:
            self.told = True
            return "hold"
        return None


def internet(box):
    port = box.ports().get(box.way_out(), {})
    if not port.get("internet"):
        return "No internet", RED
    return WAYS.get(port["kind"], "Internet"), YELLOW if port["kind"] == "sim" else WHITE


def lines(box, locked, now, net):
    """What the screen says: a title, and rows of (text, colour)."""
    if locked:
        return {"title": "Locked", "rows": [("Nobody can see or", WHITE), ("control the PC.", WHITE),
                                            ("Hold the button for", GREY), ("2 seconds to unlock.", GREY)]}
    if not box.owned():
        return {"title": box.name(), "rows": [("Open the Yaver app", WHITE), ("and choose this name.", WHITE)]}
    agent = read_json(box.agent_dir / "box-screen.json")
    fresh = now - float(agent.get("at") or 0) < OLD
    pc = {"on": ("PC is on", GREEN), "off": ("PC is off or asleep", GREY)}.get(agent.get("pc") if fresh else "", ("PC: not known", GREY))
    if not fresh:
        pc = ("Not ready yet", YELLOW)
    people = int(agent.get("people") or 0) if fresh else 0
    who = ("Nobody is connected", GREY) if not people else ("Someone is connected" if people == 1 else f"{people} people connected", YELLOW)
    return {"title": box.name(), "rows": [pc, net, who]}


class Picture:
    def __init__(self):
        from PIL import Image, ImageDraw, ImageFont
        self.image, self.draw = Image, ImageDraw
        folder = "/usr/share/fonts/truetype/dejavu/"

        def font(name, size):
            try:
                return ImageFont.truetype(folder + name, size)
            except OSError:
                return ImageFont.load_default(size)
        self.big, self.text = font("DejaVuSans-Bold.ttf", 29), font("DejaVuSans.ttf", 25)

    def paint(self, content, locked):
        page = self.image.new("RGB", (WIDTH, HEIGHT), "#000000")
        draw = self.draw.Draw(page)
        draw.rectangle((0, 0, WIDTH, 56), fill=RED if locked else BLUE)
        draw.text((14, 28), content["title"], font=self.big, fill="#000000" if locked else WHITE, anchor="lm")
        for number, (text, colour) in enumerate(content["rows"]):
            draw.text((14, 86 + number * 42), text, font=self.text, fill=colour, anchor="lm")
        return page


def screen_bytes(page):
    """RGB565, high byte first, as the ST7789 wants it."""
    raw = page.tobytes()
    out = array.array("H", (((raw[i] & 0xF8) << 8) | ((raw[i + 1] & 0xFC) << 3) | (raw[i + 2] >> 3) for i in range(0, len(raw), 3)))
    if sys.byteorder == "little":
        out.byteswap()
    return out.tobytes()


class Screen:
    def __init__(self):
        import spidev
        from gpiozero import DigitalOutputDevice
        self.dc, self.reset, self.light = (DigitalOutputDevice(pin) for pin in (DC, RESET, BACKLIGHT))
        self.spi = spidev.SpiDev()
        self.spi.open(0, 0)
        self.spi.max_speed_hz, self.spi.mode = 40_000_000, 0
        for level in (1, 0, 1):
            self.reset.value = level
            time.sleep(0.12)
        # out of sleep, 16-bit colour, landscape, true colours, on
        self.tell(0x11)
        time.sleep(0.12)
        for command, data in ((0x3A, b"\x55"), (0x36, b"\x60"), (0x21, b""), (0x13, b""), (0x29, b"")):
            self.tell(command, data)

    def tell(self, command, data=b""):
        self.dc.off()
        self.spi.writebytes2(bytes([command]))
        if data:
            self.dc.on()
            self.spi.writebytes2(data)

    def show(self, data):
        self.tell(0x2A, bytes((0, 0, (WIDTH - 1) >> 8, (WIDTH - 1) & 255)))
        self.tell(0x2B, bytes((0, 0, (HEIGHT - 1) >> 8, (HEIGHT - 1) & 255)))
        self.tell(0x2C, data)
        self.light.on()

    def dark(self):
        self.light.off()


class Face:
    """When the screen is lit and what it shows. No hardware in here.

    The button is read on its own: asking for the network can take a second."""

    def __init__(self, box, lock, show, dark):
        self.box, self.lock, self.show, self.dark = box, lock, show, dark
        self.lit_until, self.last, self.lit, self.looked, self.content = 0.0, None, False, -99.0, None
        self.net, self.net_at = ("Looking for internet", GREY), -99.0

    def button(self, what, now):
        if what == "hold":
            self.lock.turn()
            self.lit_until, self.looked = now + AWAKE, -99.0
        elif what == "short":
            self.lit_until, self.looked = (0.0 if self.lit else now + AWAKE), -99.0

    def step(self, now, clock):
        if now - self.looked < 2:
            return
        self.looked = now
        locked = self.lock.on()
        if not locked and now - self.net_at >= (10 if self.lit else 60):
            self.net, self.net_at = internet(self.box), now
        content = lines(self.box, locked, clock, self.net)
        # Whoever sits at the PC sees at once that somebody connected, or that something changed.
        if content != self.content:
            if self.content is not None or not self.box.owned():
                self.lit_until = max(self.lit_until, now + AWAKE)
            elif self.lit_until == 0:
                self.lit_until = now + AWAKE
            self.content = content
        if now < self.lit_until or not self.box.owned():
            if not self.lit or self.last != content:
                self.show(content, locked)
                self.last, self.lit = content, True
        elif self.lit:
            self.dark()
            self.lit = False


def main():
    from gpiozero import Button
    lock, press, button = Lock(), Press(), Button(BUTTON, pull_up=True)
    try:
        screen, picture = Screen(), Picture()
        show, dark = (lambda content, locked: screen.show(screen_bytes(picture.paint(content, locked)))), screen.dark
    except Exception as problem:  # noqa: BLE001 - the lock must work on a box without a screen
        print(f"[yaver-box] no screen: {type(problem).__name__}: {problem}", file=sys.stderr, flush=True)
        show, dark = (lambda content, locked: print("[yaver-box] " + json.dumps(content["title"]), flush=True)), (lambda: None)
    face = Face(Box(), lock, show, dark)

    def draw():
        while True:
            try:
                face.step(time.monotonic(), time.time())
            except Exception as problem:  # noqa: BLE001 - never lose the button because of a picture
                print(f"[yaver-box] screen: {type(problem).__name__}", file=sys.stderr, flush=True)
            time.sleep(0.05)
    threading.Thread(target=draw, daemon=True).start()
    while True:
        what = press.feed(button.is_pressed, time.monotonic())
        if what:
            face.button(what, time.monotonic())
        time.sleep(0.02)


if __name__ == "__main__":
    main()
