import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { CopilotItemType, LocalSkill, SkillFile } from '../models';

// ── Item-style helpers ────────────────────────────────────────────────────

/** Pluralised directory name for an item type. */
function typeDirName(type: CopilotItemType): string {
  switch (type) {
    case 'skill':       return 'skills';
    case 'hook':        return 'hooks';
    case 'agent':       return 'agents';
    case 'instruction': return 'instructions';
  }
}

/**
 * Whether the type uses a flat file (one file per item) or a directory
 * (one sub-directory per item with a main .md file inside).
 *
 * - DIR  : skill  → <name>/SKILL.md
 * - DIR  : hook   → <name>/README.md
 * - FILE : agent  → <name>.agent.md
 * - FILE : instruction → <name>.instructions.md
 */
function itemStyle(type: CopilotItemType): 'dir' | 'file' {
  return (type === 'agent' || type === 'instruction') ? 'file' : 'dir';
}

/** File extension for flat file items (only call for 'file' style types). */
function flatExtension(type: CopilotItemType): string {
  return type === 'agent' ? '.agent.md' : '.instructions.md';
}

/** Main markdown filename inside a directory item. */
function dirMainFile(type: CopilotItemType): string {
  return type === 'skill' ? 'SKILL.md' : 'README.md';
}

// ─────────────────────────────────────────────────────────────────────────

export class LocalSkillsService {
  /** Base directory that contains the skills / hooks / agents / instructions sub-dirs. */
  private get _basePath(): string {
    return vscode.workspace
      .getConfiguration('copilotVaultSync')
      .get<string>('local.basePath', '').trim() || '.github';
  }

  private get _workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /** Workspace-relative path for a given item type (e.g. '.github/skills'). */
  private _typeDirRel(type: CopilotItemType): string {
    return `${this._basePath}/${typeDirName(type)}`;
  }

  /** Absolute path for an item type directory, or undefined if no workspace is open. */
  typeDirPath(type: CopilotItemType): string | undefined {
    const root = this._workspaceRoot;
    if (!root) { return undefined; }
    return path.join(root, this._typeDirRel(type));
  }

  /** Absolute path of the global base directory (~/.github by default). */
  getGlobalBasePath(): string {
    const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
    const override = cfg.get<string>('global.basePath', '').trim();
    if (override) {
      return path.isAbsolute(override) ? override : path.join(os.homedir(), override);
    }
    return path.join(os.homedir(), '.github');
  }

  /** Absolute path for an item type in the given scope (local workspace or global user profile). */
  typeDirPathForScope(type: CopilotItemType, scope: 'local' | 'global'): string | undefined {
    if (scope === 'global') {
      return path.join(this.getGlobalBasePath(), typeDirName(type));
    }
    return this.typeDirPath(type);
  }

  /**
   * Remote repository base path for a given item type (e.g. 'skills', 'agents').
   * Used as the `basePath` argument when pushing items to GitLab — the remote
   * repo stores items flat at the root, not under .github/.
   */
  getTypeBasePath(type: CopilotItemType): string {
    return typeDirName(type);
  }

  /** Backward-compatible accessor (skills only). */
  get skillsAbsPath(): string | undefined {
    return this.typeDirPath('skill');
  }

  // ── Listing ──────────────────────────────────────────────────────────────

  /** List all items of a specific type present in the local workspace. */
  async listItemsByType(type: CopilotItemType): Promise<LocalSkill[]> {
    const typeDir = this.typeDirPath(type);
    if (!typeDir) { return []; }

    if (itemStyle(type) === 'file') {
      return this._listFlatItems(type, typeDir);
    }
    return this._listDirItems(type, typeDir);
  }

  /** List items for a type in the given scope (local workspace or global profile). */
  async listItemsByTypeForScope(type: CopilotItemType, scope: 'local' | 'global'): Promise<LocalSkill[]> {
    const typeDir = this.typeDirPathForScope(type, scope);
    if (!typeDir) { return []; }
    if (itemStyle(type) === 'file') {
      return this._listFlatItems(type, typeDir);
    }
    return this._listDirItems(type, typeDir);
  }

  /** List flat-file items (agents, instructions). */
  private async _listFlatItems(type: CopilotItemType, typeDir: string): Promise<LocalSkill[]> {
    const ext = flatExtension(type);
    let fileNames: string[];
    try {
      const entries = await fs.readdir(typeDir, { withFileTypes: true });
      fileNames = entries
        .filter((e) => e.isFile() && e.name.endsWith(ext))
        .map((e) => e.name);
    } catch {
      return [];
    }

    const items: LocalSkill[] = [];
    for (const fileName of fileNames) {
      const filePath = path.join(typeDir, fileName);
      const name = fileName.slice(0, -ext.length);
      let description: string | undefined;
      try {
        const content = await fs.readFile(filePath, 'utf-8');
        description = this._extractDescription(content);
      } catch {}
      items.push({
        type,
        name,
        localPath: filePath,
        mainFilePath: filePath,
        description,
        syncStatus: 'unknown',
      });
    }
    return items;
  }

  /** List directory-based items (skills, hooks). */
  private async _listDirItems(type: CopilotItemType, typeDir: string): Promise<LocalSkill[]> {
    let dirNames: string[];
    try {
      const entries = await fs.readdir(typeDir, { withFileTypes: true });
      dirNames = entries.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return [];
    }

    const mainFile = dirMainFile(type);
    const items: LocalSkill[] = [];

    for (const name of dirNames) {
      const itemDir = path.join(typeDir, name);
      const mainFilePath = path.join(itemDir, mainFile);
      let resolvedMainPath = mainFilePath;
      let description: string | undefined;

      try {
        const content = await fs.readFile(mainFilePath, 'utf-8');
        description = this._extractDescription(content);
      } catch {
        // Fall back to the first .md in the directory
        try {
          const all = await fs.readdir(itemDir);
          const md = all.find((f) => f.toLowerCase().endsWith('.md'));
          if (md) {
            resolvedMainPath = path.join(itemDir, md);
            const content = await fs.readFile(resolvedMainPath, 'utf-8');
            description = this._extractDescription(content);
          }
        } catch {
          resolvedMainPath = itemDir;
        }
      }

      items.push({
        type,
        name,
        localPath: itemDir,
        mainFilePath: resolvedMainPath,
        description,
        syncStatus: 'unknown',
      });
    }
    return items;
  }

  /**
   * List all items across all four types (agents / hooks / instructions / skills).
   */
  async listAllItems(): Promise<LocalSkill[]> {
    const types: CopilotItemType[] = ['agent', 'hook', 'instruction', 'skill'];
    const all: LocalSkill[] = [];
    for (const type of types) {
      all.push(...(await this.listItemsByType(type)));
    }
    return all;
  }

  /** @deprecated Use listItemsByType('skill') */
  async listLocalSkills(): Promise<LocalSkill[]> {
    return this.listItemsByType('skill');
  }

  // ── Write ─────────────────────────────────────────────────────────────────

  /**
   * Write all files of a remote item into the local workspace.
   * `overrideDir` — if supplied, the item is written here instead of the
   * configured type directory. For flat items it is the parent directory;
   * for dir items it is the directory that will contain the `<itemName>/` folder.
   */
  async writeItemFiles(
    type: CopilotItemType,
    itemName: string,
    files: SkillFile[],
    overrideDir?: string
  ): Promise<void> {
    const typeDir = overrideDir ?? this.typeDirPath(type);
    if (!typeDir) { throw new Error('No workspace folder open'); }

    if (itemStyle(type) === 'file') {
      // Flat: write directly into the type dir (no sub-directory)
      await fs.mkdir(typeDir, { recursive: true });
      for (const file of files) {
        const fileName = path.basename(file.path);
        const content = file.encoding === 'base64'
          ? Buffer.from(file.content, 'base64')
          : Buffer.from(file.content, 'utf-8');
        await fs.writeFile(path.join(typeDir, fileName), content);
      }
      return;
    }

    // Directory items: write into typeDir/<itemName>/
    const itemDir = path.join(typeDir, itemName);
    await fs.mkdir(itemDir, { recursive: true });

    for (const file of files) {
      // File path format: "<basePath>/<typeDirName>/<itemName>/<sub...>"
      // Keep only the portion after the item name.
      const parts = file.path.split('/');
      const nameIdx = parts.findIndex((p) => p === itemName);
      const relPath = nameIdx >= 0
        ? parts.slice(nameIdx + 1).join('/')
        : path.basename(file.path);

      const targetPath = relPath
        ? path.join(itemDir, relPath)
        : path.join(itemDir, path.basename(file.path));
      await fs.mkdir(path.dirname(targetPath), { recursive: true });

      const content = file.encoding === 'base64'
        ? Buffer.from(file.content, 'base64')
        : Buffer.from(file.content, 'utf-8');
      await fs.writeFile(targetPath, content);
    }
  }

  /** @deprecated Use writeItemFiles('skill', skillName, files) */
  async writeSkillFiles(skillName: string, files: SkillFile[]): Promise<void> {
    return this.writeItemFiles('skill', skillName, files);
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  /**
   * Read all files for an item, returning a Map whose keys are relative to the
   * type directory (not the item directory). This ensures the `pushSkillAsMR`
   * call can construct the correct remote path using `${basePath}/${relPath}`.
   *
   * - Dir  item: Map { 'add-educational-comments/SKILL.md' → content, … }
   * - File item: Map { 'CSharpExpert.agent.md' → content }
   */
  async readItemFiles(type: CopilotItemType, itemName: string): Promise<Map<string, string>> {
    const typeDir = this.typeDirPath(type);
    if (!typeDir) { throw new Error('No workspace folder open'); }

    if (itemStyle(type) === 'file') {
      const ext = flatExtension(type);
      const fileName = `${itemName}${ext}`;
      const content = await fs.readFile(path.join(typeDir, fileName), 'utf-8');
      return new Map([[fileName, content]]);
    }

    // Directory item: read all files, prefix each key with itemName/
    const itemDir = path.join(typeDir, itemName);
    const innerMap = new Map<string, string>();
    await this._readDirRecursive(itemDir, itemDir, innerMap);

    const result = new Map<string, string>();
    for (const [relPath, content] of innerMap) {
      result.set(`${itemName}/${relPath}`, content);
    }
    return result;
  }

  /** @deprecated Use readItemFiles('skill', skillName) */
  async readSkillFiles(skillName: string): Promise<Map<string, string>> {
    return this.readItemFiles('skill', skillName);
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  /** Delete a local item (file or directory depending on type). */
  async deleteItem(type: CopilotItemType, itemName: string): Promise<void> {
    const typeDir = this.typeDirPath(type);
    if (!typeDir) { throw new Error('No workspace folder open'); }

    if (itemStyle(type) === 'file') {
      const ext = flatExtension(type);
      await fs.rm(path.join(typeDir, `${itemName}${ext}`), { force: true });
      return;
    }
    await fs.rm(path.join(typeDir, itemName), { recursive: true, force: true });
  }

  /** @deprecated Use deleteItem('skill', skillName) */
  async deleteSkill(skillName: string): Promise<void> {
    return this.deleteItem('skill', skillName);
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private async _readDirRecursive(
    baseDir: string,
    currentDir: string,
    result: Map<string, string>
  ): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await this._readDirRecursive(baseDir, fullPath, result);
      } else {
        const content = await fs.readFile(fullPath, 'utf-8');
        const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
        result.set(relPath, content);
      }
    }
  }

  private _extractDescription(content: string): string | undefined {
    const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!match) { return undefined; }
    const descMatch = match[1].match(/description:\s*['"]?(.+?)['"]?\s*$/m);
    return descMatch?.[1]?.trim();
  }
}
