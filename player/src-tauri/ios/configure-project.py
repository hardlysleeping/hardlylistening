#!/usr/bin/env python3
"""Add the Swift native-audio bridge to Tauri's generated XcodeGen spec."""

import argparse
from pathlib import Path
import shutil
import subprocess

import yaml

IOS = Path(__file__).resolve().parent
TAURI = IOS.parent
BRIDGE = "HardlyListeningBridge"


def configure(generated):
    spec_path = generated / "project.yml"
    spec = yaml.safe_load(spec_path.read_text())
    targets = spec["targets"]
    apps = [
        target
        for target in targets.values()
        if target.get("type") == "application" and target.get("platform") == "iOS"
    ]
    if len(apps) != 1:
        raise SystemExit("Expected a single iOS application in Tauri's project.yml.")

    app = apps[0]
    bridge = generated / BRIDGE
    bridge.mkdir(exist_ok=True)
    shutil.copy2(IOS / "NativeAudioBridge.swift", bridge)

    app_base = app.setdefault("settings", {}).setdefault("base", {})
    app_base.setdefault("SWIFT_VERSION", "5.0")
    sources = app.setdefault("sources", [])
    if {"path": bridge.name} not in sources:
        sources.append({"path": bridge.name})
    dependencies = app.setdefault("dependencies", [])
    for framework in ("AVFoundation.framework", "MediaPlayer.framework"):
        entry = {"sdk": framework}
        if entry not in dependencies:
            dependencies.append(entry)
    spec_path.write_text(yaml.safe_dump(spec, sort_keys=False, width=200))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--generated", type=Path, default=TAURI / "gen" / "apple")
    parser.add_argument("--spec-only", action="store_true")
    args = parser.parse_args()
    configure(args.generated)
    if not args.spec_only:
        subprocess.run(
            ["xcodegen", "generate", "--spec", "project.yml"],
            cwd=args.generated,
            check=True,
        )
