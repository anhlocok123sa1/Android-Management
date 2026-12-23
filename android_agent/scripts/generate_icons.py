#!/usr/bin/env python3
"""
Generate crisp, modern Android launcher icons (WEBP and PNG)
for SGL Agent according to Android specification and Option A design.
"""

import os
from PIL import Image, ImageDraw

DENSITIES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

CANVAS_SIZE = 1024

def interpolate_color(c1, c2, factor):
    return tuple(int(a + (b - a) * factor) for a, b in zip(c1, c2))

def create_base_art():
    # RGBA high-resolution canvas
    img = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 1. Background Gradient (Dark Slate: #0F172A to #1E293B)
    c_start = (15, 23, 42, 255)
    c_end = (30, 41, 59, 255)
    for y in range(CANVAS_SIZE):
        factor = y / CANVAS_SIZE
        line_color = interpolate_color(c_start, c_end, factor)
        draw.line([(0, y), (CANVAS_SIZE, y)], fill=line_color)

    # 2. Tech Radar Concentric Rings
    cx, cy = CANVAS_SIZE // 2, CANVAS_SIZE // 2
    radar_color_1 = (56, 189, 248, 30)
    radar_color_2 = (56, 189, 248, 20)
    draw.ellipse([cx - 380, cy - 380, cx + 380, cy + 380], outline=radar_color_1, width=12)
    draw.ellipse([cx - 260, cy - 260, cx + 260, cy + 260], outline=radar_color_2, width=10)

    # Crosshair tick marks
    tick_color = (56, 189, 248, 40)
    draw.line([(cx, 60), (cx, 160)], fill=tick_color, width=8)
    draw.line([(cx, CANVAS_SIZE - 160), (cx, CANVAS_SIZE - 60)], fill=tick_color, width=8)
    draw.line([(60, cy), (160, cy)], fill=tick_color, width=8)
    draw.line([(CANVAS_SIZE - 160, cy), (CANVAS_SIZE - 60, cy)], fill=tick_color, width=8)

    # 3. Hexagon IoT Shield Coordinates
    scale = CANVAS_SIZE / 108.0
    hex_pts = [
        (54 * scale, 24 * scale),
        (80 * scale, 39 * scale),
        (80 * scale, 69 * scale),
        (54 * scale, 84 * scale),
        (28 * scale, 69 * scale),
        (28 * scale, 39 * scale),
    ]

    # Shield Inner Fill
    draw.polygon(hex_pts, fill=(15, 23, 42, 235))

    # Shield Neon Border with Glow
    glow_color = (0, 245, 212, 70)
    draw.polygon(hex_pts, outline=glow_color, width=38)
    border_color = (0, 245, 212, 255)
    draw.polygon(hex_pts, outline=border_color, width=28)

    # 4. SGL Monogram Top
    # Draw geometric "S G L"
    # S
    s_pts = [
        (422, 335), (388, 335), (388, 370), (422, 370), (422, 405), (388, 405)
    ]
    draw.line(s_pts, fill=(148, 163, 184, 255), width=16, joint="curve")
    # G
    g_pts = [
        (538, 345), (510, 335), (480, 355), (480, 385), (510, 405), (538, 390), (538, 370), (510, 370)
    ]
    draw.line(g_pts, fill=(148, 163, 184, 255), width=16, joint="curve")
    # L
    l_pts = [
        (595, 335), (595, 405), (635, 405)
    ]
    draw.line(l_pts, fill=(148, 163, 184, 255), width=16, joint="curve")

    # 5. Radio / Telemetry Waves
    # Outer Arc (Sky Blue)
    draw.arc([cx - 150, cy - 60, cx + 150, cy + 240], start=205, end=335, fill=(56, 189, 248, 255), width=24)
    # Inner Arc (Neon Teal)
    draw.arc([cx - 85, cy, cx + 85, cy + 170], start=210, end=330, fill=(0, 245, 212, 255), width=24)

    # 6. Central Pulse Node & Traces
    node_y = int(62 * scale)
    # Trace downwards
    draw.line([(cx, node_y + 40), (cx, node_y + 115)], fill=(0, 245, 212, 255), width=15)
    draw.line([(cx - 55, node_y + 20), (cx - 95, node_y + 60)], fill=(56, 189, 248, 255), width=12)
    draw.line([(cx + 55, node_y + 20), (cx + 95, node_y + 60)], fill=(56, 189, 248, 255), width=12)

    # Glow around node
    draw.ellipse([cx - 65, node_y - 65, cx + 65, node_y + 65], fill=(0, 245, 212, 60))
    # Outer Teal node
    draw.ellipse([cx - 48, node_y - 48, cx + 48, node_y + 48], fill=(0, 245, 212, 255))
    # Inner White node
    draw.ellipse([cx - 20, node_y - 20, cx + 20, node_y + 20], fill=(255, 255, 255, 255))

    return img

def create_squircle_mask(size, radius_ratio=0.22):
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    draw.rounded_rectangle([0, 0, size, size], radius=r, fill=255)
    return mask

def create_circle_mask(size):
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse([0, 0, size, size], fill=255)
    return mask

def main():
    base_art = create_base_art()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    res_dir = os.path.normpath(os.path.join(script_dir, "..", "app", "src", "main", "res"))
    project_root = os.path.normpath(os.path.join(script_dir, "..", ".."))
    assets_dir = os.path.join(project_root, "docs", "assets")
    os.makedirs(assets_dir, exist_ok=True)

    # 1. Generate High-Res 512px icon
    highres_img = base_art.resize((512, 512), Image.Resampling.LANCZOS)
    squircle_512 = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    squircle_512.paste(highres_img, (0, 0), create_squircle_mask(512, 0.22))
    highres_path = os.path.join(assets_dir, "sgl_agent_icon_512.png")
    squircle_512.save(highres_path, "PNG")
    print(f"Saved 512x512 icon: {highres_path}")

    # 2. Generate Mipmaps for each density
    for folder, size in DENSITIES.items():
        density_path = os.path.join(res_dir, folder)
        os.makedirs(density_path, exist_ok=True)

        scaled = base_art.resize((size, size), Image.Resampling.LANCZOS)

        # Standard launcher icon (Squircle)
        sq_img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        sq_img.paste(scaled, (0, 0), create_squircle_mask(size, 0.22))
        sq_target = os.path.join(density_path, "ic_launcher.webp")
        sq_img.save(sq_target, "WEBP", quality=95)

        # Round launcher icon (Circle)
        round_img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        round_img.paste(scaled, (0, 0), create_circle_mask(size))
        round_target = os.path.join(density_path, "ic_launcher_round.webp")
        round_img.save(round_target, "WEBP", quality=95)

        print(f"Generated {folder} ({size}x{size}): {sq_target} & {round_target}")

    print("All icons successfully generated!")

if __name__ == "__main__":
    main()
