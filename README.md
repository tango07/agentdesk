# AgentDesk

A desktop AI assistant and coding agent built on the Claude API. Chat, stream answers, and let an agent read, write and run code inside a folder you choose, with a permission prompt before every change.

## Run it

```bash
cd ~/Desktop/agentdesk
npm install
npm start
```

On first launch, paste your Anthropic API key in Settings. It is encrypted with your OS keychain (Electron `safeStorage`) and never exposed to the UI code.

## Build an installer

```bash
npm run dist:mac     # .dmg   (run on a Mac)
npm run dist:win     # .exe   (run on Windows)
npm run dist:linux   # AppImage
```

Installers appear in `dist/`. To share them outside your own machine you need code signing (Apple Developer account + notarization on macOS, a certificate on Windows); otherwise the OS will warn on first open.

## Plugins & skills page

Click **🧩 Plugins & skills** in the sidebar. Everything is listed in one place with search, an on/off switch per item, and a **⋯** menu (view/edit, remove). Tabs filter to All, Connectors or Skills.

**Included skills** (copied to `~/.agentdesk/skills` on first launch, Apache-2.0, licenses kept alongside): `docx`, `pdf`, `pptx`, `xlsx`, `frontend-design` from Anthropic, plus a sample `code-review`. Their helper scripts need the usual tools on your machine (Python with `openpyxl`/`python-docx`, Node, LibreOffice for conversions); the assistant asks before running any of them. Remove one and it stays removed.

**Add** menu:

- **Create skill**: write one yourself, or describe it in a sentence and click **Draft** to have Claude write it (uses your API key and the selected model), then edit and save. You can edit skills you created; installed ones are view-only.
- **Skills from Anthropic…**: lists everything in `github.com/anthropics/skills` with its license. Click Install to download one into your skills folder. Skills with restrictive licenses can't be installed; skills with no license file ask you to confirm. Nothing is downloaded until you click.
- **Upload skill folder…**: import any folder that contains a `SKILL.md`.
- **Add connector**: add an MCP server. **Local** runs a command on your computer (templates for Filesystem, Memory and Sequential thinking). **Remote** connects to a URL, with optional headers such as `Authorization: Bearer …`. Connectors that need a browser sign-in (OAuth) aren't supported yet. Connectors are stored in `~/.agentdesk/mcp.json` (same format as Claude Desktop), which can contain keys, so keep it private.
- **Install plugin from folder…**: see below.

A skill's own files (reference docs, scripts) can be read by the assistant, and scripts can be run with your approval. They are not writable.

Skipped on purpose: Anthropic's `pdf-reading`, `consolidate-memory`, `explain-usage` and `setup-claude` skills. The first has a license that forbids copying; the others only make sense inside Claude Desktop.

## Skills

A skill is a folder with a `SKILL.md`, same layout as Claude skills:

```
~/.agentdesk/skills/my-skill/SKILL.md
---
name: my-skill
description: One line telling the model when to use it
---
Step-by-step instructions...
```

Descriptions are listed in every conversation. When one matches, the model calls `load_skill` to read the full instructions. The `SKILL.md` text is loaded on demand. Other files in the skill folder can be read by absolute path (read-only), and scripts can be run with your approval.

## Agents

An agent is a persona with its own system prompt (and optionally its own model):

```
~/.agentdesk/agents/my-agent.md
---
name: my-agent
description: What it is for
model: claude-sonnet-5-5     (optional: preselects this model in the picker)
---
You are ... (system prompt)
```

Pick it from the Agent dropdown at the top of a chat. Two samples (`app-builder`, `researcher`) and one skill (`code-review`) are copied in on first run.

## Night mode

Click the 🌙 / ☀️ button at the bottom of the sidebar to switch between day and night. In Settings > Appearance you can also choose **System** (follows macOS), **Light** or **Night**. The choice is remembered and also applies to native dialogs and scrollbars.

## Chat options, projects and groups

Hover a chat in the sidebar and click **⋯** (or right-click it, or use the **⋯** next to the chat title). The menu has:

- **Mark as unread** (U), **Pin** (P), **Rename** (R), **Archive** (A), **Delete** (⌫). Pressing the letter while the menu is open does the action.
- **Add to project**: pick a project, or search and create one. A project has shared **instructions** (added to every chat in it) and an optional **folder** the assistant can use in those chats. Edit a project with ✎ on its sidebar heading, and start a chat inside it with +.
- **Move to group**: a plain label to organise chats (no instructions). A chat is in a project or a group, not both.

The sidebar shows Pinned, then each project, then groups, then Recents. Archived chats are under **Archived**, where the same menu offers Unarchive.

## Model picker

The dropdown under the message box switches models. With an API key saved, it lists the models your key can use (live from the API); otherwise it shows a short built-in list. Your choice is remembered. An agent with `model:` in its file preselects that model when you pick the agent, and you can still change it.

## Preview panel

A side panel (toggle with **Preview** at the top right, drag its left edge to resize) shows:

- Files the assistant writes or edits, opened automatically as tabs.
- Any HTML, SVG or Markdown code block in the chat, via its **Preview** button.

Each tab has a **Preview / Code** switch, Reload, Open (in your browser or default app), Show in Finder and Copy. HTML runs in a sandboxed frame: its scripts work, but it cannot reach the app or your files. Relative CSS/JS/images next to a saved HTML file load normally. Only files inside folders you granted can be previewed.

## Attachments and folders

Click **+** next to the message box:

- **Upload files**: images (PNG/JPG/GIF/WebP, up to 5 MB), PDFs (up to 32 MB) and text/code files (up to 300 KB). You can also drag files onto the window or paste screenshots.
- **Add folder**: grants the assistant access to that folder (same as approving a folder request) and tells it about the folder in your next message.

## Plugins and MCP tools

A plugin is a folder that bundles skills, agents and MCP tool servers:

```
my-plugin/
  plugin.json          { "name": "my-plugin", "description": "...", "version": "1.0.0",
                         "mcpServers": { "files": { "command": "npx", "args": ["-y", "some-mcp-server", "${PLUGIN_DIR}/data"] } } }
  skills/<name>/SKILL.md
  agents/<name>.md
```

Install one from Settings > Plugins > "Install plugin from folder…" (try `samples/plugins/example-plugin`). Toggle it on or off, or remove it, in the same place. Plugin folders live in `~/.agentdesk/plugins`.

MCP servers can also be listed in `~/.agentdesk/mcp.json`, in the same format as Claude Desktop's config (see `samples/mcp.json.example`). Tools from MCP servers are offered to the model automatically, and every call asks for your permission first.

Notes: `${PLUGIN_DIR}` and `${HOME}` are substituted in commands, args and env values. Programs like `npx` must be installed on your machine; the app adds Homebrew paths to PATH because macOS apps don't inherit your shell's PATH. After editing a plugin or `mcp.json` by hand, press Reload in Settings.

## Safety model

- File tools only work inside folders you have granted. If you say "put it on my Desktop", the assistant calls `request_folder_access` and you get a prompt: allow that folder, pick another, or deny. Grants are remembered and can be revoked in Settings. macOS may show its own one-time permission dialog for Desktop/Documents too.
- `write_file`, `edit_file` and `run_command` always ask first. "Always allow this run" only lasts for the current request.
- MCP servers are programs that run on your computer with your permissions. Only install plugins and servers you trust.
- Note: `run_command` is a real shell. Approving it means trusting the command; it is not sandboxed.
- Symlinks inside the workspace are not resolved, so a symlink pointing outside the folder could be followed.

## Layout

```
main.js          Electron main process, IPC, approval flow
preload.js       Safe bridge exposed to the UI
src/agent.js     Streaming tool-use loop
src/tools.js     list/read/write/edit files, run command, load skill, request folder access
src/skills.js    Skills, agents and plugins loader
src/mcp.js       MCP client manager (local stdio and remote HTTP/SSE servers)
src/connectors.js  Connector config (mcp.json) and templates
src/catalog.js   Anthropic skills catalog installer + "Draft with Claude"
src/attachments.js  Uploaded files -> API content blocks
src/preview.js   Safe file reading for the preview panel
src/store.js     Settings, encrypted key, conversation history
renderer/        Chat UI (plain HTML/CSS/JS, no build step)
test/run.js      `npm test`
```

## Not built yet

Remote (HTTP) MCP servers and OAuth connectors, conversation search, auto-update, and an OS-level sandbox for commands.
