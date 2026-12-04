// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from "vscode";

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {
  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  console.log(
    'Congratulations, your extension "database-canvas" is now active!',
  );

  // The command has been defined in the package.json file
  // Now provide the implementation of the command with registerCommand
  // The commandId parameter must match the command field in package.json
  const disposable = vscode.commands.registerCommand(
    "database-canvas.openCanvas",
    () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document || !document.fileName.toLowerCase().endsWith(".prisma")) {
        void vscode.window.showWarningMessage(
          "Open a Prisma schema file first.",
        );
        return;
      }

      const schemaText = document.getText();
      const modelNames = Array.from(
        schemaText.matchAll(/^[ \t]*model[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{/gm),
        (match) => match[1],
      );
      const modelCards = modelNames.map((name, index) => `
        <section class="table-card" aria-labelledby="model-${index}">
          <h2 id="model-${index}">${name}</h2>
        </section>
      `).join("");

      if (modelNames.length === 0) {
        void vscode.window.showInformationMessage(
          "No models found in the Prisma schema.",
        );
      } else {
        const label = modelNames.length === 1 ? "model" : "models";
        void vscode.window.showInformationMessage(
          `Found ${modelNames.length} ${label}: ${modelNames.join(", ")}`,
        );
      }

      const panel = vscode.window.createWebviewPanel(
        "databaseCanvas",
        "Database Canvas",
        vscode.ViewColumn.One,
      );

      panel.webview.html = `
        <!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Database Canvas</title>
            <style>
              body {
                margin: 0;
                padding: 24px;
                background: var(--vscode-editor-background, Canvas);
                color: var(--vscode-editor-foreground, CanvasText);
                font-family: var(--vscode-font-family, system-ui);
                font-size: var(--vscode-font-size, 13px);
              }

              h1 {
                margin: 0 0 4px;
                font-size: 1.5em;
                font-weight: 600;
              }

              .schema-label {
                margin: 0 0 20px;
                color: var(--vscode-descriptionForeground, CanvasText);
              }

              .schema-diagram {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 260px));
                gap: 16px;
              }

              .table-card {
                box-sizing: border-box;
                width: 100%;
                padding: 12px;
                border: 1px solid var(--vscode-contrastBorder, var(--vscode-panel-border, GrayText));
                border-radius: 12px;
                background: var(--vscode-editorWidget-background, Canvas);
              }

              .table-card h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }
            </style>
          </head>
          <body>
            <main>
              <h1>Database Canvas</h1>
              <p class="schema-label">Prisma models</p>
              ${modelCards
                ? `<div class="schema-diagram">${modelCards}</div>`
                : "<p>No models found in this schema.</p>"}
            </main>
          </body>
        </html>
      `;
    },
  );

  context.subscriptions.push(disposable);
}

// This method is called when your extension is deactivated
export function deactivate() {}
