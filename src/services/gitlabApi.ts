import * as vscode from 'vscode';
import * as https from 'https';
import * as http from 'http';
import { CopilotItemType, GitLabSkill, ISyncBackend, SkillFile } from '../models';
import type { AuthService } from './auth';

interface GitLabUser {
  username: string;
  avatarUrl: string;
}

interface GitLabTreeItem {
  id: string;
  name: string;
  type: 'blob' | 'tree';
  path: string;
  mode: string;
}

interface GitLabFileContent {
  file_name: string;
  file_path: string;
  content: string;
  encoding: 'base64';
  last_commit_id: string;
}

interface GitLabProject {
  id: number;
  name: string;
  path_with_namespace: string;
}

/** Minimal HTTP client that avoids shipping a heavy library into the extension. */
export async function apiRequest<T>(
  endpoint: string,
  authMethod: 'pat' | 'oauth' | 'git',
  token: string,
  path: string,
  method: 'GET' | 'POST' | 'PUT' = 'GET',
  body?: unknown,
  allowInsecure = false
): Promise<T> {
  return new Promise((resolve, reject) => {
    const base = new URL(endpoint.replace(/\/$/, ''));
    const fullPath = `${base.pathname.replace(/\/$/, '')}/api/v4${path}`;
    const authHeader = authMethod === 'oauth'
      ? { 'Authorization': `Bearer ${token}` }
      : { 'PRIVATE-TOKEN': token };
    const options: http.RequestOptions & https.RequestOptions = {
      hostname: base.hostname,
      port: base.port
        ? parseInt(base.port)
        : base.protocol === 'https:'
        ? 443
        : 80,
      path: fullPath,
      method,
      rejectUnauthorized: !allowInsecure,
      headers: {
        ...authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    };

    const proto = base.protocol === 'https:' ? https : http;
    const req = proto.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(data) as T);
          } catch {
            resolve(data as unknown as T);
          }
        } else {
          reject(new Error(`GitLab API error ${res.statusCode}: ${data}`));
        }
      });
    });

    req.on('error', reject);

    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

/** Single page fetch that also returns the next-page number from GitLab headers. */
function apiRequestWithPageInfo<T>(
  endpoint: string,
  authMethod: 'pat' | 'oauth' | 'git',
  token: string,
  path: string,
  allowInsecure = false
): Promise<{ data: T; nextPage: number | null }> {
  return new Promise((resolve, reject) => {
    const base = new URL(endpoint.replace(/\/$/, ''));
    const fullPath = `${base.pathname.replace(/\/$/, '')}/api/v4${path}`;
    const authHeader = authMethod === 'oauth'
      ? { 'Authorization': `Bearer ${token}` }
      : { 'PRIVATE-TOKEN': token };
    const options: http.RequestOptions & https.RequestOptions = {
      hostname: base.hostname,
      port: base.port ? parseInt(base.port) : base.protocol === 'https:' ? 443 : 80,
      path: fullPath,
      method: 'GET',
      rejectUnauthorized: !allowInsecure,
      headers: { ...authHeader, 'Content-Type': 'application/json', Accept: 'application/json' },
    };
    const proto = base.protocol === 'https:' ? https : http;
    const req = proto.request(options, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          const nextHeader = res.headers['x-next-page'];
          const nextPage =
            typeof nextHeader === 'string' && nextHeader !== '' && nextHeader !== '0'
              ? parseInt(nextHeader)
              : null;
          try { resolve({ data: JSON.parse(raw) as T, nextPage }); }
          catch { resolve({ data: raw as unknown as T, nextPage: null }); }
        } else {
          reject(new Error(`GitLab API error ${res.statusCode}: ${raw}`));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Fetch all pages of a GET list endpoint, following GitLab's X-Next-Page header.
 * `basePath` must NOT include `page` or `per_page` query params.
 */
async function apiRequestAllPages<T>(
  endpoint: string,
  authMethod: 'pat' | 'oauth' | 'git',
  token: string,
  basePath: string,
  allowInsecure = false
): Promise<T[]> {
  const results: T[] = [];
  let page = 1;
  const sep = basePath.includes('?') ? '&' : '?';
  while (true) {
    const { data, nextPage } = await apiRequestWithPageInfo<T[]>(
      endpoint, authMethod, token,
      `${basePath}${sep}per_page=100&page=${page}`,
      allowInsecure
    );
    results.push(...data);
    if (!nextPage) { break; }
    page = nextPage;
  }
  return results;
}

export class GitLabApiService implements ISyncBackend {
  private get _endpoint(): string {
    return vscode.workspace
      .getConfiguration('skillsSync')
      .get<string>('gitlab.endpoint', '')
      .replace(/\/$/, '');
  }

  private get _branch(): string {
    return vscode.workspace
      .getConfiguration('skillsSync')
      .get<string>('gitlab.skillsBranch', 'main');
  }

  /** Base directory on both local disk and in the remote repo (.github by default). */
  private get _basePath(): string {
    return vscode.workspace
      .getConfiguration('skillsSync')
      .get<string>('local.basePath', '.github');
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

  private get _allowInsecure(): boolean {
    return vscode.workspace
      .getConfiguration('skillsSync')
      .get<boolean>('gitlab.allowInsecure', false);
  }

  constructor(private readonly _auth: AuthService) {}

  private get _token(): string {
    const t = this._auth.token;
    if (!t) {
      throw new Error('Not authenticated');
    }
    return t;
  }

  private get _authMethod(): 'pat' | 'oauth' | 'git' {
    return this._auth.state.method;
  }

  /**
   * Resolves a project identifier to its full namespace path.
   * If `id` contains no `/` and is not numeric, the configured groupId
   * is prepended (e.g. "skills" + group "common" → "common/skills").
   */
  private _resolveProjectId(id: string): string {
    if (!id) { return id; }
    const isNumeric = /^\d+$/.test(id);
    const hasNamespace = id.includes('/');
    if (!isNumeric && !hasNamespace) {
      const groupId = vscode.workspace
        .getConfiguration('skillsSync')
        .get<string>('gitlab.groupId', '')
        .replace(/\/$/, '');
      if (groupId) {
        return `${groupId}/${id}`;
      }
    }
    return id;
  }

  async getCurrentUser(): Promise<GitLabUser> {
    const data = await apiRequest<{ username: string; avatar_url: string }>(
      this._endpoint,
      this._authMethod,
      this._token,
      '/user',
      'GET',
      undefined,
      this._allowInsecure
    );
    return { username: data.username, avatarUrl: data.avatar_url };
  }

  /** List all projects within the configured group */
  async getGroupProjects(): Promise<GitLabProject[]> {
    const groupId = vscode.workspace
      .getConfiguration('skillsSync')
      .get<string>('gitlab.groupId', '');
    return apiRequestAllPages<GitLabProject>(
      this._endpoint,
      this._authMethod,
      this._token,
      `/groups/${encodeURIComponent(groupId)}/projects?simple=true`,
      this._allowInsecure
    );
  }

  /** The four item types managed by this extension. */
  private static readonly _ITEM_TYPES: CopilotItemType[] = ['skill', 'hook', 'agent', 'instruction'];

  /**
   * Whether this type stores items as flat files (agents, instructions)
   * rather than sub-directories (skills, hooks).
   */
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

  /**
   * List all items of a single type for a project.
   *
   * - Dir types  (skill, hook): list sub-directories inside the type path.
   * - File types (agent, instruction): list blobs matching the type extension.
   */
  async listItemsInProject(
    projectId: string,
    source: 'common' | 'project',
    type: CopilotItemType = 'skill'
  ): Promise<GitLabSkill[]> {
    const encodedProject = encodeURIComponent(this._resolveProjectId(projectId));
    const typePath = this._typeBasePath(type);
    const encodedPath = encodeURIComponent(typePath);

    let treeEntries: GitLabTreeItem[];
    try {
      treeEntries = await apiRequestAllPages<GitLabTreeItem>(
        this._endpoint,
        this._authMethod,
        this._token,
        `/projects/${encodedProject}/repository/tree?path=${encodedPath}&ref=${this._branch}`,
        this._allowInsecure
      );
    } catch {
      return [];
    }

    const items: GitLabSkill[] = [];

    if (this._isFlat(type)) {
      // Flat file items: each blob ending with the type extension is one item
      const ext = this._flatExtension(type);
      const blobs = treeEntries.filter((t) => t.type === 'blob' && t.name.endsWith(ext));

      for (const blob of blobs) {
        const item: GitLabSkill = {
          type,
          name: blob.name.slice(0, -ext.length),
          repoPath: blob.path, // the file IS the item
          source,
          projectId,
          branch: this._branch,
        };
        try {
          const md = await this.getFileContent(projectId, blob.path);
          item.description = this._extractDescription(md.content);
        } catch {}
        items.push(item);
      }
    } else {
      // Directory items: each sub-directory is one item
      const dirs = treeEntries.filter((t) => t.type === 'tree');

      for (const dir of dirs) {
        const item: GitLabSkill = {
          type,
          name: dir.name,
          repoPath: dir.path,
          source,
          projectId,
          branch: this._branch,
        };
        try {
          const md = await this.getFileContent(
            projectId,
            `${dir.path}/${this._mainMdFileName(type)}`
          );
          item.description = this._extractDescription(md.content);
        } catch {}
        items.push(item);
      }
    }

    return items;
  }

  /** Get items of a single type from the common project + all group projects. */
  async getItemsByType(type: CopilotItemType): Promise<GitLabSkill[]> {
    const cfg = vscode.workspace.getConfiguration('skillsSync');
    const commonProjectId = cfg.get<string>('gitlab.commonProjectId', '');
    const groupId = cfg.get<string>('gitlab.groupId', '');
    const allItems: GitLabSkill[] = [];

    if (commonProjectId) {
      const resolved = this._resolveProjectId(commonProjectId);
      allItems.push(...await this.listItemsInProject(resolved, 'common', type));
    }

    if (groupId) {
      const projects = await this.getGroupProjects();
      const resolvedCommon = this._resolveProjectId(commonProjectId);
      const otherProjects = projects.filter(
        (p) => String(p.id) !== commonProjectId && p.path_with_namespace !== resolvedCommon
      );
      for (const proj of otherProjects) {
        allItems.push(...await this.listItemsInProject(String(proj.id), 'project', type));
      }
    }

    return allItems;
  }

  /** Get all items (all 4 types) from the common project + all group projects. */
  async getAllItems(): Promise<GitLabSkill[]> {
    const allItems: GitLabSkill[] = [];
    for (const type of GitLabApiService._ITEM_TYPES) {
      allItems.push(...await this.getItemsByType(type));
    }
    return allItems;
  }

  /** Fetch all files belonging to an item (handles both dir and flat-file types). */
  async getItemFiles(
    skill: GitLabSkill
  ): Promise<{ files: SkillFile[]; failed: string[] }> {
    const encodedProject = encodeURIComponent(this._resolveProjectId(skill.projectId));

    if (this._isFlat(skill.type)) {
      // Flat file: repoPath IS the file — fetch it directly
      try {
        const fc = await apiRequest<GitLabFileContent>(
          this._endpoint,
          this._authMethod,
          this._token,
          `/projects/${encodedProject}/repository/files/${encodeURIComponent(skill.repoPath)}?ref=${skill.branch}`,
          'GET',
          undefined,
          this._allowInsecure
        );
        return { files: [{ path: skill.repoPath, content: fc.content, encoding: 'base64' }], failed: [] };
      } catch {
        return { files: [], failed: [skill.repoPath] };
      }
    }

    // Directory item: enumerate the recursive tree, then fetch each blob
    const encodedPath = encodeURIComponent(skill.repoPath);
    const trees = await apiRequestAllPages<GitLabTreeItem>(
      this._endpoint,
      this._authMethod,
      this._token,
      `/projects/${encodedProject}/repository/tree?path=${encodedPath}&ref=${skill.branch}&recursive=true`,
      this._allowInsecure
    );

    const blobs = trees.filter((t) => t.type === 'blob');
    const files: SkillFile[] = [];
    const failed: string[] = [];

    for (const blob of blobs) {
      try {
        const fc = await apiRequest<GitLabFileContent>(
          this._endpoint,
          this._authMethod,
          this._token,
          `/projects/${encodedProject}/repository/files/${encodeURIComponent(blob.path)}?ref=${skill.branch}`,
          'GET',
          undefined,
          this._allowInsecure
        );
        files.push({ path: blob.path, content: fc.content, encoding: 'base64' });
      } catch {
        failed.push(blob.path);
      }
    }

    return { files, failed };
  }

  /** Get a single file's content (decoded from base64) */
  async getFileContent(
    projectId: string,
    filePath: string
  ): Promise<{ content: string; sha: string }> {
    const encodedProject = encodeURIComponent(this._resolveProjectId(projectId));
    const fc = await apiRequest<GitLabFileContent>(
      this._endpoint,
      this._authMethod,
      this._token,
      `/projects/${encodedProject}/repository/files/${encodeURIComponent(filePath)}?ref=${this._branch}`,
      'GET',
      undefined,
      this._allowInsecure
    );
    const decoded = Buffer.from(fc.content, 'base64').toString('utf-8');
    return { content: decoded, sha: fc.last_commit_id };
  }

  /**
   * Push all files of a skill as a single commit on a new branch, then
   * open a Merge Request targeting the configured branch.
   * The MR is left open for manual review — the extension never merges it.
   */
  async pushItemAsMR(
    projectId: string,
    itemName: string,
    files: Map<string, string>,
    basePath: string
  ): Promise<{ mrUrl: string }> {
    const resolvedId = this._resolveProjectId(projectId);
    const encodedProject = encodeURIComponent(resolvedId);
    const sourceBranch = `item-sync/${itemName}-${Date.now()}`;

    // Determine create vs update for every file against the target branch
    const actions: Array<{
      action: 'create' | 'update';
      file_path: string;
      content: string;
      encoding: 'base64';
    }> = [];
    for (const [relPath, content] of files) {
      // relPath is relative to basePath:
      //   dir  items: '<itemName>/SKILL.md', '<itemName>/other.ts', …
      //   flat items: 'CSharpExpert.agent.md'
      const repoFilePath = `${basePath}/${relPath}`;
      let exists = false;
      try {
        await apiRequest(
          this._endpoint,
          this._authMethod,
          this._token,
          `/projects/${encodedProject}/repository/files/${encodeURIComponent(repoFilePath)}?ref=${this._branch}`,
          'GET',
          undefined,
          this._allowInsecure
        );
        exists = true;
        // eslint-disable-next-line no-empty
      } catch {
        exists = false;
      }
      actions.push({
        action: exists ? 'update' : 'create',
        file_path: repoFilePath,
        content: Buffer.from(content).toString('base64'),
        encoding: 'base64',
      });
    }

    // Create a new branch from the target branch
    await apiRequest(
      this._endpoint,
      this._authMethod,
      this._token,
      `/projects/${encodedProject}/repository/branches`,
      'POST',
      { branch: sourceBranch, ref: this._branch },
      this._allowInsecure
    );

    // One commit with ALL files
    await apiRequest(
      this._endpoint,
      this._authMethod,
      this._token,
      `/projects/${encodedProject}/repository/commits`,
      'POST',
      {
        branch: sourceBranch,
        commit_message: `chore: sync '${itemName}' via Skills Sync extension`,
        actions,
      },
      this._allowInsecure
    );

    // Create Merge Request — left open for manual approval
    const mr = await apiRequest<{ web_url: string }>(
      this._endpoint,
      this._authMethod,
      this._token,
      `/projects/${encodedProject}/merge_requests`,
      'POST',
      {
        source_branch: sourceBranch,
        target_branch: this._branch,
        title: `chore: sync '${itemName}' via Skills Sync extension`,
        description:
          `Automatically created by the Skills Sync VS Code extension.\n\n` +
          `Please review the changes and merge when ready.`,
        remove_source_branch: true,
      },
      this._allowInsecure
    );

    return { mrUrl: mr.web_url };
  }

  /** Extract description field from SKILL.md YAML front-matter */
  private _extractDescription(content: string): string | undefined {
    const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!match) {
      return undefined;
    }
    const descMatch = match[1].match(/description:\s*['"]?(.+?)['"]?\s*$/m);
    return descMatch?.[1]?.trim();
  }
}
