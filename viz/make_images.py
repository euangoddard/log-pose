"""Generate the favicon PNGs and the Open Graph share image into viz/public/.

    uv run python -m viz.make_images        # or, from viz/: npm run images

Needs `rsvg-convert` (Homebrew: `brew install librsvg`) and public/data.json (run `npm run data` first).

The share image is drawn from real data but only from the first EAST_BLUE_END episodes, so a link preview can
never spoil anyone. The icons are a plain straw hat, not any official artwork.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from xml.sax.saxutils import escape

PUBLIC = Path(__file__).resolve().parent / "public"
EAST_BLUE_END = 61  # last episode of the first saga: safe for anyone who has started watching

# Straw Hat theme (validated in style.css).
NAVY, NAVY_2, LINE = "#0b1830", "#10203c", "#243a60"
TEXT, TEXT_2 = "#f3f0e6", "#a9b6cf"
BLUE, RED, STRAW, YELLOW = "#3f8ef0", "#e0303a", "#c4931c", "#f2c12e"

HAT = """
  <ellipse cx="24" cy="31" rx="22" ry="7" fill="{yellow}"/>
  <path d="M10 30 C10 15 16 9 24 9 C32 9 38 15 38 30 Z" fill="{yellow}"/>
  <path d="M10.4 25 C14 27.6 34 27.6 37.6 25 L38 30 C34 32.4 14 32.4 10 30 Z" fill="{red}"/>
  <g fill="none" stroke="#7a5a10" stroke-opacity=".45" stroke-width="1" stroke-linecap="round">
    <path d="M15 19 C20 17 28 17 33 19"/><path d="M13 23 C19 21 29 21 35 23"/><path d="M6 33 C14 36 34 36 42 33"/>
  </g>""".format(yellow=YELLOW, red=RED)


def favicon_svg() -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">'
        f'<rect width="48" height="48" rx="11" fill="{NAVY}"/>'
        f'<g transform="translate(2.4 3) scale(.9)">{HAT}</g></svg>\n'
    )


def og_svg(data: dict) -> str:
    episodes = data["episodes"][:EAST_BLUE_END]
    wiki_ids = [c[0] for c in data["characters"]]
    # appearances per character within the safe window, in order of first appearance
    seen: dict[int, list[int]] = {}
    for n, ep in enumerate(episodes, start=1):
        for x in ep[3]:
            seen.setdefault(x >> 3, []).append(n)
    rows = [ci for ci, eps in seen.items() if len(eps) >= 3]
    rows.sort(key=lambda ci: (seen[ci][0], ci))

    crew = {"Roronoa Zoro", "Nami", "Usopp", "Sanji"}
    x0, y0, w, h = 650, 70, 500, 490
    kx, ky = w / EAST_BLUE_END, h / len(rows)
    bh = max(ky - 1.6, 1.5)
    bars = []
    for r, ci in enumerate(rows):
        wid = wiki_ids[ci]
        colour, alpha = (RED, 1) if wid == "Monkey D. Luffy" else (STRAW, 1) if wid in crew else (BLUE, 0.8)
        eps = seen[ci]
        start = prev = eps[0]
        for e in eps[1:] + [None]:
            if e is not None and e == prev + 1:
                prev = e
                continue
            x = x0 + (start - 1) * kx
            bars.append(
                f'<rect x="{x:.1f}" y="{y0 + r * ky:.1f}" width="{max((prev - start + 1) * kx - 1, 2):.1f}" '
                f'height="{bh:.1f}" rx="{min(2.5, bh / 2):.1f}" fill="{colour}" fill-opacity="{alpha}"/>'
            )
            if e is not None:
                start = prev = e

    font = "Helvetica Neue, Helvetica, Arial, sans-serif"
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="g1" cx="12%" cy="-10%" r="70%"><stop offset="0" stop-color="{RED}" stop-opacity=".22"/><stop offset="1" stop-color="{RED}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="95%" cy="110%" r="60%"><stop offset="0" stop-color="{YELLOW}" stop-opacity=".14"/><stop offset="1" stop-color="{YELLOW}" stop-opacity="0"/></radialGradient>
    <linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="{NAVY}" stop-opacity=".95"/><stop offset=".12" stop-color="{NAVY}" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="1200" height="630" fill="{NAVY}"/>
  <rect width="1200" height="630" fill="url(#g1)"/>
  <rect width="1200" height="630" fill="url(#g2)"/>
  <rect x="{x0 - 16}" y="{y0 - 16}" width="{w + 32}" height="{h + 32}" rx="18" fill="{NAVY_2}" stroke="{LINE}"/>
  {''.join(bars)}
  <rect x="{x0 - 16}" y="{y0 - 16}" width="{w + 32}" height="{h + 32}" rx="18" fill="url(#fade)"/>
  <g transform="translate(64 92) scale(2.6)">{HAT}</g>
  <text x="64" y="270" font-family="{font}" font-size="86" font-weight="700" fill="{TEXT}" letter-spacing="1">Log <tspan fill="{RED}">Pose</tspan></text>
  <text font-family="{font}" font-size="34" fill="{TEXT}">
    <tspan x="64" y="335">Every One Piece character,</tspan>
    <tspan x="64" y="379">episode by episode.</tspan>
  </text>
  <text font-family="{font}" font-size="24" fill="{TEXT_2}">
    <tspan x="64" y="440">Spoiler-free: set how far you've watched,</tspan>
    <tspan x="64" y="472">then search and explore who appears with whom.</tspan>
  </text>
  <text x="64" y="560" font-family="{font}" font-size="18" fill="{TEXT_2}" opacity=".8">{escape("Fan-made · unofficial · data: One Piece Wiki & TVmaze (CC BY-SA)")}</text>
  <rect x="0" y="622" width="400" height="8" fill="{RED}"/>
  <rect x="400" y="622" width="400" height="8" fill="{YELLOW}"/>
  <rect x="800" y="622" width="400" height="8" fill="{BLUE}"/>
</svg>
"""


def render(svg: str, target: Path, width: int, height: int | None = None) -> None:
    args = ["rsvg-convert", "--format=png", f"--width={width}", f"--output={target}"]
    if height:
        args.append(f"--height={height}")
    subprocess.run(args, input=svg.encode(), check=True)


def main() -> None:
    if not shutil.which("rsvg-convert"):
        raise SystemExit("rsvg-convert not found: brew install librsvg")
    data = json.loads((PUBLIC / "data.json").read_text(encoding="utf-8"))
    icon = favicon_svg()
    (PUBLIC / "favicon.svg").write_text(icon, encoding="utf-8")
    render(icon, PUBLIC / "favicon-32.png", 32)
    render(icon, PUBLIC / "apple-touch-icon.png", 180)
    render(og_svg(data), PUBLIC / "og-image.png", 1200, 630)
    for name in ("favicon.svg", "favicon-32.png", "apple-touch-icon.png", "og-image.png"):
        print(f"wrote viz/public/{name} ({(PUBLIC / name).stat().st_size / 1024:.0f} KiB)")


if __name__ == "__main__":
    main()
