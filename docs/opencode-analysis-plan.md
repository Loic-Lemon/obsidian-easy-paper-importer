# OpenCode paper analysis — plan

## Goal

Turn paper PDFs in the vault into readable markdown notes with [MarkItDown](https://github.com/microsoft/markitdown), and give the user a native OpenCode chat pane docked next to the PDF so they can ask questions about the paper. The plugin talks to OpenCode's shared background service through `@opencode/client`, runs sessions against a user-configured knowledgebase folder (seeded with an `AGENTS.md`), and shows its own approve/deny buttons for tool permissions.

## Locked decisions

These were settled during planning and should not be revisited without discussion:

1. **Integration = `@opencode/client` + shared background service.** A native Obsidian chat pane, not an embedded terminal. The embedded-terminal (tmux + xterm.js + node-pty) and `@opencode/sdk` (in-process host) approaches were considered and dropped: the terminal needs tmux and native-module packing, and the SDK bundles a server the user already has installed via the `opencode` CLI.
2. **The shared service is the single source of truth.** The plugin connects with `Service.ensure()` from `@opencode/client/service` and the `Service.headers(endpoint)` auth headers. Sessions created in the pane are the same sessions the user sees when opening `opencode` from a terminal.
3. **Conversion is manual.** A command palette command and a ribbon button act on the currently open PDF. No file-browser context menu, and no automatic conversion on import.
4. **Existing note always wins.** If the converted note already exists, the plugin skips work and shows a notice. To re-convert, the user deletes the note first.
5. **Any PDF in the vault can be converted.** The command works on whatever PDF is active; output still goes under the configured PDF folder.
6. **Fixed subfolder name.** Converted notes live at `<resolved PDF folder>/converted/<same basename>.md`.
7. **One chat session per paper.** Opening the chat pane for a converted note attaches to (or creates) the session for that paper. This replaces the earlier single-shared-tmux-session decision, which existed only to serve the terminal design.
8. **The user stays in control of what is sent.** The starter prompt is prefilled into the pane's input box; nothing is submitted until the user presses send. No automated prompting.
9. **External tools are assumed, never installed.** `markitdown` and the `opencode` CLI must already exist on PATH. When missing, the plugin shows notices with setup instructions. No auto-install, no hard blocking.
10. **Permissions = plugin buttons.** The pane subscribes to permission events and renders approve/deny buttons; the plugin answers through the API. Auto-approve is not offered.
11. **Plain visible markdown output.** Converted notes are ordinary notes the user can read. Chat history lives in OpenCode's own storage; the plugin persists nothing about conversations.
12. **Desktop only.** Service discovery and process management require the desktop app.

## Knowledgebase (shared memory)

OpenCode needs somewhere durable to write what it learns, shared between sessions and papers.

- New setting `knowledgebaseFolder` (default: blank = disabled). The user creates or chooses a vault folder, e.g. `Research Knowledgebase`.
- A **Prepare knowledgebase** command (and a settings-tab button) ensures the folder exists and seeds an `AGENTS.md` inside it **only if one does not already exist**. It never overwrites user edits.
- The seeded `AGENTS.md` is a short template, written for OpenCode to read, roughly:
  - Explain the folder is a long-term research knowledgebase shared across papers and sessions.
  - Instruct OpenCode to keep one topic per markdown file, create an index file linking topics, and update existing topic files instead of creating duplicates.
  - Instruct OpenCode to cite the source paper note path under `converted/` for every claim it records.
- Sessions are created with `session.create({ location: { directory: <knowledgebase folder> } })`, so OpenCode treats the knowledgebase as the project root and picks up its `AGENTS.md` automatically.
- If `knowledgebaseFolder` is blank, sessions fall back to the converted-notes folder and the starter prompt omits the knowledgebase line; the plugin nudges the user to configure the folder.

## User flow

1. User opens (or imports) a paper PDF; Obsidian's built-in PDF viewer shows it.
2. User runs **Convert active PDF to markdown** (command or ribbon). The plugin runs `markitdown <pdf>` and writes `<resolved PDF folder>/converted/<basename>.md`. Skips with a notice if the note exists; shows an error notice with the tail of stderr on failure; refuses to write an empty note (scanned PDFs have no text layer — warn instead).
3. User runs **Ask OpenCode about this paper** (command, ribbon button, or a button on the converted note). The chat pane docks as a split next to the PDF. The plugin ensures the background service is running, creates or attaches the session for this paper, and shows the chat.
4. The input box is prefilled with the starter prompt, e.g.:
   `Read <vaultPath>/Papers/converted/smith2024.md and answer questions about that paper.` plus `Work from the knowledgebase; follow AGENTS.md there and save reusable findings as notes.`
   The user edits or presses send.
5. Messages stream into the pane; tool activity shows as compact status lines; permission requests render approve/deny buttons. Subsequent questions are typed normally.
6. The user can open the session list in the pane to revisit earlier papers' chats; those sessions also appear in `opencode` from any terminal.

## Architecture

Follows the repo's module conventions; `main.ts` stays lifecycle-only.

```
src/main.ts                       onload/onunload, registerView, addCommand calls
src/settings.ts                   existing tab + knowledgebaseFolder setting and section
src/analysis/convert.ts           locate active PDF, resolve output path, existence check,
                                  spawn markitdown via child_process, write note, notices
src/analysis/service.ts           Service.ensure()/headers wiring, client singleton,
                                  connection notices (opencode CLI missing, service unhealthy)
src/analysis/chat-view.ts         new ItemView: message list, markdown renderer, input box,
                                  streaming via event subscription, session list
src/analysis/permissions.ts       permission event handling + approve/deny buttons
src/analysis/knowledgebase.ts     folder ensure, AGENTS.md seeding (no-overwrite), starter
                                  prompt text builder
styles.css                        chat pane styling
```

- Commands keep stable IDs, consistent with the existing prefix in `main.ts`: `convert-active-pdf-to-markdown`, `ask-opencode-about-paper`, `prepare-knowledgebase`.
- `@opencode/client` is pinned in `package.json`; types come from the package (same contract as the API reference). The pane renders assistant markdown with the repo's existing markdown approach where possible.
- Everything is local between plugin and service (localhost HTTP). The only external network traffic is OpenCode's own provider calls, governed by the user's OpenCode configuration.

## Build order

1. **Settings + knowledgebase module.** New setting, folder picker following the existing `FolderSuggestModal` pattern, `AGENTS.md` seeding, and the prepare command. Small and testable on its own.
2. **Convert command.** Path resolution (including the "blank `pdfFolder` means attachments inside `paperFolder`" rule already used by imports), existence check, markitdown spawn, notice handling. Pure logic (path building, skip decisions) gets unit tests; the spawn itself is thin.
3. **Chat pane core.** Service connection, session create/attach per paper, prompt send, streaming render of assistant messages into the pane. This is the risky step; keep it a vertical slice (one paper, one message) before polishing.
4. **Permission buttons, session list, starter prompt prefill, README.** Disclosure section for markitdown + OpenCode, what OpenCode is, and that paper content is sent to whatever model the user has configured OpenCode with.

## Risks and notes

- **Service lifecycle inside Obsidian's renderer.** `@opencode/client/service` is the Node entrypoint; Obsidian's Electron renderer has Node access, but this must be proven early in step 3. Fallback: spawn `opencode serve --service` directly and connect by URL.
- **Young API.** The V2 client is new; pin the package version and treat generated types as the contract. Expect minor version bumps to need attention.
- **Event stream buffering.** Subscriptions are live-only with no replay; if the pane is closed mid-response, that turn's output is missed. Keep the pane simple: closing it detaches the view, not the session; missed output can be read from the session in the TUI. Slow work after receiving events should buffer first.
- **Permission UX correctness.** A pending permission blocks the turn. The pane must render the prompt even when the user is scrolled away (surface a badge or auto-scroll to the request).
- **MarkItDown output quality** degrades on equations and two-column layouts; accepted, since notes are for agent reading and rough human reference.
- **Scanned PDFs** produce empty text; detect and warn rather than writing a blank note.
- **Privacy:** paper content leaves the machine only via the user's own OpenCode model configuration. The README and settings copy must say this plainly.
- **TUI-side approval (unverified bonus):** sessions are shared, so a user with `opencode` open in a terminal may be able to approve pending permission prompts from the TUI. Do not design around this; test it after the pane works.

## Out of scope

- Embedded terminal pane (tmux/xterm/node-pty) — dropped in favor of the native pane; may return later as a power-user option.
- Automatic conversion on import; auto-approving tool permissions; installing any external tool; a separate popout window; mobile support.
