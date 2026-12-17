# AgentDesk: handoff summary

A desktop AI assistant and coding agent, built to feel like Claude Desktop, powered by the user's own Anthropic API key. Electron app, plain HTML/CSS/JS renderer (no bundler), Node main process.

- **Project folder:** `~/agentdesk` (moved off `~/Desktop`, see "Gotchas")
- **Run:** `cd ~/agentdesk && npm install && npm start`
- **Test:** `npm test` (runs `test/run.js` and `test/features.js`)
- **User data:** Electron `userData` folder (settings, encrypted key, chats, projects) and `~/.agentdesk/` (skills, agents, plugins, `mcp.json`)
- **Default model id:** `claude-sonnet-5-5` (editable; the picker lists the models the key can use)

## What exists (all built and working unless noted)

**Chat core**
- Streaming replies, markdown rendering (own small renderer, HTML-escaped), copyable code blocks, Stop button, conversation history saved to disk.
- Agent loop (`src/agent.js`): stream, run requested tools, feed results back, repeat (max 25 turns).
- API key stored with Electron `safeStorage` (OS keychain). Saving it first verifies it with `models.list`; 401/403 rejects it, a network error saves with a warning.

**Tools the assistant can call** (`src/tools.js`)
- `list_dir`, `read_file`, `write_file`, `edit_file`, `run_command` (real shell, 2 min timeout), `load_skill`, `request_folder_access`.
- Writes, edits and commands always ask permission (card in chat: Allow / Always allow this run / Deny).
- File access is limited to **granted folders**. "Put it on my Desktop" makes the assistant call `request_folder_access`, which shows an in-chat card (Allow this folder / Choose another… / Deny). Grants persist in settings; revoke in Settings. Relative paths use the first granted folder.
- Skill folders are additionally **read-only readable** so skills can ship reference files and scripts.

**Composer**
- **+** menu: Upload files (images ≤5 MB, PDFs ≤32 MB, text/code ≤300 KB) and Add folder (grants it). Drag-and-drop and paste of screenshots also work. Attachments show as chips and survive reopening the chat.
- Model picker: custom in-app popover (name + short hint + tick, id only as tooltip). Choosing an agent with `model:` in its file preselects that model.

**Preview side panel** (`src/preview.js`, renderer/app.js)
- Files the assistant writes or edits open as tabs; HTML/SVG/Markdown code blocks get a **Preview** button.
- Preview/Code toggle, Reload, Open in browser, Show in Finder, Copy; resizable. HTML runs in a sandboxed iframe (`allow-scripts allow-forms allow-modals`, no same-origin) loaded from a `file://` URL. Only granted folders and a temp folder can be previewed.

**Sidebar and chat options**
- Per chat (⋯ menu, right-click, or ⋯ by the title): Mark as unread, Pin, Rename, Add to project, Move to group, Archive, Delete (keyboard shortcuts U P R A ⌫).
- Sections: Pinned, projects, groups, Recents, Archived.
- **Projects** = shared instructions (added to the system prompt) plus optional folder, only for chats in that project. **Groups** = plain labels. A chat is in one or the other.
- Menu edits made while a chat is running are not overwritten when it saves (`META` fields in `src/store.js`).

**Appearance**
- Night mode: sun/moon button in the sidebar plus Settings > Appearance (System / Light / Night). Uses `html[data-theme]` and CSS variables (including status colors); `renderer/theme.js` applies it before paint; `nativeTheme.themeSource` makes native dialogs follow.

**Plugins & skills page** (`renderer/library.js`, sidebar button)
- Search, All / Connectors / Skills tabs, on/off switch and ⋯ menu per item. **Add** menu:
  - **Create skill**: manual, or "Draft with Claude" from one sentence.
  - **Skills from Anthropic…**: lists the 19 skills in `github.com/anthropics/skills`, with license badges; installs on click (`src/catalog.js`). Restricted licenses are blocked; no-license skills ask for confirmation.
  - **Upload skill folder…**: import any folder with a `SKILL.md`.
  - **Add connector**: local MCP (command/args/env) or remote MCP (URL + headers); templates for Filesystem, Memory, Sequential thinking. Stored in `~/.agentdesk/mcp.json` (Claude Desktop format, mode 0600).
  - **Install plugin from folder…**: a plugin = folder with `plugin.json`, `skills/`, `agents/`, optional `mcpServers`.
- **Bundled skills** (copied to `~/.agentdesk/skills` on first launch, never overwritten, not re-added once removed): `docx`, `pdf`, `pptx`, `xlsx`, `frontend-design` (Apache-2.0, LICENSE.txt kept) plus sample `code-review`. Each has a `.agentdesk-source.json` marker (origin and license). Installed/bundled skills are view-only; created or imported ones are editable.
- **Not bundled on purpose:** `pdf-reading` (proprietary license forbids copying), `consolidate-memory`, `explain-usage`, `setup-claude` (Claude Desktop only, no license file), `context` (not present on the machine).
- Agents: `~/.agentdesk/agents/*.md` (system prompt body, optional `model:`), chosen from a dropdown. Samples `app-builder` and `researcher`.
- MCP (`src/mcp.js`): stdio and remote (streamable HTTP, then SSE fallback). Tools are namespaced `mcp__server__tool`; every call asks permission. PATH is augmented with Homebrew dirs because macOS GUI apps lack the shell PATH.

## File map

```
main.js            window, IPC, chat:send (system prompt, project, roots, approvals), library/catalog/connector IPC
preload.js         contextBridge API (window.api)
src/agent.js       streaming tool loop
src/tools.js       tools, path sandbox (resolveInside / resolveReadable), request_folder_access
src/store.js       settings, safeStorage key, conversations (+META), projects; _setDir() for tests
src/skills.js      skills/agents/plugins loader, markers, create/update/remove/import, seeding, YAML-ish frontmatter parser
src/catalog.js     Anthropic repo listing/installer (license gate, path-safety, size limits) + draftSkill
src/connectors.js  mcp.json CRUD, validation, templates
src/mcp.js         MCP client manager
src/attachments.js uploads -> API content blocks
src/preview.js     safe file reads for the preview panel, snippet files
renderer/          index.html, styles.css, app.js (chat, sidebar, menus, preview, theme, model picker),
                   library.js (plugins page), markdown.js, theme.js
samples/           bundled skills (with markers), agents, example plugin, mcp.json.example
test/              run.js, features.js, fixtures/echo-mcp-server.js
README.md          user-facing docs
```

## Gotchas learned (save time next session)

- **Electron install on the user's Mac:** Node v26 + Electron's unzip left a half-extracted `node_modules/electron/dist` (no `path.txt`). Fix used: `ditto -x -k ~/Library/Caches/electron/*/electron-v*-darwin-arm64.zip node_modules/electron/dist` then write `path.txt` with `Electron.app/Contents/MacOS/Electron`. Recommending Node 22 LTS is safer. The project was also moved from `~/Desktop` to `~/agentdesk` (iCloud sync on Desktop was suspected).
- **Native `<select>` popups on macOS are drawn outside the window**, so the model list is a custom popover instead.
- **`scrollIntoView` scrolls every ancestor** and shifted the whole layout; use `menu.scrollTop` instead. `html, body` are `overflow: hidden`.
- **CSS order beats intent for equal specificity:** `.model-menu` was overridden by a later `.menu { left: 0 }`; use `.menu.model-menu`.
- **Stacking order:** Plugins page z-index 20 < dialogs (`.modal`) 40 < popup menus (`.ctx-menu`) 50. Dialogs had no z-index and opened *behind* the Plugins page (the "Add menu does nothing" bug).
- **Electron has no `window.prompt`.** Use the in-app `askText()` modal.
- **Anthropic skills use YAML block scalars** (`description: >`, `|-`); `parseFrontmatter` handles them.
- **Claude Code file tools vs shell paths differ**, and `~/agentdesk` must be mounted (request_cowork_directory) to edit it; deleting needs `allow_cowork_file_delete`.
- **Sandbox cannot run Electron** (no display or Electron binary). UI was verified with jsdom smoke scripts (kept in `/tmp`, not in the repo) plus the user's screenshots. In jsdom, evaluate `app.js` and `library.js` as ONE script (top-level `const` doesn't carry between evals), replace `^let convoId` with `var`, and stub `Element.prototype.scrollIntoView`.

## Not verified / known limits

- Visuals and HTML-preview rendering have only been seen through the user's screenshots; the latest dialog z-index fix was verified by CSS check, not by eye.
- Remote connectors that need browser sign-in (OAuth) are not supported; only token/API-key headers.
- `run_command` and MCP servers are not OS-sandboxed (approval prompts are the guard). Symlinks inside granted folders are not resolved.
- Existing `code-review` sample shows as "Created by you" because it was installed before markers existed.
- No auto-update, no code signing/notarization set up, no conversation search, no Effort selector or "More models" submenu, no "Continue in Code".

## User preferences observed

- Wants Claude Desktop's look and behavior; iterates quickly by sending screenshots of issues.
- Prefers things in-app (permission cards, menus) over typing paths; wants night mode, model picker, preview panel, chat options, skills/connector management.
- Dislikes redundant UI (model name shown twice) and layout glitches.

## Hardening pass (2026-12-16)

- **Symlinks:** `resolveInside`/`resolveReadable` compare real paths (`realish` in `src/tools.js`); dangling links are refused; grep/glob never follow links.
- **Tools:** new `grep`, `glob`; `read_file` takes `offset`/`limit`; `edit_file` takes `replace_all`. File edits are validated *before* the approval card, and the card shows a real diff (`src/diff.js`).
- **Command approvals** (`src/policy.js`): dangerous commands get a red warning and can't be "always allowed"; "Always allow" on a command only covers simple commands of the same program (e.g. `npm`), never chained ones.
- **Agent loop** (`src/agent.js`): retry with backoff on 429/5xx/overloaded/network errors (`retry` event; UI drops the partial text), every `tool_use` always gets a `tool_result` (cancelled on Stop, error if the tool throws), read-only tools run in parallel, `max_turns`/`max_tokens` show a Continue button.
- **Prompt caching** on system, last tool and last message (copies only; saved chats never contain `cache_control`). `usage` events feed a per-reply and per-chat token note; totals saved as `convo.usage`.
- **Prompt injection:** system prompt says tool output is data; MCP output is prefixed with a banner.
- Fixed `--danger: var(--danger)` in light theme CSS.
- New `test/hardening.js` (in `npm test`). None of the UI changes (diff card, retry/usage/Continue notes) have been seen in a real Electron window yet.

## Reliability pass 2

- **Atomic saves** (`src/store.js`): temp file + fsync + rename; previous good version kept as `<file>.bak`; a corrupt file is recovered from it. Deleting a chat removes its `.bak` too.
- **max_tokens** default 16000 (old saved 8192 migrated once, flag `tokensV2`). A reply cut off mid tool call is never executed; the model gets an error telling it to retry in smaller pieces.
- **Context management** (`manageContext` in `src/agent.js`): over ~420k chars, tool results older than the last 4 rounds are marked `cleared` on the saved message (UI still shows full text) and sent as a stub. Permanent marking keeps the prompt-cache prefix stable. UI shows a "cleared N old outputs" note. Not yet: "Summarize and continue".
- **Live command output:** `run_command` streams batched output (`tool_output` events, capped at 100KB) into the tool card.
- Tests in `test/hardening.js`; UI parts unverified in a real window.

## "While you were away" popup

- When a run finishes, fails, or needs a permission click while the main window is not focused (`isAway` in `src/notify.js`), `notifyAway()` in `main.js` shows a small always-on-top popup (`renderer/popup.{html,js,css}`, bridge `preload-popup.js`, which exposes only chat actions). Settings > "When I'm in another app": Small popup (default) / Notification / Off, plus a "Try it" button.
- The popup shows the final reply (markdown, escaped), lets you reply (starts a normal run via `chat:send`; `origin: 'popup'` on events), Stop, Allow/Deny with the diff/warning, and "Open in AgentDesk". Up to 3 cards. Shown with `showInactive()` so it never steals focus.
- `chat:event`s are now `broadcast()` to the main window and (if visible) the popup. Permission requests are tracked in `pendingApprovals`; answering in one window sends `approval_resolved` so the other removes its card; opening that chat replays pending requests (`approvals:replay`). Chats finished while away get the unread dot.
- Main window shows popup-started runs only as "working" + permission cards, then reloads the chat on done (no live streaming of those).
- NOT verified in a real Electron window: `setVisibleOnAllWorkspaces(..., {visibleOnFullScreen:true})` on macOS can hide the Dock icon (code calls `app.dock.show()` afterwards), popup position/size, and system notification clicks. `test/popup.js` covers the popup page with jsdom (run with `NODE_PATH=<folder containing jsdom>`; skipped when jsdom is absent).

## Voice (dictation + hands-free), built 2026-12-17

- **New dependency:** `@huggingface/transformers` (^4.3.2). Run `npm install` after pulling. It was deliberately NOT installed from the Linux sandbox (wrong native binaries for the Mac's `node_modules`).
- **Speech-to-text is on-device Whisper** (`src/stt.js` + `src/stt-worker.js`, a worker thread; q8 models `Xenova/whisper-tiny.en` 42 MB "Fast" or `whisper-base.en` ~80 MB "Accurate"). English only. First use asks before downloading (dialog in `voice:prepare`), cached in `userData/models`. Verified in the sandbox with a real recording through the worker.
- **Speech out** is the browser's `speechSynthesis` (OS voices, offline). `pickVoice` prefers Premium/Enhanced and well-known voices; Settings > Voice lets you pick one, plus speed, and "speak replies" on/off.
- **Controller** `renderer/voice.js` (`createVoice(deps)`, all outside things injected) + pure logic `renderer/voice-core.js` (VAD with adaptive noise floor, 48k->16k downsample, Whisper-hallucination filter ("you", "[BLANK_AUDIO]"), `speakableText` that drops code/URLs/markdown, sentence splitting, voice picking). Composer has a 🎙 dictate button (fills the box, never sends) and a **Talk** hands-free button; a bar above the composer shows state (Listening / Hearing / Transcribing / Working / Speaking), Skip (also Esc) and End voice.
- **Hands-free loop:** listening -> hearing -> transcribing -> working -> speaking -> listening. The mic is ignored while working/speaking (no echo loop; no barge-in yet). **Voice never answers permission requests**: it announces "I need your permission, check the screen" and waits for a click. If you are mid-run and speak, the words go into the box instead of sending.
- **Mic permission:** `systemPreferences.askForMediaAccess`, status via `voice:status`; a session permission handler now allows the microphone only for the main page's top frame (audio only, never camera/screen) and denies a list of risky permissions (geolocation, notifications, usb, clipboard-read...). Packaging: `NSMicrophoneUsageDescription` + `build/entitlements.mac.plist` (audio-input, disable-library-validation for onnxruntime) + `asarUnpack` for the worker and onnxruntime/sharp.
- **Tests:** `test/voice.js` (core), `test/voice-flow.js` (controller, mutation-checked), `test/voice-ui.js` (page wiring, needs jsdom), `test/stt.js` (real model; skips without the package/network; `STT_SAMPLE=<f32 16k raw>` checks real speech).
- **NOT verified in a real Electron window / on a real mic:** getUserMedia + ScriptProcessor capture, macOS permission prompt, `speechSynthesis` voices in Electron, VAD thresholds on a real microphone (tune `VAD` defaults in voice-core.js: `minThreshold` 0.012, `factor` 3, `endSilenceMs` 1100), the model-download dialog, and the packaged build (worker inside asar, onnxruntime unpack).
- Ideas not built: barge-in (talk over the assistant), wake word, multilingual Whisper, a read-aloud button on any message, streaming transcription.

## Good next steps

1. Run the app and eyeball: Plugins page dialogs, preview panel with a generated HTML page, night mode on every screen.
2. Package (`npm run dist:mac`) and set up code signing if sharing it.
3. Ideas: OAuth connectors, conversation search, Effort selector, restoring bundled skills from the UI, OS-level sandbox for commands.
