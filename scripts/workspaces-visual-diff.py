from pathlib import Path
import json
import sys

from PIL import Image, ImageChops, ImageDraw


def compare(reference_path: Path, app_path: Path, name: str, output_dir: Path) -> dict:
    reference = Image.open(reference_path).convert("RGB")
    app = Image.open(app_path).convert("RGB")
    # Stitch references are supplied as browser-window captures at ~0.8 zoom.
    # Both HTML and app are rendered at 1467x917, then scaled equally here.
    target = (round(reference.width * 0.8), round(reference.height * 0.8))
    reference = reference.resize(target, Image.Resampling.LANCZOS)
    app = app.resize(target, Image.Resampling.LANCZOS)
    difference = ImageChops.difference(reference, app)
    reference.save(output_dir / f"{name}-stitch-scaled-0.8.png")
    app.save(output_dir / f"{name}-app-scaled-0.8.png")
    difference.save(output_dir / f"{name}-pixel-diff.png")
    side_by_side = Image.new("RGB", (target[0] * 2 + 1, target[1]), "#c6c5d8")
    side_by_side.paste(reference, (0, 0))
    side_by_side.paste(app, (target[0] + 1, 0))
    side_by_side.save(output_dir / f"{name}-side-by-side.png")
    channels = difference.getchannel("R"), difference.getchannel("G"), difference.getchannel("B")
    mean_rgb = [round(sum(channel.getdata()) / (target[0] * target[1]), 3) for channel in channels]
    return {
        "page": name,
        "scaledSize": list(target),
        "meanAbsoluteDifferenceRgb": mean_rgb,
        "meanAbsoluteDifference": round(sum(mean_rgb) / 3, 3),
        "reference": str(reference_path),
        "app": str(app_path),
        "sideBySide": str(output_dir / f"{name}-side-by-side.png"),
        "diff": str(output_dir / f"{name}-pixel-diff.png"),
    }


def main() -> None:
    if len(sys.argv) != 6:
        raise SystemExit("usage: workspaces-visual-diff.py OUTPUT_DIR FIRST_RUN_REFERENCE FIRST_RUN_APP RETURNING_REFERENCE RETURNING_APP")
    output_dir = Path(sys.argv[1])
    output_dir.mkdir(parents=True, exist_ok=True)
    results = [
        compare(Path(sys.argv[2]), Path(sys.argv[3]), "first-run", output_dir),
        compare(Path(sys.argv[4]), Path(sys.argv[5]), "returning", output_dir),
    ]
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
