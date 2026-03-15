import * as vscode from 'vscode';

/**
 * Renders a SKILL.md file as a styled HTML preview in a WebviewPanel.
 * Uses a simple built-in markdown renderer approach.
 */
export class SkillPreviewPanel {
  private static _panel: vscode.WebviewPanel | undefined;

  static show(
    context: vscode.ExtensionContext,
    skillName: string,
    markdownContent: string
  ): void {
    const column = vscode.window.activeTextEditor
      ? vscode.ViewColumn.Beside
      : vscode.ViewColumn.One;

    if (SkillPreviewPanel._panel) {
      SkillPreviewPanel._panel.reveal(column);
      SkillPreviewPanel._panel.title = `Preview: ${skillName}`;
      SkillPreviewPanel._panel.webview.html = SkillPreviewPanel._getHtml(
        markdownContent,
        skillName
      );
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'skillsSync.skillPreview',
      `Preview: ${skillName}`,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'media'),
        ],
      }
    );

    panel.webview.html = SkillPreviewPanel._getHtml(markdownContent, skillName);

    panel.onDidDispose(() => {
      SkillPreviewPanel._panel = undefined;
    });

    SkillPreviewPanel._panel = panel;
  }

  private static _getHtml(markdown: string, skillName: string): string {
    // Simple Markdown-to-HTML conversion for display purposes
    const safe = markdown
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const html = safe
      // Strip YAML front-matter
      .replace(/^---[\s\S]*?---\n/, '')
      // H1–H3
      .replace(/^### (.+)$/gm, '<h3>$1</h3>')
      .replace(/^## (.+)$/gm, '<h2>$1</h2>')
      .replace(/^# (.+)$/gm, '<h1>$1</h1>')
      // Bold / Italic
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      // Inline code
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      // Code blocks
      .replace(/```[\w]*\n([\s\S]*?)```/g, '<pre><code>$1</code></pre>')
      // Unordered lists
      .replace(/^[-*] (.+)$/gm, '<li>$1</li>')
      .replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>')
      // Line breaks to paragraphs
      .replace(/\n\n/g, '</p><p>')
      .replace(/^(.+)$/gm, (line) =>
        line.startsWith('<') ? line : `<p>${line}</p>`
      );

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
    ${html}
  </div>
</body>
</html>`;
  }
}
