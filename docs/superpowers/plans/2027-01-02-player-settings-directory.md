# HardlyListening player Settings redesign + release

## Goal

Turn Settings into a grouped directory with focused subpages while preserving every existing control,
gate, ID, aria label and handler. Clarify download storage, add an opt-in account-bound auto-keep for
newly starred songs, then ship a desktop build, IPA, APK and refreshed GitHub release.

## Tasks

1. **Settings directory + subpages**
   - Root: compact account summary + grouped directory rows (icon, title, current summary, chevron).
   - Subpages: Playback & sound (existing EQ), Appearance & layout, Storage & downloads,
     Social & home screen, Menus, Account & connection, App version.
   - Preserve `.signed-in`, `.settings-identity`, `#setname`, close label, menu editor, widget,
     social/sign-out gates and all existing controls.
   - Pass `player` from Shell into Settings for the EQ subpage.
2. **Storage copy + auto-keep**
   - Distinguish Files / iCloud Drive / On My Phone folders from app-internal downloads and explain
     app deletion/folder reconnection; update first-save dialog copy.
   - Add `KeepStore.autoKeep` persisted per account (default off), `setAutoKeep`, and `autoKeepSong`.
   - Trigger only on newly starred songs while enabled and accepted by the server; never unstar,
     albums, offline replay, existing stars, or another account. Never delete keeps.
   - Wire through `Library` star hook + `App` to `KeepStore`.
3. **Tests + verification**
   - Update `Settings.test.ts`, `SettingsSocial.test.ts`, storage/auto-keep/account tests.
   - Update `phone-smoke.cjs` (and journey settings navigation if required).
   - Run `npm run build`, `npm test`, `node tests/visual/snap.cjs`; inspect changed screenshots.
4. **Version + release**
   - Bump version source/package/tauri config consistently.
   - Commit isolated checkout including tracked `player/ui/dist`; push branch/merge and tag release.
   - Build desktop app locally, one iOS IPA via Codemagic, APK via Android toolchain.
   - Upload artifacts and verify release asset sizes/hashes.

## Guardrails

- Work only in `/home/bazzite/apps/hardlylistening-076`; leave `~/apps/hardlylistening` untouched.
- No live-host deployment in this task.
- One CI build per release; no reruns for gate sweeps.
- Parked separately: website catch-up + selected expanded-menu color/glow regression.
