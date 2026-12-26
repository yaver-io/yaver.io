#!/usr/bin/env python3
"""Draws the Yaver mark into every app icon. Run from the repository root: python3 brand/make_icons.py
Needs Pillow; the .icns files need macOS. Change the mark or the colours here, never in a single icon."""
import json, os, re, subprocess, tempfile
from pathlib import Path
from PIL import Image, ImageDraw

GROUND = (184, 67, 26, 255)  # #b8431a, the site's rust
MARK = (246, 242, 234, 255)  # #f6f2ea, the site's cream
ON_LIGHT = (184, 67, 26, 255)  # #b8431a, the mark without a tile on a light page
CLEAR = (0, 0, 0, 0)
# The mark: 121 wide, 141 high.
DOT = (0, 0, 50, 50)
ARM = [(121, 3), (78, 3), (44, 82), (44, 141), (77, 141), (77, 82)]
SVG_MARK = '<circle cx="25" cy="25" r="25"/><path d="M121 3H78L44 82V141H77V82Z"/>'


def draw(size, ground=GROUND, height=0.5, color=MARK, corner=0.0):
    w, h = size
    k = 4 if max(size) <= 2048 else 2
    im = Image.new("RGBA", (w * k, h * k), CLEAR)
    d = ImageDraw.Draw(im)
    if ground != CLEAR:
        d.rounded_rectangle((0, 0, w * k - 1, h * k - 1), radius=corner * w * k, fill=ground)
    s = min(w, h) * k * height / 141
    x, y = w * k / 2 - 60.5 * s, h * k / 2 - 70.5 * s
    d.ellipse([x + DOT[0] * s, y + DOT[1] * s, x + DOT[2] * s, y + DOT[3] * s], fill=color)
    d.polygon([(x + a * s, y + b * s) for a, b in ARM], fill=color)
    return im.resize(size, Image.LANCZOS)


def save(path, image, mode="RGBA"):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    image.convert(mode).save(path)


def banner(path, size, word):
    im = Image.new("RGBA", size, GROUND)
    w = word.copy()
    w.thumbnail((int(size[0] * 0.55), int(size[1] * 0.5)), Image.LANCZOS)
    im.alpha_composite(w, ((size[0] - w.width) // 2, (size[1] - w.height) // 2))
    save(path, im, "RGB")


def main():
    # iOS, watchOS and the website's home-screen icon: square, no transparency.
    save("mobile/assets/icon.png", draw((1024, 1024)), "RGB")
    save("watch/YaverWatch/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png", draw((1024, 1024), height=0.44), "RGB")
    save("web/public/apple-touch-icon.png", draw((180, 180)), "RGB")
    save("yaver-store-assets/oauth-logo/yaver-oauth-appicon.png", draw((512, 512)), "RGB")
    # Android cuts its own shape: gray mark, blue ground set in app.json.
    save("mobile/assets/adaptive-icon.png", draw((1024, 1024), CLEAR, 0.38))
    save("mobile/assets/splash-logo.png", draw((1024, 1024), CLEAR, 0.5))
    # Rounded tiles.
    for path, n in {"web/public/icon-192.png": 192, "web/public/icon-512.png": 512, "desktop/app/assets/icon.png": 512,
                    "desktop/installer/assets/icon.png": 512, "electron/assets/icon.png": 512,
                    "electron/store/assets/store-logo-1080.png": 1080, "electron/store/assets/store-logo-300.png": 300,
                    "yaver-store-assets/oauth-logo/yaver-logo-1024.png": 1024, "yaver-store-assets/oauth-logo/yaver-logo-512.png": 512,
                    "xbox/YaverXbox/Assets/Square150x150Logo.png": 150, "xbox/YaverXbox/Assets/Square44x44Logo.png": 44,
                    "xbox/YaverXbox/Assets/StoreLogo.png": 50}.items():
        save(path, draw((n, n), corner=0.225))
    small = [draw((n, n), height=0.62 if n < 48 else 0.5, corner=0.2) for n in (16, 32, 48, 64, 128, 256)]
    for path in ("desktop/app/assets/icon.ico", "desktop/installer/assets/icon.ico", "electron/assets/icon.ico", "web/public/favicon.ico"):
        some = small[:3] if "favicon" in path else small
        some[-1].save(path, sizes=[i.size for i in some], append_images=some[:-1])
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "i.iconset"
        folder.mkdir()
        for n in (16, 32, 128, 256, 512):
            for k in (1, 2):
                # macOS leaves air around the tile.
                full, tile = n * k, round(n * k * 0.82)
                im = Image.new("RGBA", (full, full), CLEAR)
                im.alpha_composite(draw((tile, tile), corner=0.225), ((full - tile) // 2,) * 2)
                im.save(folder / f"icon_{n}x{n}{'@2x' if k == 2 else ''}.png")
        for path in ("desktop/app/assets/icon.icns", "desktop/installer/assets/icon.icns", "electron/assets/icon.icns"):
            subprocess.run(["iconutil", "-c", "icns", str(folder), "-o", path], check=True)
    # Layered icons: blue behind, mark in front.
    tv = "tvos/YaverTV/Assets.xcassets/App Icon & Top Shelf Image.brandassets/"
    for stack, name, size in (("App Icon - App Store", "", (1280, 768)), ("App Icon", "_1x", (400, 240)), ("App Icon", "_2x", (800, 480))):
        base = f"{tv}{stack}.imagestack/"
        save(f"{base}Back.imagestacklayer/Content.imageset/back{name}.png", Image.new("RGBA", size, GROUND), "RGB")
        save(f"{base}Front.imagestacklayer/Content.imageset/front{name}.png", draw(size, CLEAR, 0.5))
    vision = "visionos/YaverVision/Assets.xcassets/AppIcon.solidimagestack/"
    save(vision + "Back.solidimagestacklayer/Content.imageset/back.png", Image.new("RGBA", (1024, 1024), GROUND), "RGB")
    save(vision + "Middle.solidimagestacklayer/Content.imageset/middle.png", Image.new("RGBA", (1024, 1024), CLEAR))
    save(vision + "Front.solidimagestacklayer/Content.imageset/front.png", draw((1024, 1024), CLEAR, 0.44))
    word = Image.open("mobile/assets/branding/yaver-login-wordmark-light.png").convert("RGBA")
    word = word.crop(word.getbbox())
    for w, h in ((2320, 720), (4640, 1440)):
        banner(f"{tv}Top Shelf Image Wide.imageset/topshelf_{w}x{h}.png", (w, h), word)
    for w, h in ((1920, 720), (3840, 1440)):
        banner(f"{tv}Top Shelf Image.imageset/topshelf_{w}x{h}.png", (w, h), word)
    for app in ("androidtv", "mobile/android"):
        banner(f"{app}/app/src/main/res/drawable-xhdpi/tv_banner.png", (320, 180), word)
    banner("xbox/YaverXbox/Assets/SplashScreen.png", (620, 300), word)
    banner("xbox/YaverXbox/Assets/Wide310x150Logo.png", (310, 150), word)
    # The wordmark on light ground is blue.
    for ext in ("png", "svg"):
        path = Path(f"mobile/assets/branding/yaver-login-wordmark-dark.{ext}")
        if ext == "svg":
            path.write_text(path.read_text().replace("#3d5afe", "#b8431a").replace("#2a3fd0", "#b8431a"))
        else:
            im = Image.open(path).convert("RGBA")
            blue = Image.new("RGBA", im.size, ON_LIGHT)
            blue.putalpha(im.getchannel("A"))
            blue.save(path)
    tile = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="115" fill="#b8431a"/><g fill="#f6f2ea" transform="translate(146.2 128) scale(1.8156)">{SVG_MARK}</g></svg>\n'
    Path("yaver-store-assets/oauth-logo/yaver-logo.svg").write_text(tile)
    Path("web/public/logo.svg").write_text(tile)
    vector = '''<?xml version="1.0" encoding="utf-8"?>
<!-- The Yaver mark, from brand/make_icons.py -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group android:scaleX="0.29" android:scaleY="0.29" android:translateX="36.46" android:translateY="33.56">
        <path android:fillColor="#F6F2EA" android:pathData="M25,0a25,25 0 1,0 0.001,0z" />
        <path android:fillColor="#F6F2EA" android:pathData="M121,3H78L44,82V141H77V82Z" />
    </group>
</vector>
'''
    for app in ("androidtv", "wear"):
        Path(f"{app}/app/src/main/res/drawable/ic_launcher_foreground.xml").write_text(vector)


if __name__ == "__main__":
    main()
