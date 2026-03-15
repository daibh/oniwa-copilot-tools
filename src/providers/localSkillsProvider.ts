import * as vscode from 'vscode';
import { CopilotItemType, LocalSkill, SyncStatus } from '../models';
import type { LocalSkillsService } from '../services/localSkills';

const SYNC_STATUS_COLOR: Record<SyncStatus, string> = {
  upToDate: 'testing.iconPassed',
  modified: 'gitDecoration.modifiedResourceForeground',
  localOnly: 'gitDecoration.addedResourceForeground',
  remoteOnly: 'list.warningForeground',
  unknown: 'list.deemphasizedForeground',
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

/** Root-level group node for a single item type (agents / hooks / …). */
export class LocalTypeGroupItem extends vscode.TreeItem {
  constructor(
    public readonly itemType: CopilotItemType,
    public readonly items: LocalSkill[]
  ) {
    super(TYPE_LABELS[itemType], vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'localTypeGroup';
    this.iconPath = new vscode.ThemeIcon(TYPE_ICONS[itemType]);
    this.description = String(items.length);
  }
}

export class LocalSkillItem extends vscode.TreeItem {
  constructor(public readonly skill: LocalSkill) {
    super(skill.name, vscode.TreeItemCollapsibleState.None);
    this.tooltip = skill.description ?? skill.name;
    this.description = skill.description;
    this.resourceUri = vscode.Uri.file(skill.mainFilePath);
    this.contextValue = `localItem_${skill.type}_${skill.syncStatus}`;
    // Use the same type icon as the GitLab panel; tint it with the sync-status colour
    this.iconPath = new vscode.ThemeIcon(
      TYPE_ICONS[skill.type],
      new vscode.ThemeColor(SYNC_STATUS_COLOR[skill.syncStatus])
    );
    this.command = {
      command: '_skillsSync.openItem#sideBar',
      title: 'Open',
      arguments: [this],
    };
  }
}

type LocalTreeNode = LocalTypeGroupItem | LocalSkillItem;

export class LocalSkillsProvider
  implements vscode.TreeDataProvider<LocalTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    LocalTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly _localSkills: LocalSkillsService) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: LocalTreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: LocalTreeNode): Promise<LocalTreeNode[]> {
    if (element instanceof LocalSkillItem) {
      return [];
    }

    if (element instanceof LocalTypeGroupItem) {
      return element.items.map((s) => new LocalSkillItem(s));
    }

    // Root — show one group per type in alphabetical order (agents/hooks/instructions/skills)
    if (!vscode.workspace.workspaceFolders?.length) {
      return [];
    }

    const types: CopilotItemType[] = ['agent', 'hook', 'instruction', 'skill'];
    const groups: LocalTypeGroupItem[] = [];
    for (const type of types) {
      const items = await this._localSkills.listItemsByType(type);
      groups.push(new LocalTypeGroupItem(type, items));
    }
    return groups;
  }
}
