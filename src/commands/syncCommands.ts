import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { GitLabSkillItem } from '../providers/gitlabSkillsProvider';
import { LocalSkillItem } from '../providers/localSkillsProvider';
import type { CopilotItemType, GitLabSkill, ISyncBackend, ItemCommit } from '../models';
import type { LocalSkillsService } from '../services/localSkills';
import type { GitLabSkillsProvider } from '../providers/gitlabSkillsProvider';
import type { LocalSkillsProvider } from '../providers/localSkillsProvider';
import { SkillPreviewPanel } from '../views/skillPreviewPanel';
import { l10n } from '../utils/l10n';

/** Human-readable label for each item type (used in UI messages). */
const ITEM_TYPE_LABEL: Record<CopilotItemType, string> = {
  skill:       'skill',
  hook:        'hook',
  agent:       'agent',
  instruction: 'instruction',
};

/**
 * Main markdown filename for directory-type items (skill, hook).
 * Empty string signals that the item itself IS a flat file (agent, instruction).
 */
const MAIN_MD_FILE: Record<CopilotItemType, string> = {
  skill:       'SKILL.md',
  hook:        'README.md',
  agent:       '',          // flat file — repoPath is the file
  instruction: '',          // flat file — repoPath is the file
};

/**
 * Ask the user to pick a sync scope: Local (workspace) or Global (user profile).
 * Returns the scope string, or undefined if cancelled.
 */
async function pickScope(
  itemName: string,
  localSkills: LocalSkillsService
): Promise<'local' | 'global' | undefined> {
  const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
  const localBase = cfg.get<string>('local.basePath', '.github').trim() || '.github';
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const localDesc = workspaceRoot
    ? path.join(workspaceRoot, localBase).replace(/\\/g, '/')
    : localBase;
  const globalDesc = localSkills.getGlobalBasePath().replace(/\\/g, '/');

  interface ScopeChoice extends vscode.QuickPickItem { scope: 'local' | 'global' }
  const choices: ScopeChoice[] = [
    { label: l10n('remote.fetch.scopeLocal'),  description: localDesc,  scope: 'local' },
    { label: l10n('remote.fetch.scopeGlobal'), description: globalDesc, scope: 'global' },
  ];

  const picked = await vscode.window.showQuickPick<ScopeChoice>(choices, {
    title: l10n('remote.fetch.chooseScope', itemName),
    ignoreFocusOut: true,
  });
  return picked?.scope;
}

/**
 * Ask the user to pick a version to fetch.
 * Returns null for Latest (HEAD), a SHA string for a specific commit, or undefined if cancelled.
 */
async function pickVersion(
  api: ISyncBackend,
  skill: GitLabSkill
): Promise<string | null | undefined> {
  let commits: ItemCommit[];
  try {
    commits = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Loading versions for '${skill.name}'\u2026`, cancellable: false },
      () => api.getItemCommits(skill.repoPath, 30)
    );
  } catch (err) {
    vscode.window.showErrorMessage(l10n('remote.version.failed', skill.name, String(err)));
    return undefined;
  }

  interface VersionChoice extends vscode.QuickPickItem { sha: string | null }
  const choices: VersionChoice[] = [
    { label: l10n('remote.version.pickLatest'), description: 'HEAD', sha: null },
    ...commits.map((c) => ({
      label: c.message,
      description: `${c.sha.substring(0, 8)} \u00b7 ${c.date}`,
      detail: c.author,
      sha: c.sha,
    })),
  ];

  const picked = await vscode.window.showQuickPick<VersionChoice>(choices, {
    title: l10n('remote.version.selectTitle', skill.name),
    placeHolder: 'Select a version — or Latest for the most recent',
    matchOnDescription: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  // undefined = cancelled; null = Latest; string = specific SHA
  return picked === undefined ? undefined : picked.sha;
}

export function registerSyncCommands(
  context: vscode.ExtensionContext,
  api: ISyncBackend,
  localSkills: LocalSkillsService,
  gitlabProvider: GitLabSkillsProvider,
  localProvider: LocalSkillsProvider
): void {
  // ------------------------------------------------------------------
  // Fetch item from GitLab → scope (Local/Global) + version picker
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_copilotVaultSync.fetchItem#sideBar',
      async (item: GitLabSkillItem) => {
        const skill = item.skill;

        // Step 1: Pick scope — Local workspace or Global user profile
        const scope = await pickScope(skill.name, localSkills);
        if (!scope) { return; }

        // Step 2: Pick version — Latest (HEAD) or a specific commit
        const ref = await pickVersion(api, skill);
        if (ref === undefined) { return; } // cancelled

        // Step 3: Resolve target directory for the chosen scope + type
        const targetDir = localSkills.typeDirPathForScope(skill.type, scope);
        if (!targetDir) {
          vscode.window.showErrorMessage(l10n('config.noWorkspace'));
          return;
        }

        // Step 4: Fetch and write
        const refLabel = ref ? ` @ ${ref.substring(0, 8)}` : '';
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching ${ITEM_TYPE_LABEL[skill.type]} '${skill.name}'${refLabel}…`,
            cancellable: false,
          },
          async () => {
            try {
              const { files, failed } = await api.getItemFiles(skill, ref ?? undefined);
              await localSkills.writeItemFiles(skill.type, skill.name, files, targetDir);
              if (failed.length > 0) {
                vscode.window.showWarningMessage(
                  l10n('remote.fetch.partial', skill.name, files.length, failed.length) +
                  `\n${failed.join('\n')}`
                );
              } else {
                vscode.window.showInformationMessage(l10n('remote.fetch.success', skill.name));
              }
              localProvider.refresh();
            } catch (err) {
              vscode.window.showErrorMessage(l10n('remote.fetch.failed', skill.name, String(err)));
            }
          }
        );
      }
    )
  );

  // ------------------------------------------------------------------
  // Push local skill → GitLab
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_copilotVaultSync.pushItem#sideBar',
      async (item: LocalSkillItem) => {
        const skill = item.skill;

        const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
        const repoEndpoint = cfg.get<string>('gitlab.repositoryEndpoint', '');
        if (!repoEndpoint) {
          vscode.window
            .showErrorMessage(l10n('config.endpointMissing'), l10n('config.openSettings'))
            .then((sel) => {
              if (sel) {
                vscode.commands.executeCommand('copilotVaultSync.configure');
              }
            });
          return;
        }

        const confirm = await vscode.window.showWarningMessage(
          l10n('remote.push.confirm', skill.name, repoEndpoint),
          { modal: true },
          l10n('remote.push.confirmButton')
        );
        if (confirm !== l10n('remote.push.confirmButton')) {
          return;
        }

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Pushing ${ITEM_TYPE_LABEL[skill.type]} '${skill.name}'…`,
            cancellable: false,
          },
          async () => {
            try {
              const files = await localSkills.readItemFiles(skill.type, skill.name);
              const basePath = localSkills.getTypeBasePath(skill.type);

              const { mrUrl } = await api.pushItemAsMR(
                skill.name,
                files,
                basePath
              );

              const openMr = l10n('remote.push.openMR');
              vscode.window
                .showInformationMessage(l10n('remote.push.mrCreated', skill.name), openMr)
                .then((sel) => {
                  if (sel === openMr) {
                    vscode.env.openExternal(vscode.Uri.parse(mrUrl));
                  }
                });
              gitlabProvider.refresh();
            } catch (err) {
              const errMsg = String(err);
              if (errMsg.includes('insufficient_scope') || (errMsg.includes('403') && errMsg.includes('scope'))) {
                vscode.window
                  .showErrorMessage(
                    l10n('remote.push.insufficientScope'),
                    l10n('remote.push.signOut')
                  )
                  .then((sel) => {
                    if (sel) {
                      vscode.commands.executeCommand('copilotVaultSync.signOut');
                    }
                  });
              } else {
                vscode.window.showErrorMessage(
                  l10n('remote.push.failed', skill.name, errMsg)
                );
              }
            }
          }
        );
      }
    )
  );

  // ------------------------------------------------------------------
  // Open local item file in editor
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_copilotVaultSync.openItem#sideBar',
      async (item: LocalSkillItem) => {
        const uri = vscode.Uri.file(item.skill.mainFilePath);
        if (item.skill.mainFilePath.toLowerCase().endsWith('.md')) {
          await vscode.commands.executeCommand('markdown.showPreviewToSide', uri);
        } else {
          await vscode.window.showTextDocument(uri);
        }
      }
    )
  );

  // ------------------------------------------------------------------
  // Delete local skill
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_copilotVaultSync.deleteLocalItem#sideBar',
      async (item: LocalSkillItem) => {
        const confirm = await vscode.window.showWarningMessage(
          l10n('local.delete.confirm', item.skill.name),
          { modal: true },
          l10n('local.delete.confirmButton')
        );
        if (confirm !== l10n('local.delete.confirmButton')) {
          return;
        }
        try {
          await localSkills.deleteItem(item.skill.type, item.skill.name);
          vscode.window.showInformationMessage(
            l10n('local.delete.success', item.skill.name)
          );
          localProvider.refresh();
        } catch (err) {
          vscode.window.showErrorMessage(l10n('local.delete.failed', item.skill.name, String(err)));
        }
      }
    )
  );

  // ------------------------------------------------------------------
  // Preview remote item (webview)
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_copilotVaultSync.previewItem#sideBar',
      async (item: GitLabSkillItem) => {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Loading preview for '${item.skill.name}'…`,
            cancellable: false,
          },
          async () => {
            try {
              const mainFile = MAIN_MD_FILE[item.skill.type];
              // For flat items (agent, instruction), repoPath IS the file.
              // For dir items (skill, hook), append the main filename.
              const filePath = mainFile
                ? `${item.skill.repoPath}/${mainFile}`
                : item.skill.repoPath;
              const { content } = await api.getFileContent(
                filePath
              );
              await SkillPreviewPanel.show(context, item.skill.name, content);
            } catch (err) {
              vscode.window.showErrorMessage(l10n('remote.preview.failed', item.skill.name, String(err)));
            }
          }
        );
      }
    )
  );

  // ------------------------------------------------------------------
  // Compare local item with its remote counterpart (diff editor)
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'copilotVaultSync.compareDiff',
      async (item?: LocalSkillItem) => {
        if (!item) {
          vscode.window.showInformationMessage(l10n('remote.compare.selectFirst'));
          return;
        }

        const skill = item.skill;
        const cfg = vscode.workspace.getConfiguration('copilotVaultSync');
        const repoEndpoint = cfg.get<string>('gitlab.repositoryEndpoint', '');
        if (!repoEndpoint) {
          vscode.window
            .showErrorMessage(l10n('config.endpointMissing'), l10n('config.openSettings'))
            .then((sel) => {
              if (sel) { vscode.commands.executeCommand('copilotVaultSync.configure'); }
            });
          return;
        }

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Comparing '${skill.name}'…`,
            cancellable: false,
          },
          async () => {
            try {
              const mainFile = MAIN_MD_FILE[skill.type];
              const basePath = localSkills.getTypeBasePath(skill.type);
              // Dir items:  <basePath>/<name>/SKILL.md
              // Flat items: <basePath>/<filename>
              const remoteFilePath = mainFile
                ? `${basePath}/${skill.name}/${mainFile}`
                : `${basePath}/${path.basename(skill.mainFilePath)}`;

              const { content } = await api.getFileContent(remoteFilePath);

              // Write remote content to a temp file so vscode.diff can read it
              const tmpFileName = `skillsync-remote-${skill.name}-${mainFile || path.basename(skill.mainFilePath)}`;
              const tmpFile = path.join(os.tmpdir(), tmpFileName);
              await fs.writeFile(tmpFile, content, 'utf-8');

              await vscode.commands.executeCommand(
                'vscode.diff',
                vscode.Uri.file(tmpFile),
                vscode.Uri.file(skill.mainFilePath),
                `${skill.name}: Remote ↔ Local`
              );
            } catch (err) {
              vscode.window.showErrorMessage(
                l10n('remote.compare.failed', skill.name, String(err))
              );
            }
          }
        );
      }
    )
  );

  // ------------------------------------------------------------------
  // Refresh both views
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand('copilotVaultSync.refresh', () => {
      gitlabProvider.refresh();
      localProvider.refresh();
    })
  );
}
