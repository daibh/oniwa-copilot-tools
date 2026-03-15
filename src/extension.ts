import * as vscode from 'vscode';
import { AuthService } from './services/auth';
import { GitLabApiService } from './services/gitlabApi';
import { GitSyncService } from './services/gitSync';
import { LocalSkillsService } from './services/localSkills';
import { GitLabSkillsProvider } from './providers/gitlabSkillsProvider';
import { LocalSkillsProvider } from './providers/localSkillsProvider';
import { registerSyncCommands } from './commands/syncCommands';
import type { ISyncBackend } from './models';
import { l10n } from './utils/l10n';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // --- Services -----------------------------------------------------------
  const authService = new AuthService(context);
  const apiService = new GitLabApiService(authService);
  const gitSyncService = new GitSyncService(authService);
  const localSkillsService = new LocalSkillsService();

  // BackendRouter: delegates every call to the active backend based on auth method
  const backend: ISyncBackend = {
    getAllItems: () =>
      authService.state.method === 'git'
        ? gitSyncService.getAllItems()
        : apiService.getAllItems(),
    getItemsByType: (type) =>
      authService.state.method === 'git'
        ? gitSyncService.getItemsByType(type)
        : apiService.getItemsByType(type),
    getItemFiles: (item) =>
      authService.state.method === 'git'
        ? gitSyncService.getItemFiles(item)
        : apiService.getItemFiles(item),
    getFileContent: (projectId, filePath) =>
      authService.state.method === 'git'
        ? gitSyncService.getFileContent(projectId, filePath)
        : apiService.getFileContent(projectId, filePath),
    pushItemAsMR: (projectId, itemName, files, basePath) =>
      authService.state.method === 'git'
        ? gitSyncService.pushItemAsMR(projectId, itemName, files, basePath)
        : apiService.pushItemAsMR(projectId, itemName, files, basePath),
  };

  context.subscriptions.push(authService);

  // Restore any persisted credentials
  await authService.restore();

  // --- Tree view providers -------------------------------------------------
  const gitlabProvider = new GitLabSkillsProvider(backend, authService);
  const localProvider = new LocalSkillsProvider(localSkillsService);

  const gitlabTree = vscode.window.createTreeView('skillsSync.gitlabSkills', {
    treeDataProvider: gitlabProvider,
    showCollapseAll: true,
  });

  const localTree = vscode.window.createTreeView('skillsSync.localSkills', {
    treeDataProvider: localProvider,
    showCollapseAll: false,
  });

  context.subscriptions.push(gitlabTree, localTree);

  // --- Status bar item -----------------------------------------------------
  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100
  );
  context.subscriptions.push(statusBarItem);

  function updateStatusBar(): void {
    const state = authService.state;
    if (state.authenticated) {
      statusBarItem.command = 'skillsSync.signOut';
      statusBarItem.text = `$(account) ${state.username ?? 'GitLab'}`;
      statusBarItem.tooltip = l10n('status.connected', state.username ?? 'GitLab');
      statusBarItem.backgroundColor = undefined;
    } else {
      statusBarItem.command = 'skillsSync.authenticate';
      statusBarItem.text = `$(plug) Skills Sync`;
      statusBarItem.tooltip = l10n('status.disconnected');
      statusBarItem.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
    }
    statusBarItem.show();
  }

  updateStatusBar();
  authService.onDidChangeAuth(() => {
    updateUiContext();
    updateStatusBar();
  });

  // --- VS Code context keys ------------------------------------------------
  function updateUiContext(): void {
    const cfg = vscode.workspace.getConfiguration('skillsSync');
    const endpoint = cfg.get<string>('gitlab.endpoint', '').trim();
    vscode.commands.executeCommand(
      'setContext',
      'skillsSync.configured',
      endpoint.length > 0
    );
    vscode.commands.executeCommand(
      'setContext',
      'skillsSync.authenticated',
      authService.isAuthenticated
    );
  }

  updateUiContext();

  // Re-evaluate context when settings change
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('skillsSync')) {
        updateUiContext();
        gitlabProvider.refresh();
      }
    })
  );

  // --- Commands ------------------------------------------------------------

  // Open settings
  context.subscriptions.push(
    vscode.commands.registerCommand('skillsSync.configure', () => {
      vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'skillsSync'
      );
    })
  );

  // Sign in
  context.subscriptions.push(
    vscode.commands.registerCommand('skillsSync.authenticate', () =>
      authService.signIn()
    )
  );

  // Sign out
  context.subscriptions.push(
    vscode.commands.registerCommand('skillsSync.signOut', () =>
      authService.signOut()
    )
  );

  // Register sync (fetch / push / delete / preview / refresh) commands
  registerSyncCommands(
    context,
    backend,
    localSkillsService,
    gitlabProvider,
    localProvider
  );

  // Auto-refresh local panel when any watched type directory changes
  const basePath = vscode.workspace
    .getConfiguration('skillsSync')
    .get<string>('local.basePath', '.github');
  const watcher = vscode.workspace.createFileSystemWatcher(
    `**/${basePath}/{skills,hooks,agents,instructions}/**`
  );
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate(() => localProvider.refresh()),
    watcher.onDidDelete(() => localProvider.refresh()),
    watcher.onDidChange(() => localProvider.refresh())
  );
}

export function deactivate(): void {
  // Resources are cleaned up via context.subscriptions
}
