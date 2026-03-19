# Changelog

All notable changes to **Skills Sync** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [1.0.0] — 2026-03-19

### Added
- **Version picker in fetch flow** — when fetching a remote item, users are now shown a list of up to 30 recent commits and can choose a specific version (or Latest/HEAD). Version selection is integrated into the single fetch action; there is no separate button.
- **Local panel scope** — the Local panel now shows two root nodes: **Current Workspace** (`.github/` relative to the workspace) and **User Profile** (`~/.github` by default, configurable via `copilotVaultSync.global.basePath`). Fetch asks which scope to write into.
- `copilotVaultSync.global.basePath` setting for the User Profile scope base directory.

### Changed
- **Extension prefix renamed** from `skillsSync` to `copilotVaultSync` — all setting keys, command IDs, and view IDs now use the `copilotVaultSync.*` prefix.
- **Single `repositoryEndpoint` setting** replaces the three previous GitLab settings (`gitlab.endpoint`, `gitlab.groupId`, `gitlab.commonProjectId`). Set to the full repository URL, e.g. `https://gitlab.example.com/group/project` or `git@gitlab.example.com:group/project`.
- **Git transport auto-detected** from `repositoryEndpoint` URL format (SSH if it starts with `git@` or `ssh://`, HTTPS otherwise). `gitlab.gitTransport` and `gitlab.sshPort` settings removed.
- **Remote items stored flat at repo root** — skills, hooks, agents, and instructions live at `skills/`, `hooks/`, `agents/`, `instructions/` in the GitLab repo, not under `.github/`. Local workspace items remain under `.github/` (or the configured `local.basePath`).
- `copilotVaultSync.auth.method` setting removed — the extension is now **git-only**. All auth is handled transparently by the local `git` credential manager or SSH keys.
- `GitSyncService` constructor takes no arguments; `GitLabApiService` and `SecureCredentialsService` files removed entirely.
- `GitLabSkill.projectId` field removed — no longer needed with a single configured repository.
- `ISyncBackend.getFileContent`, `pushItemAsMR`, and `getItemCommits` signatures simplified (no `projectId` argument).
- Local panel toolbar restricted to **Refresh** only; Sign In / Sign Out / Open Settings buttons are shown on the Remote panel only.
- Local panel tree is three levels deep: Scope root → Type group → Item.

### Removed
- `skillsSync.gitlab.endpoint`, `skillsSync.gitlab.groupId`, `skillsSync.gitlab.commonProjectId` settings.
- `skillsSync.gitlab.gitTransport`, `skillsSync.gitlab.sshPort` settings.
- `skillsSync.auth.method` setting (always git).
- `SECRET_KEY` / `skillsSync.gitlab.token` VS Code secret storage — auth state re-probed on every activation; no secrets written to VS Code's secret store.
- `src/services/gitlabApi.ts`, `src/services/secureCredentials.ts`, `src/providers/syncLocationsProvider.ts` — unused files deleted.
- Separate "Sync Locations" panel in the activity bar.

### Fixed
- `getItemCommits` crash when loading version history for flat-file items (agents, instructions).
- **Current Workspace panel showing no items** — `typeDirPathForScope` for the `local` scope was returning a bare directory name instead of the full absolute path.
- **Empty `copilotVaultSync.local.basePath` causing git errors** — blank value now falls back to `.github` in all code paths without auto-filling the user's settings file.

### Added
- **Version picker in fetch flow** — when fetching a remote item, users are now shown a list of up to 30 recent commits and can choose a specific version (or Latest/HEAD). Version selection is integrated into the single fetch action; there is no separate button.
- **Local panel scope** — the Local panel now shows two root nodes: **Current Workspace** (`.github/` relative to the workspace) and **User Profile** (`~/.github` by default, configurable via `copilotVaultSync.global.basePath`). Fetch asks which scope to write into.
- `copilotVaultSync.global.basePath` setting for the User Profile scope base directory.

### Changed
- **Extension prefix renamed** from `skillsSync` to `copilotVaultSync` — all setting keys, command IDs, and view IDs now use the `copilotVaultSync.*` prefix.
- **Single `repositoryEndpoint` setting** replaces the three previous GitLab settings (`gitlab.endpoint`, `gitlab.groupId`, `gitlab.commonProjectId`). Set to the full repository URL, e.g. `https://gitlab.example.com/group/project` or `git@gitlab.example.com:group/project`.
- **Git transport auto-detected** from `repositoryEndpoint` URL format (SSH if it starts with `git@` or `ssh://`, HTTPS otherwise). `gitlab.gitTransport` and `gitlab.sshPort` settings removed.
- `copilotVaultSync.auth.method` setting removed — the extension is now **git-only**. All auth is handled transparently by the local `git` credential manager or SSH keys.
- `GitSyncService` constructor takes no arguments; `GitLabApiService` and `SecureCredentialsService` files removed entirely.
- `GitLabSkill.projectId` field removed — no longer needed with a single configured repository.
- `ISyncBackend.getFileContent`, `pushItemAsMR`, and `getItemCommits` signatures simplified (no `projectId` argument).
- Local panel toolbar restricted to **Refresh** only; Sign In / Sign Out / Open Settings buttons are shown on the Remote panel only.
- Local panel tree is three levels deep: Scope root → Type group → Item.

### Removed
- `skillsSync.gitlab.endpoint`, `skillsSync.gitlab.groupId`, `skillsSync.gitlab.commonProjectId` settings.
- `skillsSync.gitlab.gitTransport`, `skillsSync.gitlab.sshPort` settings.
- `skillsSync.auth.method` setting (always git).
- `SECRET_KEY` / `skillsSync.gitlab.token` VS Code secret storage — auth state is no longer persisted between sessions; the extension re-probes `git` on each activation. No secrets are written to VS Code's secret store.
- `src/services/gitlabApi.ts` — REST API backend (no longer used).
- `src/services/secureCredentials.ts` — DPAPI credential storage (no longer used).
- `src/providers/syncLocationsProvider.ts` — removed alongside the Sync Locations panel.
- Separate "Sync Locations" panel in the activity bar.

### Fixed
- `getItemCommits` crash when loading version history for flat-file items (agents, instructions). The sparse-checkout cone mode now uses the parent directory; `git log -- <file>` still filters to the exact file.
- **Current Workspace panel showing no items** — `typeDirPathForScope` for the `local` scope was returning a bare directory name (e.g. `"agents"`) instead of the full absolute path. Now delegates to `typeDirPath()` which correctly joins workspace root + base path + type dir.
- **Empty `copilotVaultSync.local.basePath` causing git errors** — when the setting is left blank, all code paths now fall back to `.github`. The `package.json` default remains `""` so the setting is not auto-written into user settings on install.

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
