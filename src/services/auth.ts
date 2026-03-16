import * as vscode from 'vscode';
import * as http from 'http';
import * as https from 'https';
import * as url from 'url';
import * as crypto from 'crypto';
import { AuthState } from '../models';
import { l10n } from '../utils/l10n';
import { SecureCredentialsService } from './secureCredentials';

// ── PKCE helpers ─────────────────────────────────────────────────────────────
function generateCodeVerifier(): string {
  // 32 random bytes → 43-char base64url string (within the 43-128 char spec)
  return crypto.randomBytes(32).toString('base64url');
}

function generateCodeChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/** Callback page HTML shown in the browser after sign-in completes */
function oauthHtmlPage(success: boolean, message?: string): string {
  const icon  = success ? '&#10003;' : '&#10007;';
  const color = success ? '#2da44e' : '#c0392b';
  const title = success ? 'Signed in successfully!' : 'Sign-in failed';
  const body  = success
    ? 'You can close this tab and return to VS Code.'
    : (message ?? 'An unknown error occurred. Please try again.');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>Skills Sync \u2014 GitLab OAuth</title>
  <style>
    body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;
      min-height:100vh;margin:0;background:#f5f5f5}
    .card{background:#fff;border-radius:12px;padding:2.5rem 3rem;text-align:center;
      box-shadow:0 4px 24px rgba(0,0,0,.12);max-width:360px}
    .icon{font-size:3rem;margin-bottom:1rem;color:${color}}
    h2{margin:0 0 .75rem;color:${color};font-size:1.4rem}
    p{color:#555;margin:0;line-height:1.5}
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <h2>${title}</h2>
    <p>${body}</p>
  </div>
</body>
</html>`;
}

const SECRET_KEY = 'skillsSync.gitlab.token';
const OAUTH_CALLBACK_PORT = 54321;

export class AuthService {
  private _state: AuthState = { method: 'pat', authenticated: false };
  private _onDidChangeAuth = new vscode.EventEmitter<AuthState>();
  readonly onDidChangeAuth = this._onDidChangeAuth.event;
  private readonly _secure = new SecureCredentialsService();

  constructor(private readonly _context: vscode.ExtensionContext) {}

  get state(): AuthState {
    return this._state;
  }

  get isAuthenticated(): boolean {
    return this._state.authenticated;
  }

  get token(): string | undefined {
    return this._state.token;
  }

  /** Restore persisted token on activation */
  async restore(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('skillsSync');
    const method = cfg.get<'pat' | 'oauth' | 'git'>('auth.method', 'pat');
    const stored = await this._context.secrets.get(SECRET_KEY);

    if (method === 'git') {
      if (stored) {
        const { GitSyncService } = await import('./gitSync');
        // Re-probe with current git credentials (works for both SSH and HTTP)
        const { ok, username } = await new GitSyncService(this).probeSystemCredentials();
        if (ok) {
          this._state = { method: 'git', authenticated: true, username };
          this._onDidChangeAuth.fire(this._state);
        } else {
          await this._clearToken();
        }
      }
      return;
    }

    if (!stored) { return; }
    this._state = { method, authenticated: true, token: stored };
    // Attempt to hydrate username without throwing on error
    try {
      await this._hydrateUser();
    } catch {
      // Token may have been revoked; clear it silently
      await this._clearToken();
    }
  }

  async signIn(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('skillsSync');
    const method = cfg.get<'pat' | 'oauth' | 'git'>('auth.method', 'pat');

    if (method === 'oauth') {
      await this._oauthSignIn();
    } else if (method === 'git') {
      await this._gitSignIn();
    } else {
      await this._patSignIn();
    }
  }

  async signOut(): Promise<void> {
    await this._clearToken();
    vscode.window.showInformationMessage(l10n('auth.signOut.done'));
  }

  private async _gitSignIn(): Promise<void> {
    const { GitSyncService } = await import('./gitSync');

    // Verify git is installed (no network call)
    const installed = await new GitSyncService().quickCheck();
    if (!installed.ok) {
      vscode.window.showErrorMessage('git is not installed or not found in PATH.');
      return;
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: l10n('auth.git.verifying') },
      async () => {
        // Probe connectivity using the local git credentials (SSH key / OS credential store)
        // No credentials are prompted — git handles auth entirely.
        const probe = await new GitSyncService(this).probeSystemCredentials();
        if (!probe.ok) {
          vscode.window.showErrorMessage(
            'Cannot reach the GitLab repository with the current git credentials. ' +
            'Ensure your git credentials (SSH key, credential manager, or .netrc) are configured, ' +
            'then try signing in again.'
          );
          return;
        }
        await this._context.secrets.store(SECRET_KEY, 'system');
        this._state = { method: 'git', authenticated: true, username: probe.username };
        this._onDidChangeAuth.fire(this._state);
        vscode.window.showInformationMessage(
          l10n('auth.signIn.success', this._state.username ?? 'git user')
        );
      }
    );
  }

  private async _patSignIn(): Promise<void> {
    let pat = await this._secure.readPat();

    if (!pat) {
      const input = await vscode.window.showInputBox({
        title: l10n('command.authenticate.title'),
        prompt: 'Enter your GitLab Personal Access Token',
        password: true,
        placeHolder: 'glpat-xxxxxxxxxxxxxxxxxxxx',
        ignoreFocusOut: true,
      });
      if (!input) {
        return;
      }
      pat = input.trim();

      await this._secure.storePat(pat);
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: l10n('auth.pat.validating') },
      async () => {
        try {
          await this._context.secrets.store(SECRET_KEY, pat);
          this._state = { method: 'pat', authenticated: true, token: pat };
          await this._hydrateUser();
          this._onDidChangeAuth.fire(this._state);
          vscode.window.showInformationMessage(
            l10n('auth.signIn.success', this._state.username ?? 'unknown')
          );
        } catch (err) {
          await this._clearToken();
          vscode.window.showErrorMessage(l10n('auth.signIn.failed', String(err)));
        }
      }
    );
  }

  private async _oauthSignIn(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('skillsSync');
    const endpoint = cfg.get<string>('gitlab.endpoint', '').replace(/\/$/, '');

    if (!endpoint) {
      vscode.window.showErrorMessage(l10n('config.endpointMissing'));
      vscode.commands.executeCommand('skillsSync.configure');
      return;
    }

    const clientId = await this._secure.readOauthClientId();
    if (!clientId) {
      const input = await vscode.window.showInputBox({
        title: l10n('command.authenticate.title'),
        prompt: 'Enter your GitLab OAuth Client ID (Application ID).',
        placeHolder: 'OAuth Client ID',
        ignoreFocusOut: true,
      });
      if (!input?.trim()) {
        return;
      }
      await this._secure.storeOauthClientId(input.trim());
      return this._oauthSignIn();
    }

    const normalizedClientId = clientId.trim();
    if (!normalizedClientId) {
      return;
    }

    // ── PKCE: Authorization Code flow (replaces deprecated implicit flow) ──
    const codeVerifier  = generateCodeVerifier();
    const codeChallenge = generateCodeChallenge(codeVerifier);
    // `state` prevents CSRF
    const state = crypto.randomBytes(16).toString('hex');

    const redirectUri = `http://127.0.0.1:${OAUTH_CALLBACK_PORT}/callback`;

    const authorizeUrl =
      `${endpoint}/oauth/authorize` +
      `?client_id=${encodeURIComponent(normalizedClientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=code` +
      `&scope=api+read_api+read_repository+write_repository` +
      `&code_challenge=${encodeURIComponent(codeChallenge)}` +
      `&code_challenge_method=S256` +
      `&state=${state}`;

    vscode.window.showInformationMessage(l10n('auth.oauth.opening'));
    await vscode.env.openExternal(vscode.Uri.parse(authorizeUrl));
    vscode.window.showInformationMessage(l10n('auth.oauth.waitingCallback'));

    const result = await this._listenForAuthCode(state);
    if (!result) {
      vscode.window.showErrorMessage('OAuth sign-in was cancelled or timed out.');
      return;
    }

    // Exchange the authorization code for an access token
    let accessToken: string;
    try {
      accessToken = await this._exchangeCodeForToken(
        endpoint, normalizedClientId, result.code, redirectUri, codeVerifier
      );
    } catch (err) {
      vscode.window.showErrorMessage(l10n('auth.signIn.failed', String(err)));
      return;
    }

    try {
      await this._context.secrets.store(SECRET_KEY, accessToken);
      this._state = { method: 'oauth', authenticated: true, token: accessToken };
      await this._hydrateUser();
      this._onDidChangeAuth.fire(this._state);
      vscode.window.showInformationMessage(
        l10n('auth.signIn.success', this._state.username ?? 'unknown')
      );
    } catch (err) {
      await this._clearToken();
      vscode.window.showErrorMessage(l10n('auth.signIn.failed', String(err)));
    }
  }

  /**
   * Listens on the loopback callback server for the `?code=` parameter.
   * Returns the auth code + verified state, or undefined on timeout/error.
   */
  private _listenForAuthCode(
    expectedState: string
  ): Promise<{ code: string } | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val: { code: string } | undefined): void => {
        if (settled) { return; }
        settled = true;
        server.close();
        resolve(val);
      };

      const server = http.createServer((req, res) => {
        const parsed = url.parse(req.url ?? '', true);
        if (parsed.pathname !== '/callback') {
          res.writeHead(404); res.end(); return;
        }

        const code  = parsed.query['code'];
        const state = parsed.query['state'];
        const error = parsed.query['error'];

        if (error) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(oauthHtmlPage(
            false,
            `GitLab returned an error: ${error} — ${parsed.query['error_description'] ?? ''}`
          ));
          done(undefined);
          return;
        }

        if (typeof code !== 'string' || !code) {
          res.writeHead(400); res.end('Missing code'); done(undefined); return;
        }

        // CSRF check
        if (state !== expectedState) {
          res.writeHead(400); res.end('State mismatch'); done(undefined); return;
        }

        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(oauthHtmlPage(true));
        done({ code });
      });

      server.on('error', (err) => {
        vscode.window.showErrorMessage(`OAuth listener failed to start: ${err.message}`);
        done(undefined);
      });
      server.listen(OAUTH_CALLBACK_PORT, '127.0.0.1');

      // Timeout after 5 minutes
      setTimeout(() => done(undefined), 5 * 60 * 1000);
    });
  }

  /** Exchange an authorization code for an access token using PKCE. */
  private _exchangeCodeForToken(
    endpoint: string,
    clientId: string,
    code: string,
    redirectUri: string,
    codeVerifier: string
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const body = new URLSearchParams({
        grant_type:    'authorization_code',
        client_id:     clientId,
        code,
        redirect_uri:  redirectUri,
        code_verifier: codeVerifier,
      }).toString();

      const tokenUrl = new URL(`${endpoint}/oauth/token`);
      const proto = tokenUrl.protocol === 'https:' ? https : http;
      const allowInsecure = vscode.workspace
        .getConfiguration('skillsSync')
        .get<boolean>('gitlab.allowInsecure', false);

      const options: http.RequestOptions & https.RequestOptions = {
        hostname: tokenUrl.hostname,
        port: tokenUrl.port ? parseInt(tokenUrl.port) : tokenUrl.protocol === 'https:' ? 443 : 80,
        path: tokenUrl.pathname,
        method: 'POST',
        rejectUnauthorized: !allowInsecure,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          'Accept': 'application/json',
        },
      };

      const req = proto.request(options, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const json = JSON.parse(data) as { access_token?: string; error_description?: string };
            if (json.access_token) {
              resolve(json.access_token);
            } else {
              reject(new Error(json.error_description ?? `Token endpoint returned HTTP ${res.statusCode}`));
            }
          } catch {
            reject(new Error(`Invalid JSON from token endpoint: ${data}`));
          }
        });
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  private async _hydrateUser(): Promise<void> {
    // Lazy-import to avoid circular dependency at module load time
    const { GitLabApiService } = await import('./gitlabApi');
    const api = new GitLabApiService(this);
    const user = await api.getCurrentUser();
    this._state.username = user.username;
    this._state.avatarUrl = user.avatarUrl;
  }

  private async _clearToken(): Promise<void> {
    await this._context.secrets.delete(SECRET_KEY);
    this._state = { method: this._state.method, authenticated: false };
    this._onDidChangeAuth.fire(this._state);
  }

  dispose(): void {
    this._onDidChangeAuth.dispose();
  }
}
