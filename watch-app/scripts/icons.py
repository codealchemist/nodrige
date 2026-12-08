#!/usr/bin/env python3
"""Makes the watch app's images (assets/common.r): run it after adding a panel
icon or changing a colour, and commit what it writes.

  python3 scripts/icons.py [panel icons dir]

- icons/<name>.png: the panels' icons (the config's "icon" names), 48 px,
  white, from esp32-c6-control's data/icons_src/icons8 (the default path is
  that repo checked out next to nodrige). A few get their own colour
  (TINT), and the heart gets an "off" and an "on" version.
- icons/ui_*.png: controls drawn here: previous, play, pause, next, trash,
  chevron, phone player.
- page/icons.js: the names the app has, so the page skips the ones it lacks.
- logo.png (header) and icon.png (the app's icon in the watch's app list),
  from the console's logo.
"""
import os
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "assets", "common.r")
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "..", "..", "esp32-c6-control", "poc", "data", "icons_src", "icons8")
LOGO = os.path.join(ROOT, "..", "web-console", "public", "logo.png")

SIZE = 48
WHITE = (255, 255, 255)
MUTED = (133, 146, 163)
TINT = {"icon_spotify": (30, 215, 96)}
HEART_ON = (244, 63, 94)
SS = 8  # supersampling for the drawn ones


def tinted(im, rgb):
    im = im.convert("RGBA")
    alpha = im.getchannel("A")
    out = Image.new("RGBA", im.size, rgb + (0,))
    out.putalpha(alpha)
    return out


def save(im, name):
    path = os.path.join(OUT, "icons", f"{name}.png")
    im.save(path)
    return path


def drawn(size, paint, rgb=WHITE):
    big = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    paint(ImageDraw.Draw(big), size * SS, rgb + (255,))
    return big.resize((size, size), Image.LANCZOS)


def tri(d, s, c, x0, x1, pad):
    d.polygon([(x0, pad), (x1, s / 2), (x0, s - pad)], fill=c)


def prev_(d, s, c):
    pad = s * 0.2
    d.rectangle([s * 0.16, pad, s * 0.26, s - pad], fill=c)
    d.polygon([(s * 0.84, pad), (s * 0.3, s / 2), (s * 0.84, s - pad)], fill=c)


def next_(d, s, c):
    pad = s * 0.2
    tri(d, s, c, s * 0.16, s * 0.7, pad)
    d.rectangle([s * 0.74, pad, s * 0.84, s - pad], fill=c)


def play(d, s, c):
    tri(d, s, c, s * 0.26, s * 0.84, s * 0.14)


def pause(d, s, c):
    pad = s * 0.16
    r = s * 0.04
    d.rounded_rectangle([s * 0.22, pad, s * 0.42, s - pad], r, fill=c)
    d.rounded_rectangle([s * 0.58, pad, s * 0.78, s - pad], r, fill=c)


def trash(d, s, c):
    w = s * 0.07
    d.rounded_rectangle([s * 0.38, s * 0.1, s * 0.62, s * 0.22], s * 0.04, outline=c, width=int(w))
    d.rounded_rectangle([s * 0.14, s * 0.2, s * 0.86, s * 0.28], s * 0.03, fill=c)
    d.polygon([(s * 0.22, s * 0.32), (s * 0.78, s * 0.32), (s * 0.73, s * 0.9), (s * 0.27, s * 0.9)], fill=c)
    for x in (0.4, 0.6):  # grooves
        d.rounded_rectangle([s * (x - 0.025), s * 0.42, s * (x + 0.025), s * 0.8], s * 0.02, fill=(0, 0, 0, 0))


def phone_player(d, s, c):
    # A phone, with a play triangle on its screen: the phone's player.
    w = int(s * 0.07)
    d.rounded_rectangle([s * 0.24, s * 0.06, s * 0.76, s * 0.94], s * 0.1, outline=c, width=w)
    d.rounded_rectangle([s * 0.42, s * 0.8, s * 0.58, s * 0.85], s * 0.02, fill=c)
    d.polygon([(s * 0.42, s * 0.3), (s * 0.64, s * 0.46), (s * 0.42, s * 0.62)], fill=c)


def chevron(d, s, c):
    d.line([(s * 0.38, s * 0.2), (s * 0.66, s / 2), (s * 0.38, s * 0.8)], fill=c, width=int(s * 0.1), joint="curve")


def logo(size, circle):
    im = Image.open(LOGO).convert("RGB")
    # The mark fills the middle ~70%: crop to it so it reads at small sizes.
    w = im.width
    m = int(w * (0.1 if circle else 0.16))
    im = im.crop((m, m, w - m, w - m)).resize((size, size), Image.LANCZOS).convert("RGBA")
    if circle:
        mask = Image.new("L", (size * SS, size * SS), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, size * SS - 1, size * SS - 1], fill=255)
        im.putalpha(mask.resize((size, size), Image.LANCZOS))
    else:
        # Black is the screen: make it transparent.
        px = im.load()
        for y in range(size):
            for x in range(size):
                r, g, b, _ = px[x, y]
                px[x, y] = (r, g, b, min(255, max(r, g, b) * 3))
    return im


def main():
    os.makedirs(os.path.join(OUT, "icons"), exist_ok=True)
    n = 0
    if os.path.isdir(SRC):
        for f in sorted(os.listdir(SRC)):
            if not f.endswith(".png"):
                continue
            name = f[:-4]
            im = Image.open(os.path.join(SRC, f)).convert("RGBA").resize((SIZE, SIZE), Image.LANCZOS)
            if name == "icon_heart":
                save(tinted(im, MUTED), "icon_heart")
                save(tinted(im, HEART_ON), "icon_heart_on")
            else:
                save(tinted(im, TINT.get(name, WHITE)), name)
            n += 1
    else:
        print(f"no panel icons at {SRC}: kept the ones in assets", file=sys.stderr)
    for name, paint, size in [
        ("ui_prev", prev_, 44),
        ("ui_next", next_, 44),
        ("ui_play", play, 52),
        ("ui_pause", pause, 52),
        ("ui_trash", trash, 40),
        ("ui_chevron", chevron, 32),
        ("ui_phone_player", phone_player, 44),
    ]:
        save(drawn(size, paint), name)
    save(drawn(52, play, (3, 22, 26)), "ui_play_dark")
    save(drawn(52, pause, (3, 22, 26)), "ui_pause_dark")
    names = sorted(f[:-4] for f in os.listdir(os.path.join(OUT, "icons")) if f.endswith(".png"))
    with open(os.path.join(ROOT, "page", "icons.js"), "w") as js:
        js.write("// Made by scripts/icons.py: the images in assets/common.r/icons.\n")
        js.write("export const ICONS = new Set(%s)\n" % repr(names).replace("'", '"'))
    logo(56, False).save(os.path.join(OUT, "logo.png"))
    logo(248, True).save(os.path.join(OUT, "icon.png"))
    print(f"{n} panel icons, 9 controls, logo and app icon in {OUT}")


if __name__ == "__main__":
    main()
