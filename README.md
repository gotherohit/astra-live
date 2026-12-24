# Astra Live `v0.1.0-beta.15`

> [!WARNING]
> **Early Public Beta (Work in Progress):** Astra Live is under active development and still has rough edges — including voice recognition tuning, multi-monitor edge cases, and occasional misclicks on complex web UIs. Significant improvements are planned. Please test carefully and share feedback or bug reports!

**Astra Live** is a native Windows desktop voice-and-vision companion app for **Astra**. It lets you control desktop apps naturally by voice or text — hands-free, steerable mid-action, and safe by default.

## Key Features

- **Liquid Glass Command Capsule**: Always-on-top, draggable floating command pill at the top center of your screen with a live mic waveform, task progress bar, and an expandable **Activity & Settings** control center.
- **Pluggable Voice Ears**:
  - **Local Whisper (Offline HTTP & Built-in Streaming WebSocket)**: Zero cloud quota, one-click installer with PC compatibility check, custom drive/folder picker (`C:` / `D:`), and automatic server lifecycle.
  - **Groq STT (`whisper-large-v3`)**: Fast cloud transcription with free-tier support.
  - **Gemini Live** & **OpenAI Realtime** / **OpenAI STT**.
- **Pluggable Vision & Action Brains**:
  - **ChatGPT Subscription** (via official Codex CLI sign-in)
  - **Anthropic Claude API**, **OpenAI API**, **OpenRouter (any vision model)**, **Gemini Vision**, **Custom OpenAI-Compatible** (Ollama / LM Studio / vLLM), and **Antigravity (`agy`)**.
- **Click-Through Visual Overlay & Whiteboard**: Renders an animated AI cursor, focus highlights, click ripples, persistent voice-answerable clarification prompts, approval cards, and hand-drawn diagrams, arrows and notes on top of any Windows app.
- **Native Win32 Input & UI Automation (`koffi`)**: Direct C FFI to `user32.dll`, `ole32.dll`, and `oleaut32.dll` (`IUIAutomation`) for exact element grounding. PowerShell is used only to read the list of installed apps.
- **Safety & Human Takeover**: Approval cards for sensitive actions, instant pause on `Esc` or deliberate mouse movement, silent by default (opt-in Voice Replies), and separate session history in `~/.astra/live-sessions/`.

- **Opens any installed app**: Finds everything in the Start menu by its everyday name ("open Excel", "open Premiere Pro").
- **Starts sooner, clicks more reliably**: Harmless steps such as opening an app can begin before you finish speaking, several steps run in one go, and each click checks where the control is right now.
- **Live audio + video brain**: One live model (Gemini Live or OpenAI Realtime) hears you and sees your screen. The fastest option; it streams your screen to that provider while a session runs.
- **Draws and explains**: Paints with the mouse in apps such as Paint, and sketches hand-drawn diagrams on top of your screen until you close them. A stronger model draws much better.
- **Creates pictures** with your Gemini or OpenAI key, always after asking you first.
- **Ask before acting**: Careful, Balanced (default) or Hands-free. Payments, passwords and system changes always ask. Approve by voice ("yes" / "no") or with the card.
- **Fast model first** (ChatGPT brain): A quick model handles simple requests and hands harder work, such as detailed drawings, to the model you choose.
- **Keeps up with new models**: If a provider retires a model, Astra Live switches to the next best one and tells you.
- **Listening off without stopping**: The shortcut switches the microphone off while a task goes on. Questions and approvals still appear, and say whether listening is on.
- **Noisy room** (optional): With a TV or other people nearby, checks that words were meant for Astra Live before acting on them.
- **Uses the keys you saved in Astra**: Read-only, including keys Astra protects with Windows (`/keys secure`). A key you type into Astra Live is saved in `~/.astra/live-config.json` and used first.

How it works inside: [docs/hear-target-see.md](docs/hear-target-see.md).

## Installing on Windows (Beta)

Download the latest `Astra-Live-Setup-*.exe` from the [GitHub Releases](../../releases) page and run it.

### Windows SmartScreen & Smart App Control

Because this is an **early beta**, the installer is **not yet Authenticode code-signed** (official Windows code signing is planned for future stable releases):

- **Windows Defender SmartScreen:** On *"Windows protected your PC"*, click **More info** → **Run anyway**.
- **Windows 11 Smart App Control:** If Smart App Control is **On**, Windows may block unsigned `.exe` installers without showing *"Run anyway"*. You have two options:
  1. **Run from source** (`git clone`, `npm install`, `npm start`) — no unsigned `.exe` needed.
  2. **Toggle Smart App Control** in **Windows Security → App & browser control → Smart App Control** → **Off**. *(Caveat: On updated Windows 11 builds, Smart App Control can be turned back On without resetting Windows. On older Windows 11 builds where the toggle is locked after turning Off, re-enabling it may require a Windows reset — only turn it off if you are comfortable with that tradeoff.)*

### Uninstalling & Updating

- **One-click in-app updates:** When a newer release is published on GitHub, a green **`Update vX.Y.Z ↓`** pill appears inside the Astra Live panel — click it to download and launch the upgrade installer in place.
- **Clean uninstall:** Open Windows **Settings → Apps → Installed apps → Astra Live → Uninstall** (your `~/.astra/` settings are preserved).

If you prefer to verify the download or build it yourself:

- **Verify SHA-256 checksum** (compare against the checksum posted on the GitHub Release):
  ```powershell
  Get-FileHash .\Astra-Live-Setup-0.1.0-beta.15.exe -Algorithm SHA256
  ```
- **Or run directly from source**:
  ```bash
  npm install
  npm run build
  npm start
  ```

### Shortcuts & Controls

- **Live model** (Settings → Voice Ear, for Gemini Live and OpenAI Realtime): leave it on Auto, pick another live model, or type its name. It is tested before it is saved.
- **`Ctrl+Shift+Space`**: Switch listening on or off from any app. A running task goes on; `Esc` or "stop" ends it. An amber microphone with a line through it means listening is off. Choose other keys in **Settings → Listening on / off**. If another program already uses it, Astra Live takes `Alt+Shift+Space` (or `Ctrl+Shift+F9`) and tells you.
- **Listening off while working** (Settings, off by default): Listening goes off shortly after a task starts and comes back when it ends. When a card asks something, press the shortcut to answer by voice, or use the card.
- **Noisy room** (Settings, off by default): A small, quick model checks whether words were meant for Astra Live. It gets the words, the running task, your recent requests and any open question. The words go to the service that already hears your microphone, or with Local Whisper to your Action Brain's service. The check usually takes under a second, and two to three with Local Whisper and the ChatGPT brain. Saying "stop" and answering an approval with "yes" or "no" skip it. Ignored words are shown for a few seconds: say them again or click **Use it**.
- **`Esc` or deliberate mouse movement**: Immediately pause automation and take control.
- **Orb emblem click / drag**: Click to expand/collapse the panel; drag to reposition anywhere on screen.
- **Expand button (`⌘`)**: Open the **Activity** and **Settings** tabs (Voice Ear, Action Brain, Local Whisper installer, API keys, Voice Replies, Screen Stream, Session History).

## Local Whisper Requirements

Local Whisper runs 100% offline on CPU (no GPU required for `Tiny` / `Base`):

| Model | Download | RAM Needed | Speed on 8-core CPU |
|---|---|---|---|
| `Tiny` (`ggml-tiny.en.bin`) | ~75 MB | ~300 MB | ~0.2–0.4 s (Fastest) |
| `Base` (`ggml-base.en.bin`) | ~142 MB | ~500 MB | ~0.5–1.0 s (Recommended for CPU) |
| `Small` (`ggml-small.en.bin`) | ~466 MB | ~1.2 GB | ~2–4 s |
| `Large-v3 Turbo Q5` | ~574 MB | ~1.1 GB | GPU recommended (slow on CPU) |

You can choose any drive or folder (e.g. `D:\whisper`) inside **Settings → Voice Ear → Browse…** before downloading.

## Scripts

```bash
npm run typecheck   # TypeScript type-checking
npm run build       # Compile main/preload (tsc) + bundle renderers (esbuild)
npm test            # Run Vitest unit & Win32 ABI test suite
npm run smoke       # Run interactive Electron smoke test
npm run dist:win    # Build Windows x64 NSIS installer (release/Astra-Live-Setup-*.exe)
```

## Release & Code Signing Roadmap

Tagging a release (e.g. `git tag v0.1.0-beta.15 && git push origin v0.1.0-beta.15`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to build, test, and publish `Astra-Live-Setup-<version>.exe` and `SHA256SUMS.txt` on Windows x64.

Once Astra Live graduates from early beta, Windows Authenticode code signing (via Azure Trusted Signing, SignPath, or another trusted signing provider) will be enabled in the release workflow so installers run cleanly without SmartScreen or Smart App Control warnings.

## License

[MIT](LICENSE)
