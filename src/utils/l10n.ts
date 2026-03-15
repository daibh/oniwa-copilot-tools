/**
 * Localisation helper.
 * Maps short string keys to their default English messages, then delegates to
 * vscode.l10n.t() so that translated bundle.l10n.{lang}.json files are picked
 * up automatically for other locales.
 *
 * Positional placeholders use the `{0}`, `{1}` syntax expected by vscode.l10n.
 */
import * as vscode from 'vscode';

const MESSAGES: Record<string, string> = {
  // Auth
  'auth.signOut.done':            'Signed out from GitLab.',
  'auth.oauth.opening':           'Opening browser for GitLab OAuth sign-in\u2026',
  'auth.oauth.waitingCallback':   'Waiting for OAuth callback\u2026',
  'auth.pat.validating':          'Validating Personal Access Token\u2026',
  'auth.pat.invalid':             'The Personal Access Token is invalid or has insufficient scopes.',
  'auth.signIn.success':          'Successfully signed in to GitLab as {0}.',
  'auth.signIn.failed':           'Failed to sign in to GitLab: {0}',
  'auth.notAuthenticated':        'Not authenticated. Please sign in to GitLab first.',
  'auth.git.verifying':           'Verifying local Git credentials\u2026',
  'auth.git.failed':              'Git sign-in failed. Check that git is installed and the repository is reachable.',
  'auth.git.usernamePrompt':      'Git Sign In \u2014 Step 1 of 2: Username',
  'auth.git.tokenPrompt':         'Git Sign In \u2014 Step 2 of 2: Access Token',
  // Config
  'config.endpointMissing':       'GitLab endpoint is not configured. Please open settings.',
  'config.openSettings':          'Open Settings',
  // Remote item actions (fetch / push)
  'remote.fetch.success':    "Item '{0}' fetched to local project.",
  'remote.fetch.partial':    "Item '{0}' partially fetched: {1} file(s) downloaded, {2} failed:",
  'remote.fetch.failed':     "Failed to fetch item '{0}': {1}",
  'remote.push.success':          "Item '{0}' pushed to GitLab.",
  'remote.push.mrCreated':        "Merge request created for item '{0}'. Review and merge it on GitLab.",
  'remote.push.mrPending':        "Item '{0}' pushed. Complete the merge request on GitLab.",
  'remote.push.openMR':           'Open Merge Request',
  'remote.push.createMR':         'Create Merge Request',
  'remote.push.failed':           "Failed to push item '{0}': {1}",
  'remote.push.insufficientScope': "Your OAuth token is missing 'write_repository' scope. Please sign out and sign back in, and ensure the GitLab OAuth application has 'write_repository' scope enabled.",
  'remote.push.signOut':          'Sign Out & Re-authorise',
  'remote.push.confirm':          "Push local item '{0}' to GitLab repository '{1}'?",
  'remote.push.confirmButton':    'Push',
  // Local item actions (delete)
  'local.delete.confirm':        "Delete local item '{0}'? This cannot be undone.",
  'local.delete.confirmButton': 'Delete',
  'local.delete.success':   "Local item '{0}' deleted.",
  // Commands
  'command.authenticate.title':   'Sign In to GitLab',
  // Status
  'status.connected':             'Connected to GitLab as {0}',
  'status.disconnected':          'Not connected to GitLab — click to sign in',
};

export function l10n(key: string, ...args: (string | number | boolean)[]): string {
  const msg = MESSAGES[key] ?? key;
  if (args.length === 0) {
    return vscode.l10n.t(msg);
  }
  return vscode.l10n.t(msg, ...args);
}
