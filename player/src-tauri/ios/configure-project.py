#!/usr/bin/env python3
"""Add the Swift native-audio bridge to Tauri's generated XcodeGen spec.

CarPlay Phase 2 is opt-in: `--carplay` copies the guarded scene delegate, links
`CarPlay.framework` and writes the CarPlay scene manifest. Without the flag the project behaves
exactly as Phase 1 (system Now Playing only) and the scene file is not compiled.
"""

import argparse
from pathlib import Path
import shutil
import subprocess

import yaml

IOS = Path(__file__).resolve().parent
TAURI = IOS.parent
BRIDGE = "HardlyListeningBridge"
CARPLAY_CONDITION = "CARPLAY_SCENE"


def _set_carplay_condition(app_base, enabled):
    key = "SWIFT_ACTIVE_COMPILATION_CONDITIONS"
    existing = str(app_base.get(key, "$(inherited)"))
    tokens = [token for token in existing.split() if token != CARPLAY_CONDITION]
    if enabled:
        tokens.append(CARPLAY_CONDITION)
    app_base[key] = " ".join(tokens)


def _set_scene_manifest(app, enabled):
    info = app.get("info")
    if not isinstance(info, dict):
        if not enabled:
            return
        info = {}
        app["info"] = info
    properties = info.get("properties")
    if not isinstance(properties, dict):
        if not enabled:
            return
        properties = {}
        info["properties"] = properties
    if enabled:
        properties["UIApplicationSceneManifest"] = {
            "UIApplicationSupportsMultipleScenes": True,
            "UISceneConfigurations": {
                "CPTemplateApplicationSceneSessionRoleApplication": [
                    {
                        "UISceneConfigurationName": "CarPlay",
                        "UISceneDelegateClassName": "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate",
                    }
                ]
            },
        }
    else:
        properties.pop("UIApplicationSceneManifest", None)


def configure(generated, carplay=False):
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
    scene_copy = bridge / "CarPlaySceneDelegate.swift"
    if carplay:
        shutil.copy2(IOS / "CarPlaySceneDelegate.swift", scene_copy)
    elif scene_copy.exists():
        scene_copy.unlink()

    app_base = app.setdefault("settings", {}).setdefault("base", {})
    app_base.setdefault("SWIFT_VERSION", "5.0")
    _set_carplay_condition(app_base, carplay)
    _set_scene_manifest(app, carplay)
    sources = app.setdefault("sources", [])
    if {"path": bridge.name} not in sources:
        sources.append({"path": bridge.name})
    dependencies = app.setdefault("dependencies", [])
    frameworks = ["AVFoundation.framework", "MediaPlayer.framework"]
    if carplay:
        frameworks.append("CarPlay.framework")
    for framework in frameworks:
        entry = {"sdk": framework}
        if entry not in dependencies:
            dependencies.append(entry)
    if not carplay:
        dependencies[:] = [
            entry
            for entry in dependencies
            if entry != {"sdk": "CarPlay.framework"}
        ]
    spec_path.write_text(yaml.safe_dump(spec, sort_keys=False, width=200))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--generated", type=Path, default=TAURI / "gen" / "apple")
    parser.add_argument("--spec-only", action="store_true")
    parser.add_argument(
        "--carplay",
        action="store_true",
        help="include the guarded Phase 2 CarPlay scene skeleton and framework",
    )
    args = parser.parse_args()
    configure(args.generated, carplay=args.carplay)
    if not args.spec_only:
        subprocess.run(
            ["xcodegen", "generate", "--spec", "project.yml"],
            cwd=args.generated,
            check=True,
        )
