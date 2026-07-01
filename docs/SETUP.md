# Maelstrom — Setup Guide (new machine)

Two ways to run the app on a new Windows PC. **Option A needs no developer
tools at all** — start there unless you plan to modify the code.

---

## Option A — Just run it (recommended)

Download the Windows installer from the GitHub Releases page:

- `Maelstrom_0.1.0_x64-setup.exe` — installer that adds a Start-menu
  entry. Run it, click through, launch.

**Requirements:** Windows 10/11 with the *WebView2 runtime* — preinstalled
on all up-to-date Windows 10/11 systems. If the app opens to a blank
window, install WebView2 from Microsoft's "Evergreen Runtime" page and
relaunch.

That's it. Open a PDF and read `docs\USER-GUIDE.md` for how everything
works.

---

## Option B — Developer setup (build from source)

### Requirements

1. **Node.js ≥ 22.13** — https://nodejs.org (the pdfjs library requires
   22.13+; Node 24 is what the project was built with).
2. **Rust** — https://rustup.rs. Two toolchain choices on Windows:

   **B1. MSVC (default — recommended):** `rust-toolchain.toml` already
   pins `stable-x86_64-pc-windows-msvc`. Install the Rust MSVC toolchain
   (rustup's default host) and the **Visual Studio C++ Build Tools** (the
   C++ workload provides `link.exe`):
   ```powershell
   winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
   ```
   MSVC is Tauri's officially supported Windows toolchain and has **no
   path restrictions** (so a user folder with a space in it, like
   `C:\Users\First Last\...`, is fine).

   **B2. GNU (alternative):** change the `rust-toolchain.toml` channel to
   `stable-x86_64-pc-windows-gnu`, install it with `rustup toolchain
   install stable-x86_64-pc-windows-gnu`, AND install **mingw-w64** (e.g.
   via winlibs.com or MSYS2) so that `windres.exe` is on your PATH — the
   GNU resource compiler is not bundled with rustup. Two constraints:
   - the repo must live at a path **without spaces** (GNU windres splits
     include paths at spaces);
   - the app crate's `crate-type` omits `cdylib` (GNU ld can't handle a
     desktop Tauri app's export count — leave it as is; it's only needed
     for mobile builds).

### Build & run

```powershell
# from the repo root
cd app
npm install          # restores node_modules (not copied to the drive)
npm test
npm run tauri dev    # development app window
npm run tauri build  # release exe + installer (in src-tauri\target\release\)
```

First `tauri dev`/`build` compiles ~480 Rust crates — several minutes,
once; afterwards it's incremental.

### Repository layout

```
app/                      the Tauri application
  src/pipeline/           the reconstruction pipeline (pure TS, fully tested)
  src/components/         React UI (PDF pane, editor, selection, panels)
  src/export/             markdown / html / docx / print exporters
  src-tauri/              Rust shell (window, dialogs, file access)
docs/                     user and setup documentation
```

### Git on the flash drive

The full git history travels with the project. Flash-drive file systems
don't record ownership, so git refuses to operate until you allow it:

```powershell
git config --global --add safe.directory <path-to-repo>
```

`git status` may also show every text file as modified right after the
copy — that's line-ending bookkeeping (CRLF), not content changes. Best
practice: copy the folder onto the main PC's internal drive and work
from there.

### Troubleshooting

| Symptom | Fix |
|---|---|
| `windres ... No such file or directory` during cargo build | Repo path contains a space (GNU toolchain) — move it, or switch to MSVC (B1) |
| `linker link.exe not found` | MSVC toolchain selected but VS Build Tools not installed — install them or switch to GNU (B2) |
| `export ordinal too large` at link | `cdylib` was re-added to `app/src-tauri/Cargo.toml` crate-type — remove it |
| Blank app window | Install the WebView2 Evergreen Runtime |
| Tests fail with fixture mismatches | Fixtures vs extraction drift — run `node scripts/smoke-viewer.mjs` to see the first mismatch |
