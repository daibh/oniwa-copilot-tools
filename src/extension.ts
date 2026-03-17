import * as vscode from 'vscode';
import { AuthService } from './services/auth';
import { GitSyncService } from './services/gitSync';
import { LocalSkillsService } from './services/localSkills';
import { GitLabSkillsProvider } from './providers/gitlabSkillsProvider';
import { LocalSkillsProvider } from './providers/localSkillsProvider';
import { registerSyncCommands } from './commands/syncCommands';
import { l10n } from './utils/l10n';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // --- Services -----------------------------------------------------------
  const authService = new AuthService(context);
  const gitSyncService = new GitSyncService();
  const localSkillsService = new LocalSkillsService();

  context.subscriptions.push(authService);

  // Restore any persisted credentials
  await authService.restore();

  // --- Tree view providers -------------------------------------------------
  const gitlabProvider = new GitLabSkillsProvider(gitSyncService, authService);
  const localProvider = new LocalSkillsProvider(localSkillsService);

  const gitlabTree = vscode.window.createTreeView('copilotVaultSync.gitlabSkills', {
    treeDataProvider: gitlabProvider,
    showCollapseAll: true,
  });

  const localTree = vscode.window.createTreeView('copilotVaultSync.localSkills', {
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
      statusBarItem.command = 'copilotVaultSync.signOut';
      statusBarItem.text = `$(account) ${state.username ?? 'GitLab'}`;
      statusBarItem.tooltip = l10n('status.connected', state.username ?? 'GitLab');
      statusBarItem.backgroundColor = undefined;
    } else {
      statusBarItem.command = 'copilotVaultSync.authenticate';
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
    const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
    const endpoint = cfg.get<string>('gitlab.repositoryEndpoint', '').trim();
    vscode.commands.executeCommand(
      'setContext',
      'copilotVaultSync.configured',
      endpoint.length > 0
    );
    vscode.commands.executeCommand(
      'setContext',
      'copilotVaultSync.authenticated',
      authService.isAuthenticated
    );
  }

  updateUiContext();

  // Re-evaluate context when settings change
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('copilotVaultSync')) {
        updateUiContext();
        gitlabProvider.refresh();
        localProvider.refresh();
      }
    })
  );

  // --- Commands ------------------------------------------------------------

  // Open settings
  context.subscriptions.push(
    vscode.commands.registerCommand('copilotVaultSync.configure', () => {
      vscode.commands.executeCommand('workbench.action.openSettings', 'copilotVaultSync');
    })
  );

  // Sign in
  context.subscriptions.push(
    vscode.commands.registerCommand('copilotVaultSync.authenticate', () =>
      authService.signIn()
    )
  );

  // Sign out
  context.subscriptions.push(
    vscode.commands.registerCommand('copilotVaultSync.signOut', () =>
      authService.signOut()
    )
  );

  // Register sync commands
  registerSyncCommands(
    context,
    gitSyncService,
    localSkillsService,
    gitlabProvider,
    localProvider
  );

  // Auto-refresh local panel when any watched type directory changes
  const basePath = vscode.workspace
    .getConfiguration('copilotVaultSync')
    .get<string>('local.basePath', '').trim() || '.github';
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
