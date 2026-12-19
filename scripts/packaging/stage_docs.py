"""Stage only end-user documentation beside a packaged MAW executable/application."""
from __future__ import annotations

import argparse
from pathlib import Path
from shutil import copyfile

ROOT = Path(__file__).resolve().parents[2]
FAQ = "FAQ-常见问题.txt"
SKILL = "maw-subtitle-pipeline"


def stage(package: Path) -> None:
    # Only the published guides and product skill; never copy a checkout, local
    # configurations, developer skills, maintenance notes, or arbitrary assets.
    guides = ROOT / "docs/user"
    docs = package / "docs"
    files = [
        (guides / FAQ, docs / FAQ),
        (ROOT / f".agents/skills/{SKILL}/SKILL.md", docs / f"skills/{SKILL}/SKILL.md"),
        (ROOT / "scripts/packaging/release-docs.md.in", docs / "README.md"),
    ]
    for guide in sorted(guides.glob("*.md")):
        files.append((guide, docs / "user" / guide.name))
    for source, destination in files:
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"Expected a documentation file: {source}")
        destination.parent.mkdir(parents=True, exist_ok=True)
        copyfile(source, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path, help="release staging root (docs/ is created inside)")
    stage(parser.parse_args().package)
