# /// script
# requires-python = ">=3.10"
# dependencies = ["Pillow==12.0.0"]
# ///
"""Generate desktop and web icons from Deo's approved, unmodified artwork.

Run with: uv run scripts/generate-icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/branding/miao-git-logo-half-body.png"
ICONS = ROOT / "src-tauri/icons"
WEB = ROOT / "public/branding"
RESAMPLE = Image.Resampling.LANCZOS


def resize(image: Image.Image, size: int) -> Image.Image:
    # Always resize from the master, never from another reduced-size icon.
    return image.resize((size, size), RESAMPLE)


def main() -> None:
    ICONS.mkdir(parents=True, exist_ok=True)
    WEB.mkdir(parents=True, exist_ok=True)
    with Image.open(SOURCE) as original:
        artwork = original.convert("RGBA")

    # Keep the full square composition, including the sprout and Git nodes.
    # The original ends at the cat's body, so add space around all four edges.
    # Round only the background corners; no part of the drawing is removed.
    master = Image.new("RGBA", (1024, 1024), artwork.getpixel((0, 0)))
    master.alpha_composite(resize(artwork, 896), (64, 64))
    mask = Image.new("L", master.size)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, 1023, 1023), radius=204, fill=255)
    master.putalpha(mask)

    png_sizes = {
        "32x32.png": 32,
        "64x64.png": 64,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "512x512.png": 512,
        "icon.png": 1024,
        "StoreLogo.png": 50,
    }
    for size in (30, 44, 71, 89, 107, 142, 150, 284, 310):
        png_sizes[f"Square{size}x{size}Logo.png"] = size
    for name, size in png_sizes.items():
        resize(master, size).save(ICONS / name, optimize=True)

    # Windows embeds native resolutions rather than stretching one bitmap.
    windows_sizes = [(size, size) for size in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)]
    master.save(ICONS / "icon.ico", sizes=windows_sizes)

    # macOS supplies no automatic icon inset. Leave 80 px on each edge of
    # the 1024 px canvas so the tile aligns with other Dock / Finder icons.
    macos = Image.new("RGBA", (1024, 1024))
    macos.alpha_composite(resize(master, 864), (80, 80))
    macos.save(ICONS / "icon.icns")

    for size in (96, 192):
        resize(master, size).save(WEB / f"logo-{size}.png", optimize=True)
    for size in (16, 32):
        resize(master, size).save(WEB / f"favicon-{size}.png", optimize=True)
    master.save(WEB / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    resize(master, 180).save(WEB / "apple-touch-icon.png", optimize=True)

    print("Generated MiaoGit desktop icons, header logos and favicons.")


if __name__ == "__main__":
    main()
