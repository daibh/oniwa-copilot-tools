import * as vscode from 'vscode';

/**
 * Renders a SKILL.md file as a styled HTML preview in a WebviewPanel.
 * Delegates markdown conversion to VS Code's built-in markdown.api.render
 * command so that syntax highlighting and CommonMark compliance are handled
 * by the platform rather than a fragile custom regex pipeline.
 */
export class SkillPreviewPanel {
  private static _panel: vscode.WebviewPanel | undefined;

  static async show(
    context: vscode.ExtensionContext,
    skillName: string,
    markdownContent: string
  ): Promise<void> {
    const column = vscode.window.activeTextEditor
      ? vscode.ViewColumn.Beside
      : vscode.ViewColumn.One;

    // Strip YAML front-matter before handing off to the markdown renderer
    const stripped = markdownContent.replace(/^---[\s\S]*?---\n/, '');

    // Use VS Code's built-in markdown renderer for accurate, safe HTML
    let bodyHtml: string;
    try {
      bodyHtml =
        (await vscode.commands.executeCommand<string>('markdown.api.render', stripped)) ?? '';
    } catch {
      // Fallback: safely escape and show raw content if the markdown extension is unavailable
      const safe = stripped
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      bodyHtml = `<pre>${safe}</pre>`;
    }

    const html = SkillPreviewPanel._wrapHtml(skillName, bodyHtml);

    if (SkillPreviewPanel._panel) {
      SkillPreviewPanel._panel.reveal(column);
      SkillPreviewPanel._panel.title = `Preview: ${skillName}`;
      SkillPreviewPanel._panel.webview.html = html;
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'copilotVaultSync.skillPreview',
      `Preview: ${skillName}`,
      column,
      {
        enableScripts: false,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'media'),
        ],
      }
    );

    panel.webview.html = html;

    panel.onDidDispose(() => {
      SkillPreviewPanel._panel = undefined;
    });

    SkillPreviewPanel._panel = panel;
  }

  private static _wrapHtml(skillName: string, bodyHtml: string): string {
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>Skill Preview — ${skillName}</title>
  <style>
    :root {
      --radius: 8px;
      --spacing: 1rem;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-editor-font-family, 'Segoe UI', system-ui, sans-serif);
      font-size: var(--vscode-editor-font-size, 14px);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      padding: 2rem;
      line-height: 1.7;
    }
    .header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1.5rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .header .icon {
      font-size: 2rem;
    }
    .header .title {
      font-size: 1.5rem;
      font-weight: 700;
      color: var(--vscode-textLink-foreground);
    }
    .badge {
      display: inline-block;
      padding: 0.15rem 0.5rem;
      border-radius: 100px;
      font-size: 0.75rem;
      font-weight: 600;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .content {
      max-width: 720px;
    }
    h1, h2, h3 {
      margin-top: 1.5rem;
      margin-bottom: 0.5rem;
      color: var(--vscode-textLink-foreground);
    }
    h1 { font-size: 1.4rem; }
    h2 { font-size: 1.2rem; }
    h3 { font-size: 1rem; }
    p { margin-bottom: 0.75rem; }
    ul { padding-left: 1.5rem; margin-bottom: 0.75rem; }
    li { margin-bottom: 0.25rem; }
    code {
      background: var(--vscode-textCodeBlock-background);
      padding: 0.1em 0.4em;
      border-radius: 4px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.9em;
    }
    pre {
      background: var(--vscode-textCodeBlock-background);
      padding: 1rem;
      border-radius: var(--radius);
      overflow-x: auto;
      margin-bottom: 1rem;
    }
    pre code {
      background: none;
      padding: 0;
    }
    strong { color: var(--vscode-editor-foreground); font-weight: 600; }
  </style>
</head>
<body>
  <div class="header">
    <span class="icon">📖</span>
    <div>
      <div class="title">${skillName}</div>
      <span class="badge">SKILL</span>
    </div>
  </div>
  <div class="content">
    ${bodyHtml}
  </div>
</body>
</html>`;
  }
}
