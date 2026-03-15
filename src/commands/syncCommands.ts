import * as vscode from 'vscode';
import { GitLabSkillItem } from '../providers/gitlabSkillsProvider';
import { LocalSkillItem } from '../providers/localSkillsProvider';
import type { CopilotItemType, ISyncBackend } from '../models';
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

export function registerSyncCommands(
  context: vscode.ExtensionContext,
  api: ISyncBackend,
  localSkills: LocalSkillsService,
  gitlabProvider: GitLabSkillsProvider,
  localProvider: LocalSkillsProvider
): void {
  // ------------------------------------------------------------------
  // Fetch skill from GitLab → local workspace
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_skillsSync.fetchItem#sideBar',
      async (item: GitLabSkillItem) => {
        const skill = item.skill;
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching ${ITEM_TYPE_LABEL[skill.type]} '${skill.name}'…`,
            cancellable: false,
          },
          async () => {
            try {
              const { files, failed } = await api.getItemFiles(skill);
              await localSkills.writeItemFiles(skill.type, skill.name, files);
              if (failed.length > 0) {
                vscode.window.showWarningMessage(
                  l10n('remote.fetch.partial', skill.name, files.length, failed.length) +
                  `\n${failed.join('\n')}`
                );
              } else {
                vscode.window.showInformationMessage(
                  l10n('remote.fetch.success', skill.name)
                );
              }
              localProvider.refresh();
            } catch (err) {
              vscode.window.showErrorMessage(
                l10n('remote.fetch.failed', skill.name, String(err))
              );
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
      '_skillsSync.pushItem#sideBar',
      async (item: LocalSkillItem) => {
        const skill = item.skill;

        const cfg = vscode.workspace.getConfiguration('skillsSync');
        const commonProjectId = cfg.get<string>('gitlab.commonProjectId', '');
        if (!commonProjectId) {
          vscode.window
            .showErrorMessage(l10n('config.endpointMissing'), l10n('config.openSettings'))
            .then((sel) => {
              if (sel) {
                vscode.commands.executeCommand('skillsSync.configure');
              }
            });
          return;
        }

        const confirm = await vscode.window.showWarningMessage(
          l10n('remote.push.confirm', skill.name, commonProjectId),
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
                commonProjectId,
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
                      vscode.commands.executeCommand('skillsSync.signOut');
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
      '_skillsSync.openItem#sideBar',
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
      '_skillsSync.deleteLocalItem#sideBar',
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
          vscode.window.showErrorMessage(`Failed to delete item: ${err}`);
        }
      }
    )
  );

  // ------------------------------------------------------------------
  // Preview remote item (webview)
  // ------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      '_skillsSync.previewItem#sideBar',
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
                item.skill.projectId,
                filePath
              );
              SkillPreviewPanel.show(context, item.skill.name, content);
            } catch (err) {
              vscode.window.showErrorMessage(`Failed to load preview: ${err}`);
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
    vscode.commands.registerCommand('skillsSync.refresh', () => {
      gitlabProvider.refresh();
      localProvider.refresh();
    })
  );
}
