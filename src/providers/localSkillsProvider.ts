import * as vscode from 'vscode';
import { CopilotItemType, LocalSkill, SyncStatus } from '../models';
import type { LocalSkillsService } from '../services/localSkills';

const SYNC_STATUS_COLOR: Record<SyncStatus, string> = {
  upToDate:  'testing.iconPassed',
  modified:  'gitDecoration.modifiedResourceForeground',
  localOnly: 'gitDecoration.addedResourceForeground',
  remoteOnly:'list.warningForeground',
  unknown:   'list.deemphasizedForeground',
};

const TYPE_LABELS: Record<CopilotItemType, string> = {
  agent:       'Agents',
  hook:        'Hooks',
  instruction: 'Instructions',
  skill:       'Skills',
};

const TYPE_ICONS: Record<CopilotItemType, string> = {
  agent:       'hubot',
  hook:        'plug',
  instruction: 'book',
  skill:       'library',
};

const TYPES: CopilotItemType[] = ['agent', 'hook', 'instruction', 'skill'];

// ─── Tree nodes ───────────────────────────────────────────────────────────────

/** Root-level node representing a scope: Workspace or User Profile. */
export class ScopeGroupItem extends vscode.TreeItem {
  constructor(
    public readonly scope: 'local' | 'global',
    description: string
  ) {
    super(
      scope === 'local' ? 'Current Workspace' : 'User Profile',
      vscode.TreeItemCollapsibleState.Expanded
    );
    this.description = description;
    this.contextValue = `scopeGroup_${scope}`;
    this.iconPath = new vscode.ThemeIcon(scope === 'local' ? 'folder' : 'home');
  }
}

/** Second-level node: item type group within a scope (Agents / Hooks / …). */
export class LocalTypeGroupItem extends vscode.TreeItem {
  constructor(
    public readonly itemType: CopilotItemType,
    public readonly scope: 'local' | 'global',
    public readonly items: LocalSkill[]
  ) {
    super(TYPE_LABELS[itemType], vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'localTypeGroup';
    this.iconPath = new vscode.ThemeIcon(TYPE_ICONS[itemType]);
    this.description = String(items.length);
  }
}

/** Leaf node: a single local item. */
export class LocalSkillItem extends vscode.TreeItem {
  constructor(public readonly skill: LocalSkill) {
    super(skill.name, vscode.TreeItemCollapsibleState.None);
    this.tooltip = skill.description ?? skill.name;
    this.description = skill.description;
    this.resourceUri = vscode.Uri.file(skill.mainFilePath);
    this.contextValue = `localItem_${skill.type}_${skill.syncStatus}`;
    this.iconPath = new vscode.ThemeIcon(
      TYPE_ICONS[skill.type],
      new vscode.ThemeColor(SYNC_STATUS_COLOR[skill.syncStatus])
    );
    this.command = {
      command: '_copilotVaultSync.openItem#sideBar',
      title: 'Open',
      arguments: [this],
    };
  }
}

export type LocalTreeNode = ScopeGroupItem | LocalTypeGroupItem | LocalSkillItem;

export class LocalSkillsProvider
  implements vscode.TreeDataProvider<LocalTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<LocalTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly _localSkills: LocalSkillsService) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: LocalTreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: LocalTreeNode): Promise<LocalTreeNode[]> {
    // ── Leaf: no children
    if (element instanceof LocalSkillItem) {
      return [];
    }

    // ── Type group: return its cached items
    if (element instanceof LocalTypeGroupItem) {
      return element.items.map((s) => new LocalSkillItem(s));
    }

    // ── Scope group: return type sub-groups for that scope
    if (element instanceof ScopeGroupItem) {
      const typeGroups = await Promise.all(
        TYPES.map(async (type) => {
          const items = await this._localSkills.listItemsByTypeForScope(type, element.scope);
          return new LocalTypeGroupItem(type, element.scope, items);
        })
      );
      // Hide type groups that have 0 items (keep the panel tidy)
      return typeGroups.filter((g) => g.items.length > 0);
    }

    // ── Root: one scope group per scope
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
    const localBase = cfg.get<string>('local.basePath', '.github').trim() || '.github';

    const localDesc  = wsRoot ? localBase : '(no workspace open)';
    const globalDesc = this._localSkills.getGlobalBasePath().replace(/\\/g, '/');

    return [
      new ScopeGroupItem('local',  localDesc),
      new ScopeGroupItem('global', globalDesc),
    ];
  }
}
