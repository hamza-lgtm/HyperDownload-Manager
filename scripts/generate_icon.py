"""Generate high-resolution application icons (.icns, .ico, .png, .svg, and macOS tray template)
for HyperDownload Manager across macOS, Windows, and Linux.
"""

from __future__ import annotations

import io
import math
import shutil
import struct
import zlib
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFilter

    HAS_PIL = True
except ImportError:
    HAS_PIL = False


ROOT_DIR = Path(__file__).resolve().parent.parent
BUILD_DIR = ROOT_DIR / "build"
PUBLIC_DIR = ROOT_DIR / "public"


def write_icns_from_png_map(dest: Path, png_by_ostype: list[tuple[bytes, bytes]]) -> None:
    """Write a spec-compliant Apple ICNS container embedding PNG icon representations."""
    chunks: list[bytes] = []
    for ostype, png_bytes in png_by_ostype:
        if len(ostype) != 4:
            raise ValueError(f"Invalid ICNS OSType: {ostype!r}")
        entry_len = 8 + len(png_bytes)
        chunks.append(ostype + struct.pack(">I", entry_len) + png_bytes)
    body = b"".join(chunks)
    header = b"icns" + struct.pack(">I", 8 + len(body))
    dest.write_bytes(header + body)


def _encode_rgba_png(width: int, height: int, rgba_rows: list[bytes]) -> bytes:
    """Pure-Python RGBA PNG encoder (fallback when Pillow is not installed)."""

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw, level=9))
        + _chunk(b"IEND", b"")
    )


def _render_monochrome_tray_png_stdlib(size: int) -> bytes:
    """Render a crisp monochrome black+alpha download arrow icon for macOS menu bar template."""
    rows: list[bytes] = []
    cx = (size - 1) / 2.0
    for y in range(size):
        ny = y / float(size)
        row = bytearray()
        for x in range(size):
            nx = (x - cx) / float(size)
            alpha = 0
            # Top vertical shaft
            if 0.14 <= ny <= 0.56 and abs(nx) <= 0.11:
                alpha = 255
            # Downward chevron / arrowhead
            elif 0.44 <= ny <= 0.72:
                progress = (ny - 0.44) / 0.28
                half_w = 0.30 * (1.0 - progress)
                if abs(nx) <= half_w:
                    alpha = 255
            # Bottom tray bar
            if 0.78 <= ny <= 0.88 and abs(nx) <= 0.34:
                alpha = 255
            row.extend((0, 0, 0, alpha))
        rows.append(bytes(row))
    return _encode_rgba_png(size, size, rows)


def create_master_icon(size: int = 1024) -> "Image.Image":
    """Render a 1024x1024 supersampled icon for crisp Lanczos downsampling."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    # 1. Create macOS squircle / rounded rectangle mask
    margin = int(size * 0.055)
    corner_radius = int(size * 0.22)
    mask = Image.new("L", (size, size), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(
        [margin, margin, size - margin, size - margin],
        radius=corner_radius,
        fill=255,
    )

    # 2. Render rich diagonal/radial gradient background
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bg_pixels = bg.load()
    for y in range(size):
        ny = y / size
        for x in range(size):
            nx = x / size
            t = nx * 0.45 + ny * 0.55
            dist_glow = math.hypot(nx - 0.28, ny - 0.22)
            glow = max(0.0, 1.0 - dist_glow * 1.45)

            r = int(12 + (28 - 12) * (1 - t) + 18 * glow)
            g = int(20 + (95 - 20) * (1 - t) + 115 * (glow**1.4))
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

    # 5. Foreground glyphs
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fg_draw = ImageDraw.Draw(fg)

    shaft_w = int(size * 0.15)
    col_gap = int(size * 0.022)
    seg_w = (shaft_w - 2 * col_gap) // 3
    left_x = cx - shaft_w // 2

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

    shaft_top = int(size * 0.295)
    head_top = int(size * 0.485)
    tip_y = int(size * 0.685)
    wing_half = int(size * 0.225)

    fg_draw.rounded_rectangle(
        [cx - shaft_w // 2, shaft_top, cx + shaft_w // 2, head_top + int(size * 0.05)],
        radius=int(size * 0.025),
        fill=(255, 255, 255, 255),
    )

    arrow_points = [
        (cx - wing_half, head_top),
        (cx + wing_half, head_top),
        (cx, tip_y),
    ]
    fg_draw.polygon(arrow_points, fill=(255, 255, 255, 255))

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

    tray_y = int(size * 0.775)
    tray_h = int(size * 0.068)
    tray_half_w = int(size * 0.255)
    fg_draw.rounded_rectangle(
        [cx - tray_half_w, tray_y - tray_h // 2, cx + tray_half_w, tray_y + tray_h // 2],
        radius=tray_h // 2,
        fill=(56, 189, 248, 255),
    )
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

    combined_fg = Image.alpha_composite(chevron_layer, fg)
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow_alpha = combined_fg.split()[3].point(lambda p: int(p * 0.45))
    shadow_solid = Image.new("RGBA", (size, size), (5, 10, 25, 255))
    shadow.paste(shadow_solid, (0, int(size * 0.02)), shadow_alpha)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=int(size * 0.022)))

    img = Image.alpha_composite(img, shadow)
    img = Image.alpha_composite(img, combined_fg)
    return img


def create_mac_tray_template(size: int = 36) -> "Image.Image":
    """Render a crisp monochrome template icon for the macOS Menu Bar (adapts to Light/Dark mode)."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    cx = size // 2
    shaft_w = max(2, int(size * 0.20))
    draw.rounded_rectangle(
        [cx - shaft_w // 2, int(size * 0.14), cx + shaft_w // 2, int(size * 0.56)],
        radius=max(1, shaft_w // 4),
        fill=(0, 0, 0, 255),
    )
    draw.polygon(
        [
            (int(size * 0.20), int(size * 0.44)),
            (int(size * 0.80), int(size * 0.44)),
            (cx, int(size * 0.72)),
        ],
        fill=(0, 0, 0, 255),
    )
    bar_h = max(2, int(size * 0.11))
    draw.rounded_rectangle(
        [int(size * 0.16), int(size * 0.78), int(size * 0.84), int(size * 0.78) + bar_h],
        radius=max(1, bar_h // 2),
        fill=(0, 0, 0, 255),
    )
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


def _generate_with_pil() -> None:
    master = create_master_icon(1024)

    icon_512 = master.resize((512, 512), Image.Resampling.LANCZOS)
    icon_256 = master.resize((256, 256), Image.Resampling.LANCZOS)
    icon_512.save(BUILD_DIR / "icon.png", format="PNG")
    icon_256.save(PUBLIC_DIR / "icon.png", format="PNG")

    # Windows multi-resolution .ico
    ico_sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    icon_512.save(BUILD_DIR / "icon.ico", format="ICO", sizes=ico_sizes)
    icon_512.save(
        PUBLIC_DIR / "favicon.ico",
        format="ICO",
        sizes=[(64, 64), (32, 32), (16, 16)],
    )

    # macOS multi-resolution .icns (Retina + standard sizes up to 1024x1024)
    icns_specs: list[tuple[bytes, int]] = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
        (b"ic11", 32),   # 16@2x
        (b"ic12", 64),   # 32@2x
        (b"ic13", 256),  # 128@2x
        (b"ic14", 512),  # 256@2x
    ]
    png_entries: list[tuple[bytes, bytes]] = []
    cache: dict[int, bytes] = {}
    for ostype, dim in icns_specs:
        if dim not in cache:
            buf = io.BytesIO()
            resized = master if dim == 1024 else master.resize((dim, dim), Image.Resampling.LANCZOS)
            resized.save(buf, format="PNG")
            cache[dim] = buf.getvalue()
        png_entries.append((ostype, cache[dim]))
    write_icns_from_png_map(BUILD_DIR / "icon.icns", png_entries)

    # macOS Menu Bar template icons (1x and 2x Retina)
    tray_2x = create_mac_tray_template(36)
    tray_1x = tray_2x.resize((18, 18), Image.Resampling.LANCZOS)
    tray_1x.save(BUILD_DIR / "trayTemplate.png", format="PNG")
    tray_2x.save(BUILD_DIR / "trayTemplate@2x.png", format="PNG")

    # Extension icons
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


def _generate_stdlib_fallback() -> None:
    """Fallback generator when Pillow is unavailable, assembling build/ assets from existing PNGs."""
    pub_png = PUBLIC_DIR / "icon.png"
    pub_ico = PUBLIC_DIR / "favicon.ico"
    ext_128 = ROOT_DIR / "extensions" / "chrome" / "icon128.png"
    ext_16 = ROOT_DIR / "extensions" / "chrome" / "icon16.png"

    if pub_png.exists():
        shutil.copy2(pub_png, BUILD_DIR / "icon.png")
    if pub_ico.exists():
        shutil.copy2(pub_ico, BUILD_DIR / "icon.ico")

    entries: list[tuple[bytes, bytes]] = []
    if ext_16.exists():
        entries.append((b"icp4", ext_16.read_bytes()))
    if ext_128.exists():
        entries.append((b"ic07", ext_128.read_bytes()))
    if pub_png.exists():
        png_256 = pub_png.read_bytes()
        entries.append((b"ic08", png_256))
        entries.append((b"ic13", png_256))
    if entries:
        write_icns_from_png_map(BUILD_DIR / "icon.icns", entries)

    (BUILD_DIR / "trayTemplate.png").write_bytes(_render_monochrome_tray_png_stdlib(18))
    (BUILD_DIR / "trayTemplate@2x.png").write_bytes(_render_monochrome_tray_png_stdlib(36))


MACOS_ENTITLEMENTS_PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
    <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
    <true/>
    <key>com.apple.security.cs.disable-library-validation</key>
    <true/>
    <key>com.apple.security.network.client</key>
    <true/>
    <key>com.apple.security.network.server</key>
    <true/>
    <key>com.apple.security.files.user-selected.read-write</key>
    <true/>
    <key>com.apple.security.files.downloads.read-write</key>
    <true/>
  </dict>
</plist>
"""

MACOS_ENTITLEMENTS_INHERIT_PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
    <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
    <true/>
    <key>com.apple.security.cs.disable-library-validation</key>
    <true/>
    <key>com.apple.security.inherit</key>
    <true/>
  </dict>
</plist>
"""


def ensure_macos_entitlements() -> None:
    """Ensure macOS Hardened Runtime entitlements plists exist for electron-builder."""
    main_plist = BUILD_DIR / "entitlements.mac.plist"
    inherit_plist = BUILD_DIR / "entitlements.mac.inherit.plist"
    if not main_plist.exists():
        main_plist.write_text(MACOS_ENTITLEMENTS_PLIST, encoding="utf-8")
    if not inherit_plist.exists():
        inherit_plist.write_text(MACOS_ENTITLEMENTS_INHERIT_PLIST, encoding="utf-8")


def main() -> None:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    if HAS_PIL:
        _generate_with_pil()
    else:
        _generate_stdlib_fallback()

    (PUBLIC_DIR / "icon.svg").write_text(SVG_CONTENT, encoding="utf-8")
    (BUILD_DIR / "icon.svg").write_text(SVG_CONTENT, encoding="utf-8")
    ensure_macos_entitlements()

    print("Successfully generated icons and macOS entitlements in build/ and public/!")


if __name__ == "__main__":
    main()
