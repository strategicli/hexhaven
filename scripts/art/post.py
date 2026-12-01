"""Turn picked generator output into game-ready files in web/public/art.
usage: post.py SRC_DIR CUT_DIR OUT_DIR picks.json   (picks: name -> seed)"""
import sys, json, glob, os
from PIL import Image, ImageDraw, ImageChops, ImageFilter
src, cut, out, picks = sys.argv[1], sys.argv[2], sys.argv[3], json.load(open(sys.argv[4]))
os.makedirs(out, exist_ok=True)
def get(name, d=src):
    return Image.open(glob.glob(os.path.join(d, f"{name}_s{picks.get(name, 11)}_*.png"))[0])
def cutout(name):  # background-removed version, made by the rmbg recipe
    return Image.open(glob.glob(os.path.join(cut, f"cut_{name}_*.png"))[0]).convert("RGBA")

def seamless(im):
    """Make a picture repeat with no seam. Blend it with a copy shifted by half, first across, then down:
    near each edge the copy's middle shows (which wraps), and the copy's own seam sits where the original wins."""
    im = im.convert("RGB"); w, h = im.size
    def ramp(n):  # 0 at both edges, 1 from a quarter in
        return [int(255 * max(0.0, min(1.0, min(i, n - 1 - i) / (n * 0.25)))) for i in range(n)]
    mx = Image.new("L", (w, 1)); mx.putdata(ramp(w)); mx = mx.resize((w, h))
    im = Image.composite(im, ImageChops.offset(im, w // 2, 0), mx)
    my = Image.new("L", (1, h)); my.putdata(ramp(h)); my = my.resize((w, h))
    return Image.composite(im, ImageChops.offset(im, 0, h // 2), my)

def save(im, name, q=78, size=None):
    if size: im = im.resize(size, Image.LANCZOS)
    im.save(os.path.join(out, f"{name}.webp"), "WEBP", quality=q, method=6)

def fit(im, box):  # crop RGBA to its visible part, centre it in a transparent square
    im = im.crop(im.getbbox()); s = max(im.size)
    sq = Image.new("RGBA", (s, s)); sq.paste(im, ((s - im.width) // 2, (s - im.height) // 2))
    return sq.resize((box, box), Image.LANCZOS)

def rounded(size, r):
    m = Image.new("L", size); ImageDraw.Draw(m).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), r, fill=255); return m

def card(im, border):
    W, H, B, R = 400, 600, 16, 26
    c = Image.new("RGBA", (W, H))
    frame = Image.new("RGBA", (W, H), border)
    c.paste(frame, (0, 0), rounded((W, H), R))
    hl = Image.new("RGBA", (W - 6, H - 6)); ImageDraw.Draw(hl).rounded_rectangle((0, 0, W - 7, H - 7), R - 3, outline=(255, 240, 200, 90), width=2)
    c.alpha_composite(hl, (3, 3))
    art = im.convert("RGB").resize((W - 2 * B, H - 2 * B), Image.LANCZOS)
    c.paste(art, (B, B), rounded(art.size, R - B // 2))
    return c

for t in ["forest", "hills", "pasture", "fields", "mountains", "desert", "sea"]:
    save(seamless(get(t)), t, q=72, size=(512, 512))
RES_BORDER, DEV_BORDER = (122, 78, 38, 255), (54, 72, 128, 255)
for r in ["brick", "lumber", "wool", "grain", "ore"]:
    save(card(get(f"card-{r}"), RES_BORDER), f"card-{r}")
    save(fit(cutout(f"card-{r}"), 96), f"icon-{r}", q=85)
for d in ["knight", "roadBuilding", "yearOfPlenty", "monopoly", "vp"]:
    save(card(get(f"card-{d}"), DEV_BORDER), f"card-{d}")
# The generator drew tiny playing-card letters in the corners; keep only the middle of the pattern.
back = get("card-back"); w, h = back.size
save(card(back.crop((int(w * .16), int(h * .14), int(w * .84), int(h * .86))), (40, 34, 28, 255)), "card-back")
for n in ["robber", "trophy"]:
    save(fit(cutout(n), 256), n, q=85)
# number disc: cut out, then trim to a clean circle so the drawn numbers sit dead centre
disc = fit(cutout("token"), 160); m = Image.new("L", disc.size); ImageDraw.Draw(m).ellipse((2, 2, 157, 157), fill=255)
disc.putalpha(ImageChops.multiply(disc.getchannel("A"), m)); save(disc, "token", q=85)
ic = get("icon").convert("RGB")
for s in (512, 192):
    ic.resize((s, s), Image.LANCZOS).quantize(colors=200, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG).save(os.path.join(out, f"icon-{s}.png"), optimize=True)
tot = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out))
print(f"{len(os.listdir(out))} files, {tot/1024:.0f} KB")
