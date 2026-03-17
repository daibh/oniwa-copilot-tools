import * as vscode from 'vscode';
import { AuthState } from '../models';
import { l10n } from '../utils/l10n';

export class AuthService {
  private _state: AuthState = { authenticated: false };
  private _onDidChangeAuth = new vscode.EventEmitter<AuthState>();
  readonly onDidChangeAuth = this._onDidChangeAuth.event;

  constructor(_context: vscode.ExtensionContext) {}

  get state(): AuthState {
    return this._state;
  }

  get isAuthenticated(): boolean {
    return this._state.authenticated;
  }

  /** Restore persisted auth state on activation by probing git credentials. */
  async restore(): Promise<void> {
    const { GitSyncService } = await import('./gitSync');
    const { ok, username } = await new GitSyncService().quickCheck();
    if (ok) {
      this._state = { authenticated: true, username };
      this._onDidChangeAuth.fire(this._state);
    }
  }

  /** Always signs in via local Git credentials. */
  async signIn(): Promise<void> {
    await this._gitSignIn();
  }

  async signOut(): Promise<void> {
    this._state = { authenticated: false };
    this._onDidChangeAuth.fire(this._state);
    vscode.window.showInformationMessage(l10n('auth.signOut.done'));
  }

  private async _gitSignIn(): Promise<void> {
    const { GitSyncService } = await import('./gitSync');

    // Verify git is installed (no network call)
    const installed = await new GitSyncService().quickCheck();
    if (!installed.ok) {
      vscode.window.showErrorMessage(l10n('auth.git.notInstalled'));
      return;
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: l10n('auth.git.verifying') },
      async () => {
        const probe = await new GitSyncService().probeSystemCredentials();
        if (!probe.ok) {
          vscode.window.showErrorMessage(l10n('auth.git.credentialsFailed'));
          return;
        }
        this._state = { authenticated: true, username: probe.username };
        this._onDidChangeAuth.fire(this._state);
        vscode.window.showInformationMessage(
          l10n('auth.signIn.success', this._state.username ?? 'git user')
        );
      }
    );
  }

  dispose(): void {
    this._onDidChangeAuth.dispose();
  }
}
