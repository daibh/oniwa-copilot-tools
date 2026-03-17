import * as vscode from 'vscode';
import { CopilotItemType, GitLabSkill } from '../models';
import type { ISyncBackend } from '../models';
import type { AuthService } from '../services/auth';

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

// ─── Per-type load state ──────────────────────────────────────────────────────
type TypeLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; items: GitLabSkill[] }
  | { status: 'error'; message: string };

// ─── Tree nodes ───────────────────────────────────────────────────────────────

export class GitLabSkillItem extends vscode.TreeItem {
  constructor(public readonly skill: GitLabSkill) {
    super(skill.name, vscode.TreeItemCollapsibleState.None);
    this.tooltip = skill.description ?? skill.name;
    this.description = skill.source === 'common' ? 'common' : 'project';
    this.contextValue = 'remoteItem';
    this.iconPath = new vscode.ThemeIcon(
      skill.source === 'common' ? TYPE_ICONS[skill.type] : 'package',
      new vscode.ThemeColor('copilotVaultSync.remoteSkillIcon')
    );
  }
}

/** Root-level group node; description reflects the current load state. */
export class GitLabTypeGroupItem extends vscode.TreeItem {
  constructor(
    public readonly itemType: CopilotItemType,
    state: TypeLoadState
  ) {
    super(TYPE_LABELS[itemType], vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'remoteTypeGroup';
    this.iconPath = new vscode.ThemeIcon(TYPE_ICONS[itemType]);
    switch (state.status) {
      case 'idle':    this.description = '';          break;
      case 'loading': this.description = 'loading…'; break;
      case 'loaded':  this.description = `${state.items.length}`; break;
      case 'error':   this.description = '⚠ error';  break;
    }
  }
}

class LoadingItem extends vscode.TreeItem {
  constructor() {
    super('Loading…', vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('loading~spin');
  }
}

class ErrorItem extends vscode.TreeItem {
  constructor(message: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('error');
    this.tooltip = message;
  }
}

type GitLabTreeNode = GitLabTypeGroupItem | GitLabSkillItem | LoadingItem | ErrorItem;

// ─── Provider ─────────────────────────────────────────────────────────────────

export class GitLabSkillsProvider
  implements vscode.TreeDataProvider<GitLabTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    GitLabTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  /** Per-type load state — each section is independent. */
  private _state = new Map<CopilotItemType, TypeLoadState>(
    TYPES.map((t) => [t, { status: 'idle' } as TypeLoadState])
  );

  constructor(
    private readonly _api: ISyncBackend,
    private readonly _auth: AuthService
  ) {
    _auth.onDidChangeAuth(() => {
      if (_auth.isAuthenticated) {
        this.loadAll();
      } else {
        // Wipe data when signed out
        for (const t of TYPES) {
          this._state.set(t, { status: 'idle' });
        }
        this._onDidChangeTreeData.fire();
      }
    });

    // If credentials were already restored before this provider was created,
    // onDidChangeAuth has already fired and we missed it — start loading now.
    if (_auth.isAuthenticated) {
      this.loadAll();
    }
  }

  /**
   * Start loading all four type sections in parallel.
   * Called automatically on activation (via auth restore) and on Refresh.
   */
  loadAll(): void {
    for (const type of TYPES) {
      this._loadType(type);
    }
  }

  /**
   * Reset all sections and reload from scratch.
   * Triggered by the Refresh button in the view title bar.
   */
  refresh(): void {
    for (const type of TYPES) {
      this._state.set(type, { status: 'idle' });
    }
    this._onDidChangeTreeData.fire();
    this.loadAll();
  }

  getTreeItem(element: GitLabTreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: GitLabTreeNode): vscode.ProviderResult<GitLabTreeNode[]> {
    if (!this._auth.isAuthenticated) {
      return [];
    }

    // Child nodes of a type group
    if (element instanceof GitLabTypeGroupItem) {
      const state = this._state.get(element.itemType) ?? { status: 'idle' };
      switch (state.status) {
        case 'idle':
          // Lazily trigger a load the first time this group is expanded
          this._loadType(element.itemType);
          return [new LoadingItem()];
        case 'loading':
          return [new LoadingItem()];
        case 'loaded':
          return state.items.map((s) => new GitLabSkillItem(s));
        case 'error':
          return [new ErrorItem(`Failed to load: ${state.message}`)];
      }
    }

    // Root — always return the 4 group nodes immediately (no API call here)
    if (element === undefined) {
      return TYPES.map(
        (t) => new GitLabTypeGroupItem(t, this._state.get(t) ?? { status: 'idle' })
      );
    }

    return [];
  }

  /** Load a single type section. Ignores the call if already in-flight. */
  private _loadType(type: CopilotItemType): void {
    if (this._state.get(type)?.status === 'loading') {
      return;
    }
    this._state.set(type, { status: 'loading' });
    this._onDidChangeTreeData.fire();

    this._api.getItemsByType(type).then((items) => {
      this._state.set(type, { status: 'loaded', items });
      this._onDidChangeTreeData.fire();
    }).catch((err: unknown) => {
      this._state.set(type, { status: 'error', message: String(err) });
      this._onDidChangeTreeData.fire();
    });
  }
}
