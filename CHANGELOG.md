# Changelog

All notable changes to **Skills Sync** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [0.3.0] — 2026-03-17

### Added
- Secure credential storage service for PAT and OAuth Client ID.
- Windows DPAPI (CurrentUser scope) encryption for persisted PAT and OAuth Client ID values.

### Changed
- PAT sign-in now reads credentials from protected storage and prompts user input when missing.
- OAuth sign-in now reads OAuth Client ID from protected storage and prompts user input when missing.
- Removed plaintext settings fields for `skillsSync.gitlab.personalAccessToken` and `skillsSync.gitlab.oauthClientId`.

### Security
- PAT and OAuth Client ID are no longer configured through plain-text settings.

## [0.2.5] — 2026-03-16

### Changed
- **GitLab panel: per-type independent loading** — each section (Agents, Hooks, Instructions, Skills) now loads independently and in parallel instead of all at once. One section failing no longer blocks the others.
- Section headers display a live **loading spinner**, **item count**, or **⚠ error** badge while fetching.
- Sections load lazily when first expanded; subsequent refreshes are manual-only via the **Refresh** button.
- Group header icons now use the same type icons as the item rows (`hubot` / `plug` / `book` / `library`).
- Added `getSkillsByType(type)` to the backend interface; both `GitLabApiService` and `GitSyncService` implement it so the provider can fetch one type section at a time.

### Fixed
- Loading state no longer showed infinitely when credentials were restored before the provider was created (missed `onDidChangeAuth` event on activation).

---

## [0.2.0] — 2026-03-15

### Added
- **Four item types** — the extension now manages **Skills**, **Hooks**, **Agents**, and **Instructions** alongside each other.
- **Per-type file conventions:**
  - Skills: `.github/skills/<name>/SKILL.md` (directory-based)
  - Hooks: `.github/hooks/<name>/README.md` (directory-based)
  - Agents: `.github/agents/<name>.agent.md` (flat single file)
  - Instructions: `.github/instructions/<name>.instructions.md` (flat single file)
- Both panels now group items by type: **Agents › Hooks › Instructions › Skills**.
- **Local Git authentication** (`skillsSync.auth.method = git`) — uses the local `git` installation with its credential manager or SSH keys; no API token needed for clone/push operations.
- `skillsSync.gitlab.gitTransport` setting (`http` / `ssh`) and `skillsSync.gitlab.sshPort` for configuring the git transport when using Git auth.
- `skillsSync.local.basePath` setting (default: `.github`) replaces the old `skillsSync.local.skillsPath`; type sub-directories are derived automatically.
- File watcher extended to monitor all four type directories for auto-refresh of the Local panel.
- Local panel item icons use the same type icon as the GitLab panel, tinted by sync status colour.

### Changed
- `pushSkillAsMR` path construction: file map keys are now relative to the *type directory* (e.g. `add-educational-comments/SKILL.md` for dir items, `CSharpExpert.agent.md` for flat items), removing the redundant `skillName` segment.
- Remote item `repoPath` field now stores the directory path for dir-type items and the file path directly for flat-type items.
- Preview command correctly resolves the main file path for both directory and flat-file item types.

### Deprecated
- `skillsSync.local.skillsPath` — replaced by `skillsSync.local.basePath`. The old setting is kept for backward compatibility.

---

## [0.1.0] — 2026-03-10

### Added
- **GitLab Skills panel** — browse skills from the configured common project and group projects.
- **Local Skills panel** — list all skill directories in the workspace `.github/skills/` folder with sync-status icons.
- **Fetch skill** — download a remote skill (all files) into the local workspace.
- **Push skill** — upload a local skill's files to the GitLab common project as a Merge Request.
- **Preview skill** — view the remote `SKILL.md` in a styled WebviewPanel without downloading.
- **Open skill** — open a local skill's `SKILL.md` in a Markdown side-by-side preview.
- **Delete skill** — remove a local skill directory (with confirmation).
- **PAT authentication** — sign in with a GitLab Personal Access Token; stored securely in VS Code Secret Storage.
- **OAuth / SSO authentication** — sign in via GitLab OAuth Authorization Code + PKCE flow; a loopback HTTP server on `127.0.0.1:54321` captures the callback.
- **Status bar item** — shows the connected GitLab username; click to sign in or sign out.
- **Auto-refresh** — Local panel updates automatically when workspace skill files change.
- **Localisation** — all user-visible strings are localisation-ready via `vscode.l10n` and `l10n/bundle.l10n.json`.
