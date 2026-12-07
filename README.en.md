# Quick Note — 빠른 메모 (v1.1.0)

[한국어](./README.md) | **English**

> ### <span style="color: #eb401b;">Windows 10 / 11 Only</span>
> Does not support macOS or Linux.

## What It's Built For

**It is not a document editor — it's an ultra-fast scratchpad for jotting down and clearing thoughts.**

A tray-resident, autosaving notepad for Windows built on Electron. Instead of opening external files or offering heavy rich-text formatting, it focuses on **summoning a note by shortcut, writing immediately, and deleting it when done**.  
Closing the window only **hides it in the background** rather than quitting, so there is no relaunch delay and no energy wasted hunting through folders. There is no Save button — notes save automatically when you pause typing, hide the window, or switch apps, and stay **plain `.txt` files** with no proprietary format or database so they open cleanly in Windows Notepad even if you uninstall the app.

- **Best suited for**
  - Instant call or meeting notes and temporary scratchpads summoned and dismissed mid-flow
  - Lightweight short-term checklists and daily to-dos you write and delete quickly
  - Always-ready snippets (phrases, commands, contacts) opened without searching via **Per-Note Global Shortcuts** and **View-Only on Open**
  - Quickly polishing short drafts with Local AI and applying them right back into your note
- **Not suited for**
  - Opening or editing external documents (`.hwp`, `.docx`, `.pdf`)
  - Formal reports or rich-text documents with embedded images and styled tables

## Features

- **Autosave** — 0.6s after typing stops, on window blur, when switching notes, and before app quit
- **Side Note List** — Always docked on the right: instant search, favorites, delete, context menu, and saved AI message count (`💬`) indicator
- **Configurable Storage Directory** — Open **`저장 위치 설정` (Storage Settings)** from the system tray menu to point Quick Note at any local or cloud-synced directory (OneDrive, Google Drive, etc.), or reset back to the default `%APPDATA%\빠른메모` folder
- **Markdown & Live Preview** — Editing keeps Markdown syntax visible with subtle syntax coloring; click the preview icon or press `Ctrl+E` to toggle formatted reading view in place
- **View-Only on Open** — Right-click a finished reference note → `Open as view-only` (`열 때 조회 전용으로`) so it opens rendered by default (still editable anytime by toggling preview)
- **Local AI Note Assistant & Editing** — Ask questions and refine the current note using locally installed `gemini`, `claude`, or `agy` (Antigravity) CLIs
  - Click **`✨ AI`** (default `Ctrl+J`, remappable in `Shortcut Settings`) at the bottom-left to open an **in-window floating chat popup** alongside your note without obscuring the editor or side list
  - Switch freely among **`Gemini` · `Claude` · `AGY`** right from the chat popup header (only providers that have passed **`Test Connection`** in AI Settings are enabled; untested providers stay disabled and cannot be selected)
  - **Per-note Context Mode (`대화 유지 안 함` default vs `대화 유지`)** — Defaults to stateless single-shot lookups (`대화 유지 안 함`) on every note; turn on `대화 유지` only on specific analytical/drafting notes where you want multi-turn continuity
  - Both questions and answers include **`Copy`** (`복사하기`), plus one-click **`Replace Note`** (`본문 교체`) and **`Append to End`** (`끝에 추가`) actions backed by CodeMirror transactions (`Ctrl+Z` restores the previous note immediately)
  - Conversation history is tracked **independently per note**, with per-message **`×` delete** buttons and a **`Clear All`** (`전체 초기화`) reset button
  - **Fast-Fail feedback**: if a CLI is missing or unauthenticated, the popup fails immediately without hanging and provides a one-click shortcut to **`AI Settings`** while preserving your typed prompt
- **Standalone AI Settings** — Click the green **`✨ AI ⚙`** pill at the top-left of the AI chat popup (or open from the system tray menu) to configure each CLI (`Gemini` / `Claude` / `Antigravity`), conversation context window (`0–20` turns), custom executable path, model, timeout, and run **`Test Connection`** (`연결 테스트`)
- **Per-Note Global Shortcuts** — Bind a global hotkey to any frequently used note to jump straight to it from anywhere in Windows
- **Transparent Save-Failure Handling** — Never silently drops edits; alerts you in the statusbar and prompts before leaving unsaved work if disk writes fail

## Keyboard Shortcuts

| Action | Shortcut | Scope |
|---|---|---|
| Show / Hide Window | `Ctrl+Alt+M` (remappable) | Global (anywhere) |
| Toggle AI Chat Popup | `Ctrl+J` (remappable) | Editor window |
| New Note | `Ctrl+N` | Editor window |
| Toggle Edit / Preview | `Ctrl+E` | Editor window |
| Run AI Prompt / New Line | `Enter` · `Shift+Enter` | AI chat input |
| Previous / Next Note | `Ctrl+PageUp` · `Ctrl+PageDown` | Editor window |
| Find in Note | `Ctrl+F` · `Ctrl+G` | Editor window |
| Toggle Bold (`**`) | `Ctrl+B` | Editor window |
| Delete Current Line | `Ctrl+D` | Editor window |
| Indent / Outdent (or Table Cell Nav) | `Tab` · `Shift+Tab` | Editor window |
| Close Context Menu · AI Popup / Hide Window | `Esc` | Editor window |

`Show / Hide Window` (global), `Toggle AI Chat Popup` (in-window), and per-note shortcuts can be customized via **`단축키 설정` (Shortcut Settings)** in the tray menu.

## AI Setup Guide

Click the green **`✨ AI ⚙`** button at the top-left of the AI chat popup (or right-click the tray icon → `AI 설정`) to select and configure your local AI CLI.
Make sure your chosen CLI (`gemini`, `claude`, or `agy`) is installed and signed in from your local terminal beforehand.

### 1. Finding Local CLI Executable Paths

If the CLI is already on your system `PATH`, you can leave **Executable Command / File Path** (`실행 명령어 / 파일 경로`) blank and Quick Note will locate it automatically.
If the app reports that the executable cannot be found, locate its full path using the commands below, paste it into AI Settings, and click **`연결 테스트` (Test Connection)**.

#### Windows (Command Prompt · PowerShell)

```powershell
# Locate each CLI executable in PowerShell
Get-Command gemini | Select-Object Source
Get-Command claude | Select-Object Source
Get-Command agy | Select-Object Source
```

```bat
:: Locate each CLI executable in Command Prompt (cmd)
where gemini
where claude
where agy
```

```powershell
# Search directly under your user profile if the CLI is not registered in PATH (may take a moment)
Get-ChildItem -Path $HOME -Include gemini.cmd,claude.cmd,agy.exe -Recurse -File -ErrorAction SilentlyContinue | Select-Object FullName
```

> **Tip**: If `Get-Command` shows a `.ps1` shim or `where` lists an extensionless script alongside a `.cmd`/`.exe` file, enter the full path ending in **`.exe` or `.cmd`** (e.g., `C:\nvm4w\nodejs\claude.cmd` or `C:\Users\<User>\AppData\Local\agy\bin\agy.exe`).

### 2. AI Settings Fields Reference

| Field | Description |
|---|---|
| **Per-AI Connection Setup** | Select each card (`Gemini`, `Claude`, or `Antigravity`) to configure it. Only providers that pass **`연결 테스트` (Test Connection)** (`연결됨 ✓`) become selectable in the AI chat popup. |
| **Context Turns (`이전 대화 맥락 포함 건수`)** | `0` to `20` turns (default `6`). Controls how many recent Q&A pairs from the current note's history are sent along with each one-shot CLI call. Set to `0` to send only the current note and new question. |
| **Executable Command / Path (`실행 명령어 / 파일 경로`)** | Leave blank to auto-detect `gemini`, `claude`, or `agy` via `PATH`. Enter an absolute path only when needed. Changing a path resets verification until `Test Connection` is run again. |
| **Model (`모델 지정`)** | Optional. Leave blank to use your local CLI's default model, or specify an explicit model name. |
| **Response Timeout (`응답 대기 제한 시간`)** | Maximum wait time in seconds (`10`–`600`). Clearing all digits reveals the `응답대기시간` placeholder and automatically applies the default (`120`s). |
| **Test Connection (`연결 테스트`)** | Verifies whether the selected CLI can be invoked and immediately records it as verified (`연결됨 ✓`), unlocking its button in the AI chat popup while untested providers remain disabled. |

### 3. How Note Content & Conversation Context Work

Although each CLI invocation runs non-interactively (`-p`) as a single-shot process, Quick Note assembles the **reference note** and **recent conversation turns** over `stdin` so multi-turn conversations feel seamless.

- **The Reference Note is ALWAYS included regardless of Context Turns**
  - Every prompt is about your note, so **the full reference note is always sent on every query**, even if Context Turns is set to `0`.
  - By default, it captures the note snapshot at the moment you open the `✨ AI` popup.
  - If you edit the note manually while chatting, click **`메모 다시 읽기` (Reload Note)** at the top of the popup to refresh the snapshot. Using **`본문 교체` (Replace Note)** or **`끝에 추가` (Append)** refreshes the snapshot automatically.
- **Defaults to `대화 유지 안 함` (No Context); enable `대화 유지` per note when needed**
  - Every note starts in **`대화 유지 안 함`** (No Context / Single-Shot) mode by default. Click the toggle on the right side of the reference-note bar inside the AI popup to turn on **`대화 유지 (N건)`** for that specific note (persisted per note).
  - **No Context (`대화 유지 안 함` — Default)**: Sends **only `Full Reference Note + New Question`** every time without any prior Q&A history — ideal for large reference notes and clean standalone lookups.
  - **Keep Context (`대화 유지`)**: Active only on notes where you explicitly turn it on, forwarding up to `N` recent Q&A turns for iterative analysis and drafting.
  - For example, if a note has **20 past Q&A turns** and is set to `대화 유지 (2건)`, sending your 21st question delivers three blocks to the AI:
    1. **Full Reference Note** — always included
    2. **Last 2 Q&A Turns** — turns #19 and #20 (older turns #1–#18 are omitted)
    3. **Your 21st Question** — always included
  - Clicking **`×`** on any message bubble permanently removes it from disk and immediately excludes it from future context prompts — handy whenever you want to prune an unwanted answer so it doesn't steer subsequent replies.
  - Because Quick Note manages session history itself, you can switch providers mid-conversation (e.g., `Claude` → `Gemini` or `AGY`) without losing context.

## Running Locally

```bash
npm install
npm start
```

`npm start` builds the esbuild bundles first and launches Electron.

`빠른메모 실행.bat` launches Electron directly without bundling, so **it cannot be used right after a fresh clone** (since `renderer/bundle/` is gitignored). Run `npm start` or `npm run bundle` at least once first.

### Smoke Check

```bash
npm run smoke
```

Boots the real Electron app headlessly to verify that the window mounts and the sandboxed preload bridge is intact.
Because Electron's renderer sandbox forbids `preload` from `require`-ing anything other than `electron`, an accidental `require` silently breaks `window.api` without throwing in plain Node — `npm run smoke` catches that class of failure automatically.

## Building & Deployment

```bash
npm run build
```

Builds an unpacked, instant-launching Windows directory distribution in `dist/win-unpacked/` (`빠른 메모.exe`).

`빌드 후 배포.bat` (backed by `deploy.ps1`) stops any running instance, builds `dist/win-unpacked/`, installs it to `%LOCALAPPDATA%\Programs\빠른메모\`, cleans up any legacy single-file Desktop `.exe`, creates a fast Desktop shortcut (`빠른 메모.lnk`), and registers a Windows Startup shortcut with `--autostart`. Deleting the Desktop shortcut leaves both the installed app and Startup autostart intact.

## Data Storage

By default, data lives under `%APPDATA%\빠른메모\`. Using **`저장 위치 설정` (Storage Settings)** in the tray menu, you can set any custom local or cloud-synced directory (e.g., OneDrive) so `notes\`, `ai-chats\`, and `settings.json` are read from that folder (`storage-config.json` and `ai-workdir\` always stay in local `%APPDATA%\빠른메모\`).

```
%APPDATA%\빠른메모\ (or your configured storage directory)
├─ notes\
│  └─ 20261016-103045.txt         One plain-text file per note (filename = note ID)
├─ ai-chats\
│  └─ 20261016-103045.txt.json    Per-note AI chat history (removed together when a note is deleted)
├─ settings.json                  Shortcuts, favorites, view-only flags, AI config, last note, window bounds
├─ settings.backup.json           Last known-good settings snapshot for automatic corruption recovery
│
└─ (Fixed in local %APPDATA%\빠른메모\)
   ├─ storage-config.json         Configured storage folder path (blank = default path)
   └─ ai-workdir\                 Isolated empty working directory for one-shot AI CLI runs
```

**The filename is the ID.** Favorites, view-only lists, per-note shortcuts, and `ai-chats\` files all key off the `.txt` filename, so deleting or renaming files in Explorer is automatically reconciled on startup.

## Project Structure

```
main.js              App lifecycle & module wiring only
src/main/            Main process — notes, windows, global shortcuts, AI CLI runner & chat store
src/renderer/        Renderer UI — editor, side list, floating AI popup, shortcut & AI settings windows
src/editor-engine.js Sole adapter around CodeMirror 6
shared/              Constants shared between main and renderer (IPC channel names, shortcut labels)
renderer/            HTML & CSS (renderer/bundle/ is generated by esbuild and gitignored)
tools/smoke.js       Headless Electron boot & preload verification
```

Renderer scripts are bundled by esbuild across five entry points (`editor.js`, `settings.js`, `ai-settings.js`, `storage.js`, `preload.js`) into `renderer/bundle/`.

Detailed architecture notes live in **`빠른메모_개발자문서.html`** and **`빠른메모_AI기능_설계보고서.html`**.
End-user help lives in **`빠른메모_사용설명서.html`**, accessible directly from the system tray menu.

## Environment

Windows 11 · Electron 44 · Single runtime dependency (`marked`). Local AI features require at least one of `gemini`, `claude`, or `agy` installed and authenticated locally.
