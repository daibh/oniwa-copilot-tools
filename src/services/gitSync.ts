/**
 * Git-CLI sync backend.
 * Uses the user's local `git` installation (and associated credential manager,
 * SSH keys, etc.) to clone, read, and push skill files — no API token needed.
 * All authentication is handled transparently by git itself (SSH key, OS
 * credential store, .netrc, etc.).
 */
import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { CopilotItemType, GitLabSkill, ISyncBackend, ItemCommit, SkillFile } from '../models';

/** Spawn a git command in `cwd`. Resolves with trimmed stdout, rejects on non-zero exit. */
function spawnGit(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = cp.spawn('git', args, {
      cwd,
      // GIT_TERMINAL_PROMPT=0 prevents git/GCM from trying to open an
      // interactive credential prompt — there is no TTY in the extension host.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...env },
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(new Error(stderr.trim() || `git exited with code ${code}`));
      }
    });
    proc.on('error', (err) => reject(err));
  });
}

/** Same as spawnGit but resolves with { stdout, stderr } so callers can inspect GitLab's push output. */
function spawnGitWithOutput(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = cp.spawn('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...env },
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        reject(new Error(stderr.trim() || stdout.trim() || `git exited with code ${code}`));
      }
    });
    proc.on('error', (err) => reject(err));
  });
}

export class GitSyncService implements ISyncBackend {
  private get _cfg() {
    return vscode.workspace.getConfiguration('copilotVaultSync');
  }

  private get _repositoryEndpoint(): string {
    return this._cfg.get<string>('gitlab.repositoryEndpoint', '').replace(/\/$/, '').replace(/\.git$/, '');
  }

  private get _cloneUrl(): string {
    return `${this._repositoryEndpoint}.git`;
  }

  private get _mrBaseUrl(): string {
    const repo = this._repositoryEndpoint;
    if (repo.startsWith('git@')) {
      const m = repo.match(/^git@([^:]+):(.+)$/);
      if (m) { return `https://${m[1]}/${m[2]}`; }
    }
    if (repo.startsWith('ssh://')) {
      try {
        const u = new URL(repo);
        return `https://${u.hostname}${u.pathname}`;
      } catch {}
    }
    return repo;
  }

  private get _branch(): string {
    return this._cfg.get<string>('gitlab.skillsBranch', 'main');
  }

  private get _basePath(): string {
    return this._cfg.get<string>('local.basePath', '').trim() || '.github';
  }

  /** Remote repository path for a given item type (e.g. '.github/skills'). */
  private _typeBasePath(type: CopilotItemType): string {
    switch (type) {
      case 'skill':       return `${this._basePath}/skills`;
      case 'hook':        return `${this._basePath}/hooks`;
      case 'agent':       return `${this._basePath}/agents`;
      case 'instruction': return `${this._basePath}/instructions`;
    }
  }

  /** Whether this type stores items as flat files (agents, instructions). */
  private _isFlat(type: CopilotItemType): boolean {
    return type === 'agent' || type === 'instruction';
  }

  /** File extension for flat-file item types. */
  private _flatExtension(type: CopilotItemType): string {
    return type === 'agent' ? '.agent.md' : '.instructions.md';
  }

  /** Main markdown filename inside a directory item. */
  private _mainMdFileName(type: CopilotItemType): string {
    return type === 'skill' ? 'SKILL.md' : 'README.md';
  }

  private get _gitEnv(): NodeJS.ProcessEnv {
    const insecure = this._cfg.get<boolean>('gitlab.allowInsecure', false);
    return {
      // Prevent GCM / git from opening an interactive terminal prompt.
      GIT_TERMINAL_PROMPT: '0',
      // Bypass Git Credential Manager's HTTP-safety check for GitLab.
      GCM_GITLAB_DEVHTTP_CHECK: 'false',
      ...(insecure ? { GIT_SSL_NO_VERIFY: 'true' } : {}),
    };
  }

  /**
   * Extra `-c key=value` args prepended to every git command when allowInsecure
   * is on. These tell Git Credential Manager (GCM) that HTTP connections to
   * GitLab are intentionally permitted on this private server.
   */
  private get _gitConfigArgs(): string[] {
    if (!this._cfg.get<boolean>('gitlab.allowInsecure', false)) {
      return [];
    }
    return [
      '-c', 'credential.gitlabDevHttpCheck=false',
      '-c', 'http.sslVerify=false',
    ];
  }

  /** Spawn git with the standard insecure-override args prepended. */
  private _git(args: string[], cwd: string): Promise<string> {
    return spawnGit([...this._gitConfigArgs, ...args], cwd, this._gitEnv);
  }

  // ─── Verification ────────────────────────────────────────────────────────

  /**
   * Quick check: verifies git is installed locally (no network call).
   * Used on extension startup to restore auth state without blocking.
   */
  async quickCheck(): Promise<{ ok: boolean; username?: string }> {
    try {
      await spawnGit(['--version'], os.tmpdir());
    } catch {
      return { ok: false };
    }
    let username: string | undefined;
    try {
      username = (await spawnGit(['config', 'user.name'], os.tmpdir())) || undefined;
    } catch {}
    return { ok: true, username };
  }

  /**
   * Probe using the system credential store / SSH keys only (no embedded creds).
   * Returns ok=true if the repo is reachable without any explicit credentials.
   */
  async probeSystemCredentials(): Promise<{ ok: boolean; username?: string }> {
    if (!this._repositoryEndpoint) { return { ok: false }; }
    const probeUrl = this._cloneUrl;
    try {
      await this._git(['ls-remote', '--heads', probeUrl, this._branch], os.tmpdir());
    } catch {
      return { ok: false };
    }
    let username: string | undefined;
    try { username = (await spawnGit(['config', 'user.name'], os.tmpdir())) || undefined; } catch {}
    return { ok: true, username };
  }

  /**
   * Full verification using _cloneUrl() (plain URL — git handles auth).
   * Used during sign-in to surface meaningful errors early.
   */
  async verify(): Promise<{ ok: boolean; username?: string; error?: string }> {
    // 1. Git installed?
    try {
      await spawnGit(['--version'], os.tmpdir());
    } catch {
      return { ok: false, error: 'git is not installed or not found in PATH.' };
    }

    // 2. Endpoint + project configured?
    if (!this._repositoryEndpoint) {
      return {
        ok: false,
        error: 'GitLab repository endpoint is not configured.',
      };
    }

    // 3. Repo reachable via git?
    const url = this._cloneUrl;
    try {
      await this._git(
        ['ls-remote', '--heads', url, this._branch],
        os.tmpdir()
      );
    } catch (err) {
      return { ok: false, error: `Cannot reach GitLab via git: ${err}` };
    }

    // 4. Git committer identity
    let username: string | undefined;
    try {
      username =
        (await spawnGit(['config', 'user.name'], os.tmpdir())) || undefined;
    } catch {}

    return { ok: true, username };
  }

  // ─── ISyncBackend ────────────────────────────────────────────────────────

  /** List items of a single type from the configured common project via sparse clone. */
  async getItemsByType(type: CopilotItemType): Promise<GitLabSkill[]> {
    if (!this._repositoryEndpoint) { return []; }
    const url = this._cloneUrl;
    const tmpDir = await this._sparseClone(url, [this._typeBasePath(type)]);
    try {
      return await this._listItemsInClone(tmpDir, type);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** List all items (all 4 types) from the configured common project via a single sparse clone. */
  async getAllItems(): Promise<GitLabSkill[]> {
    if (!this._repositoryEndpoint) { return []; }
    const url = this._cloneUrl;
    const types: CopilotItemType[] = ['skill', 'hook', 'agent', 'instruction'];
    const typePaths = types.map((t) => this._typeBasePath(t));
    const tmpDir = await this._sparseClone(url, typePaths);
    try {
      const all: GitLabSkill[] = [];
      for (const type of types) {
        all.push(...(await this._listItemsInClone(tmpDir, type)));
      }
      return all;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Read items of a single type from an already-cloned directory.
   * Handles both dir-style (skills, hooks) and flat-file-style (agents, instructions).
   */
  private async _listItemsInClone(
    tmpDir: string,
    type: CopilotItemType
  ): Promise<GitLabSkill[]> {
    const typeBase = this._typeBasePath(type);
    const typeDir = path.join(tmpDir, ...typeBase.split('/'));
    const items: GitLabSkill[] = [];

    if (this._isFlat(type)) {
      // Flat file items: each file in the type dir IS one item
      const ext = this._flatExtension(type);
      let fileNames: string[];
      try {
        const entries = await fs.readdir(typeDir, { withFileTypes: true });
        fileNames = entries
          .filter((e) => e.isFile() && e.name.endsWith(ext))
          .map((e) => e.name);
      } catch {
        return [];
      }
      for (const fileName of fileNames) {
        const item: GitLabSkill = {
          type,
          name: fileName.slice(0, -ext.length),
          repoPath: `${typeBase}/${fileName}`,  // repoPath = the file itself
          source: 'common',
          branch: this._branch,
        };
        try {
          const content = await fs.readFile(path.join(typeDir, fileName), 'utf-8');
          item.description = this._extractDescription(content);
        } catch {}
        items.push(item);
      }
      return items;
    }

    // Directory items: each sub-directory is one item
    let entryNames: string[];
    try {
      const entries = await fs.readdir(typeDir, { withFileTypes: true });
      entryNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    for (const name of entryNames) {
      const item: GitLabSkill = {
        type,
        name,
        repoPath: `${typeBase}/${name}`,
        source: 'common',
        branch: this._branch,
      };
      try {
        const md = await fs.readFile(
          path.join(typeDir, name, this._mainMdFileName(type)),
          'utf-8'
        );
        item.description = this._extractDescription(md);
      } catch {}
      items.push(item);
    }
    return items;
  }

  /** Fetch all files for an item (handles both dir and flat-file types).
   * If `ref` is provided (a commit SHA), the files are read at that specific commit.
   */
  async getItemFiles(
    skill: GitLabSkill,
    ref?: string
  ): Promise<{ files: SkillFile[]; failed: string[] }> {
    const url = this._cloneUrl;
    const cloneDepth = ref ? '100' : '1';

    if (this._isFlat(skill.type)) {
      const parentDir = skill.repoPath.split('/').slice(0, -1).join('/');
      const tmpDir = await this._sparseClone(url, [parentDir], cloneDepth);
      try {
        if (ref) { await this._git(['checkout', '--detach', ref], tmpDir); }
        const absPath = path.join(tmpDir, ...skill.repoPath.split('/'));
        const buf = await fs.readFile(absPath);
        return {
          files: [{ path: skill.repoPath, content: buf.toString('base64'), encoding: 'base64' }],
          failed: [],
        };
      } catch {
        return { files: [], failed: [skill.repoPath] };
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const tmpDir = await this._sparseClone(url, [skill.repoPath], cloneDepth);
    try {
      if (ref) { await this._git(['checkout', '--detach', ref], tmpDir); }
      const skillDir = path.join(tmpDir, ...skill.repoPath.split('/'));
      const files: SkillFile[] = [];
      const failed: string[] = [];
      await this._collectFiles(skillDir, skillDir, skill.repoPath, files, failed);
      return { files, failed };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Get a single file's content via sparse clone (used for skill preview / diff). */
  async getFileContent(
    filePath: string,
    ref?: string
  ): Promise<{ content: string; sha: string }> {
    const url = this._cloneUrl;
    const parentDir = filePath.split('/').slice(0, -1).join('/');
    const cloneDepth = ref ? '100' : '1';
    const tmpDir = await this._sparseClone(url, [parentDir], cloneDepth);
    try {
      if (ref) { await this._git(['checkout', '--detach', ref], tmpDir); }
      const absPath = path.join(tmpDir, ...filePath.split('/'));
      const content = await fs.readFile(absPath, 'utf-8');
      return { content, sha: ref ?? '' };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * List recent commits that touched the given item repo path.
   * Uses git log with `--follow` so renames are tracked.
   */
  async getItemCommits(
    repoPath: string,
    maxCount = 20
  ): Promise<ItemCommit[]> {
    const url = this._cloneUrl;
    // For flat-file items (agent/instruction), repoPath IS the file itself
    // (e.g. '.github/agents/foo.agent.md'). sparse-checkout cone mode requires
    // directories — use the parent directory for the initial checkout.
    const lastSegment = repoPath.split('/').pop() ?? '';
    const sparsePath = lastSegment.includes('.')
      ? repoPath.split('/').slice(0, -1).join('/')
      : repoPath;
    const tmpDir = await this._sparseClone(url, [sparsePath], '50');
    try {
      const logOutput = await spawnGit(
        ['log', `--max-count=${maxCount}`, '--format=%H\x1f%s\x1f%ad\x1f%an', '--date=short', '--', repoPath],
        tmpDir
      );
      return logOutput
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [sha, message, date, author] = line.split('\x1f');
          return {
            sha:     sha?.trim()     ?? '',
            message: message?.trim() ?? '',
            date:    date?.trim()    ?? '',
            author:  author?.trim()  ?? '',
          };
        });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Push skill files by cloning the repo, creating a feature branch, copying
   * the local files, committing and pushing via git.
   * Returns a GitLab URL for the user to open a Merge Request manually.
   * No API token is used — the user's local git credentials handle auth.
   */
  async pushItemAsMR(
    itemName: string,
    files: Map<string, string>,
    basePath: string
  ): Promise<{ mrUrl: string }> {
    const url = this._cloneUrl;
    const sourceBranch = `item-sync/${itemName}-${Date.now()}`;
    const tmpDir = await this._makeTempDir();
    try {
      // Shallow clone of the target branch
      await this._git(
        ['clone', '--depth', '1', '--branch', this._branch, url, '.'],
        tmpDir
      );

      // Ensure a committer identity exists (required by `git commit`)
      try { await spawnGit(['config', 'user.email'], tmpDir); }
      catch { await spawnGit(['config', 'user.email', 'skills-sync@vscode'], tmpDir); }
      try { await spawnGit(['config', 'user.name'], tmpDir); }
      catch { await spawnGit(['config', 'user.name', 'Skills Sync'], tmpDir); }

      // Create and switch to the feature branch
      await spawnGit(['checkout', '-b', sourceBranch], tmpDir);

      // Write all item files into the checkout.
      // relPath is relative to basePath:
      //   dir  items: 'add-educational-comments/SKILL.md', …
      //   flat items: 'CSharpExpert.agent.md'
      for (const [relPath, content] of files) {
        const destPath = path.join(
          tmpDir,
          ...basePath.split('/'),
          ...relPath.split('/')
        );
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, content, 'utf-8');
      }

      // Stage, commit, push
      await spawnGit(['add', '.'], tmpDir);
      await spawnGit(
        ['commit', '-m', `chore: sync '${itemName}' via Skills Sync extension`],
        tmpDir
      );
      // Push the branch with GitLab push options so the MR is created automatically.
      // GitLab prints the MR URL to stderr when merge_request.create is set.
      const mrTitle = `chore: sync '${itemName}' via Skills Sync extension`;
      const { stderr: pushOutput } = await spawnGitWithOutput(
        [
          ...this._gitConfigArgs,
          'push', 'origin', sourceBranch,
          '-o', 'merge_request.create',
          '-o', `merge_request.target=${this._branch}`,
          '-o', `merge_request.title=${mrTitle}`,
          '-o', 'merge_request.description=Automatically created by the Skills Sync VS Code extension. Please review the changes and merge when ready.',
          '-o', 'merge_request.remove_source_branch',
        ],
        tmpDir,
        this._gitEnv
      );

      // GitLab prints a line like:  remote: https://gitlab.example.com/group/project/-/merge_requests/42
      const mrUrl = this._parseMrUrlFromOutput(pushOutput)
        ?? `${this._mrBaseUrl}/-/merge_requests`;

      return { mrUrl };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ─── Private helpers ─────────────────────────────────────────────────────

  /**
   * Parse the merge request URL that GitLab prints to stderr during a push
   * when the `-o merge_request.create` push option is used.
   * GitLab output looks like:
   *   remote: 
   *   remote: To create a merge request for ..., visit:
   *   remote:   https://gitlab.example.com/group/project/-/merge_requests/42
   *   remote: 
   */
  private _parseMrUrlFromOutput(output: string): string | undefined {
    // Match any https?:// URL that contains '/-/merge_requests/'
    const match = output.match(/https?:\/\/\S+\/-\/merge_requests\/\d+/);
    return match?.[0];
  }
  private async _makeTempDir(): Promise<string> {
    return fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-'));
  }

  /**
   * Shallow-clone with blob filter, then sparse-checkout the given paths.
   * Uses cone mode: `paths` are directory paths; all contents are included.
   * Caller must delete the returned directory when done.
   */
  private async _sparseClone(url: string, paths: string[], depth = '1'): Promise<string> {
    const tmpDir = await this._makeTempDir();
    try {
      await this._git(
        ['clone', '--depth', depth, '--filter=blob:none', '--sparse', url, '.'],
        tmpDir
      );
      await this._git(
        ['sparse-checkout', 'set', ...paths],
        tmpDir
      );
    } catch (err) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    return tmpDir;
  }

  private async _collectFiles(
    baseDir: string,
    currentDir: string,
    repoBasePath: string,
    files: SkillFile[],
    failed: string[]
  ): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch { return; }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await this._collectFiles(baseDir, fullPath, repoBasePath, files, failed);
      } else {
        const relToBase = path.relative(baseDir, fullPath).replace(/\\/g, '/');
        const repoFilePath = `${repoBasePath}/${relToBase}`;
        try {
          const buf = await fs.readFile(fullPath);
          files.push({
            path: repoFilePath,
            content: buf.toString('base64'),
            encoding: 'base64',
          });
        } catch {
          failed.push(repoFilePath);
        }
      }
    }
  }

  private _extractDescription(content: string): string | undefined {
    const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!match) { return undefined; }
    const m = match[1].match(/description:\s*['"]?(.+?)['"]?\s*$/m);
    return m?.[1]?.trim();
  }
}
