"""Generate high-resolution application icons (.ico, .png, .svg) for HyperDownload Manager."""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter


ROOT_DIR = Path(__file__).resolve().parent.parent
BUILD_DIR = ROOT_DIR / "build"
PUBLIC_DIR = ROOT_DIR / "public"


def create_master_icon(size: int = 1024) -> Image.Image:
    """Render a 1024x1024 supersampled icon for crisp Lanczos downsampling."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    # 1. Create squircle / rounded rectangle mask
    margin = int(size * 0.055)
    corner_radius = int(size * 0.22)
    mask = Image.new("L", (size, size), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(
        [margin, margin, size - margin, size - margin],
        radius=corner_radius,
        fill=255,
    )

    # 2. Render rich diagonal/radial gradient background (deep slate-navy -> electric blue -> indigo)
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bg_pixels = bg.load()
    for y in range(size):
        ny = y / size
        for x in range(size):
            nx = x / size
            # Diagonal blend + top-left cyan glow
            t = (nx * 0.45 + ny * 0.55)
            dist_glow = math.hypot(nx - 0.28, ny - 0.22)
            glow = max(0.0, 1.0 - dist_glow * 1.45)

            r = int(12 + (28 - 12) * (1 - t) + 18 * glow)
            g = int(20 + (95 - 20) * (1 - t) + 115 * (glow ** 1.4))
            b = int(48 + (225 - 48) * (1 - t) + 55 * glow)
            bg_pixels[x, y] = (
                max(0, min(255, r)),
                max(0, min(255, g)),
                max(0, min(255, b)),
                255,
            )

    img.paste(bg, (0, 0), mask)

    # 3. Inner glowing border on the squircle
    border_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    b_draw = ImageDraw.Draw(border_layer)
    b_draw.rounded_rectangle(
        [margin + 4, margin + 4, size - margin - 4, size - margin - 4],
        radius=corner_radius - 4,
        outline=(96, 185, 255, 130),
        width=int(size * 0.016),
    )
    img = Image.alpha_composite(img, border_layer)

    # 4. Subtle ambient cyan glow behind the center arrow
    glow_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    g_draw = ImageDraw.Draw(glow_layer)
    cx, cy = size // 2, int(size * 0.48)
    g_rad = int(size * 0.28)
    g_draw.ellipse(
        [cx - g_rad, cy - g_rad, cx + g_rad, cy + g_rad],
        fill=(56, 189, 248, 72),
    )
    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(radius=int(size * 0.08)))
    img = Image.alpha_composite(img, glow_layer)

    # 5. Drop shadow layer for foreground glyphs
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fg_draw = ImageDraw.Draw(fg)

    # Multi-connection segmented top bars (3 parallel vertical stream segments at top of arrow)
    shaft_w = int(size * 0.15)
    col_gap = int(size * 0.022)
    seg_w = (shaft_w - 2 * col_gap) // 3
    left_x = cx - shaft_w // 2

    # Draw 3 staggered stream pills at top representing multi-connection segments
    pill_offsets = [
        (0, int(size * 0.19), int(size * 0.27), (125, 211, 252, 235)),
        (1, int(size * 0.15), int(size * 0.27), (255, 255, 255, 255)),
        (2, int(size * 0.19), int(size * 0.27), (125, 211, 252, 235)),
    ]
    for idx, top_y, bot_y, color in pill_offsets:
        px0 = left_x + idx * (seg_w + col_gap)
        px1 = px0 + seg_w
        fg_draw.rounded_rectangle(
            [px0, top_y, px1, bot_y],
            radius=seg_w // 2,
            fill=color,
        )

    # Main arrow shaft + chevron head
    shaft_top = int(size * 0.295)
    head_top = int(size * 0.485)
    tip_y = int(size * 0.685)
    wing_half = int(size * 0.225)

    # Shaft
    fg_draw.rounded_rectangle(
        [cx - shaft_w // 2, shaft_top, cx + shaft_w // 2, head_top + int(size * 0.05)],
        radius=int(size * 0.025),
        fill=(255, 255, 255, 255),
    )

    # Arrowhead polygon
    arrow_points = [
        (cx - wing_half, head_top),
        (cx + wing_half, head_top),
        (cx, tip_y),
    ]
    fg_draw.polygon(arrow_points, fill=(255, 255, 255, 255))

    # Secondary speed chevron above/behind main arrowhead for acceleration feel
    chevron_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    c_draw = ImageDraw.Draw(chevron_layer)
    c_top = int(size * 0.37)
    c_wing = int(size * 0.185)
    c_thick = int(size * 0.036)
    c_draw.line(
        [(cx - c_wing, c_top), (cx, c_top + int(size * 0.12)), (cx + c_wing, c_top)],
        fill=(56, 189, 248, 210),
        width=c_thick,
        joint="curve",
    )

    # Bottom download tray / U-bracket with glowing cyan progress bar
    tray_y = int(size * 0.775)
    tray_h = int(size * 0.068)
    tray_half_w = int(size * 0.255)
    fg_draw.rounded_rectangle(
        [cx - tray_half_w, tray_y - tray_h // 2, cx + tray_half_w, tray_y + tray_h // 2],
        radius=tray_h // 2,
        fill=(56, 189, 248, 255),
    )
    # Bright cyan-white highlight inside the progress bar (75% fill)
    fg_draw.rounded_rectangle(
        [
            cx - tray_half_w + int(size * 0.012),
            tray_y - tray_h // 2 + int(size * 0.012),
            cx + int(tray_half_w * 0.45),
            tray_y + tray_h // 2 - int(size * 0.012),
        ],
        radius=max(4, (tray_h - int(size * 0.024)) // 2),
        fill=(224, 242, 254, 255),
    )

    # Create soft drop shadow behind fg + chevron
    combined_fg = Image.alpha_composite(chevron_layer, fg)
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow_alpha = combined_fg.split()[3].point(lambda p: int(p * 0.45))
    shadow_solid = Image.new("RGBA", (size, size), (5, 10, 25, 255))
    shadow.paste(shadow_solid, (0, int(size * 0.02)), shadow_alpha)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=int(size * 0.022)))

    img = Image.alpha_composite(img, shadow)
    img = Image.alpha_composite(img, combined_fg)
    return img


SVG_CONTENT = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="bgGrad" x1="64" y1="32" x2="448" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1E68E8"/>
      <stop offset="55%" stop-color="#133888"/>
      <stop offset="100%" stop-color="#0B1536"/>
    </linearGradient>
    <linearGradient id="trayGrad" x1="128" y1="396" x2="384" y2="396" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#E0F2FE"/>
      <stop offset="70%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#0284C7"/>
    </linearGradient>
  </defs>
  <rect x="28" y="28" width="456" height="456" rx="112" fill="url(#bgGrad)" stroke="#60B9FF" stroke-opacity="0.45" stroke-width="8"/>
  <!-- Multi-connection top segments -->
  <rect x="218" y="96" width="20" height="42" rx="10" fill="#7DD3FC"/>
  <rect x="246" y="76" width="20" height="62" rx="10" fill="#FFFFFF"/>
  <rect x="274" y="96" width="20" height="42" rx="10" fill="#7DD3FC"/>
  <!-- Speed chevron -->
  <path d="M162 190L256 252L350 190" stroke="#38BDF8" stroke-opacity="0.85" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <!-- Main download arrow -->
  <rect x="218" y="150" width="76" height="122" rx="12" fill="#FFFFFF"/>
  <path d="M140 248H372L256 352L140 248Z" fill="#FFFFFF"/>
  <!-- Segmented progress bar tray -->
  <rect x="126" y="380" width="260" height="34" rx="17" fill="url(#trayGrad)"/>
</svg>
"""


def main() -> None:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    master = create_master_icon(1024)

    # Save 512x512 and 256x256 PNGs
    icon_512 = master.resize((512, 512), Image.Resampling.LANCZOS)
    icon_256 = master.resize((256, 256), Image.Resampling.LANCZOS)
    icon_512.save(BUILD_DIR / "icon.png", format="PNG")
    icon_256.save(PUBLIC_DIR / "icon.png", format="PNG")

    # Save multi-resolution Windows .ico (256, 128, 64, 48, 32, 16)
    ico_sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    icon_512.save(
        BUILD_DIR / "icon.ico",
        format="ICO",
        sizes=ico_sizes,
    )
    icon_512.save(
        PUBLIC_DIR / "favicon.ico",
        format="ICO",
        sizes=[(64, 64), (32, 32), (16, 16)],
    )

    # Also save SVG in public/ and build/
    (PUBLIC_DIR / "icon.svg").write_text(SVG_CONTENT, encoding="utf-8")
    (BUILD_DIR / "icon.svg").write_text(SVG_CONTENT, encoding="utf-8")

    # Save extension icons (16, 48, 128) in extensions/chrome/, extensions/brave/, and extensions/firefox/
    for ext_dir in [
        ROOT_DIR / "extensions" / "chrome",
        ROOT_DIR / "extensions" / "brave",
        ROOT_DIR / "extensions" / "firefox",
    ]:
        if ext_dir.exists():
            for s in (16, 48, 128):
                master.resize((s, s), Image.Resampling.LANCZOS).save(
                    ext_dir / f"icon{s}.png", format="PNG"
                )

    print("Successfully generated icons in build/, public/, and extensions/!")


if __name__ == "__main__":
    main()

