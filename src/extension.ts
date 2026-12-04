// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { readPrismaSchema } from "./prismaSchema";

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {
  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  console.log(
    'Congratulations, your extension "database-canvas" is now active!',
  );
  const pendingFieldEdits = new Set<string>();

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

      let schema = readPrismaSchema(document.getText());
      const { models, relationships } = schema;

      if (models.length === 0) {
        void vscode.window.showInformationMessage(
          "No models found in the Prisma schema.",
        );
      } else {
        const label = models.length === 1 ? "model" : "models";
        const connections = relationships
          .map(({ sourceModel, sourceFields, targetModel, targetFields }) => {
            const source = sourceFields
              .map((field) => `${sourceModel}.${field}`)
              .join(", ");
            const target = targetFields
              .map((field) => `${targetModel}.${field}`)
              .join(", ");
            return `${source} → ${target}`;
          })
          .join(" | ");
        const summary = `Found ${models.length} ${label}: ${models.map(({ name }) => name).join(", ")}`;
        void vscode.window.showInformationMessage(
          connections ? `${summary}. Relationships: ${connections}` : summary,
        );
      }

      const panel = vscode.window.createWebviewPanel(
        "databaseCanvas",
        "Database Canvas",
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          localResourceRoots: [
            vscode.Uri.joinPath(context.extensionUri, "media"),
          ],
        },
      );
      const scriptUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(context.extensionUri, "media", "canvas.js"),
      );
      const nonce = randomBytes(16).toString("base64");
      const schemaKey = document.uri.toString();
      let diagramMarkup = renderDiagram(schema);
      let revision = 0;
      const publishDiagram = () => {
        void panel.webview.postMessage({ type: "schemaChanged", revision, html: diagramMarkup });
      };
      const documentSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() !== schemaKey || event.contentChanges.length === 0) {
          return;
        }

        schema = readPrismaSchema(event.document.getText());
        const nextMarkup = renderDiagram(schema);
        if (nextMarkup !== diagramMarkup) {
          diagramMarkup = nextMarkup;
          revision += 1;
          publishDiagram();
        }
      });
      const messageSubscription = panel.webview.onDidReceiveMessage(
        async (message: unknown) => {
          if (typeof message !== "object" || message === null || !("type" in message)) {
            return;
          }
          if (message.type === "schemaReady") {
            publishDiagram();
            return;
          }
          if (
            message.type !== "addField" ||
            !("model" in message) ||
            typeof message.model !== "string" ||
            !schema.models.some(({ name }) => name === message.model) ||
            pendingFieldEdits.has(schemaKey)
          ) {
            return;
          }

          pendingFieldEdits.add(schemaKey);
          try {
            await addOptionalStringField(document.uri, message.model);
          } catch {
            void vscode.window.showErrorMessage(`Could not edit the schema for ${message.model}.`);
          } finally {
            pendingFieldEdits.delete(schemaKey);
          }
        },
      );
      panel.onDidDispose(() => {
        messageSubscription.dispose();
        documentSubscription.dispose();
      });

      panel.webview.html = `
        <!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Database Canvas</title>
            <style nonce="${nonce}">
              body {
                margin: 0;
                box-sizing: border-box;
                height: 100vh;
                padding: 20px;
                background: var(--vscode-editor-background, Canvas);
                color: var(--vscode-editor-foreground, CanvasText);
                font-family: var(--vscode-font-family, system-ui);
                font-size: var(--vscode-font-size, 13px);
              }

              main {
                display: flex;
                flex-direction: column;
                height: 100%;
              }

              h1 {
                margin: 0 0 4px;
                font-size: 1.5em;
                font-weight: 600;
              }

              .canvas-toolbar {
                display: flex;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 8px 16px;
                margin-block: 4px 12px;
              }

              .canvas-toolbar p {
                margin: 0;
                color: var(--vscode-descriptionForeground, CanvasText);
              }

              .canvas-toolbar button {
                padding: 4px 10px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 4px;
                background: var(--vscode-button-secondaryBackground, ButtonFace);
                color: var(--vscode-button-secondaryForeground, ButtonText);
                font: inherit;
                cursor: pointer;
              }

              .canvas-viewport {
                flex: 1;
                min-height: 0;
                overflow: clip;
                padding: 12px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 12px;
                background-image: radial-gradient(var(--vscode-panel-border, GrayText) 1px, transparent 1px);
                background-size: 20px 20px;
                cursor: grab;
                touch-action: none;
              }

              .canvas-viewport[data-dragging],
              .canvas-viewport[data-dragging] .table-card {
                cursor: grabbing;
                user-select: none;
              }

              .canvas-viewport:focus-visible,
              .table-card:focus-visible,
              .canvas-toolbar button:focus-visible {
                outline: 2px solid var(--vscode-focusBorder, Highlight);
                outline-offset: 2px;
              }

              .schema-diagram {
                position: relative;
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 260px));
                align-items: start;
                gap: 24px;
              }

              .relationship-layer {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                overflow: visible;
                pointer-events: none;
                color: var(--vscode-editor-foreground, CanvasText);
              }

              .relationship-layer path[data-source] {
                fill: none;
                stroke: currentColor;
                stroke-width: 1.5;
              }

              .table-card {
                position: relative;
                box-sizing: border-box;
                width: 100%;
                padding: 12px;
                border: 1px solid var(--vscode-contrastBorder, var(--vscode-panel-border, GrayText));
                border-radius: 12px;
                background: var(--vscode-editorWidget-background, Canvas);
              }

              .table-card[data-active] {
                z-index: 1;
              }

              .table-card h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }

              .table-card dl {
                margin: 8px 0 0;
              }

              .table-card dl > div {
                display: flex;
                flex-wrap: wrap;
                justify-content: space-between;
                gap: 4px 12px;
                padding: 6px 0;
                border-top: 1px solid var(--vscode-panel-border, GrayText);
                overflow-wrap: anywhere;
              }

              .table-card dt,
              .table-card dd {
                margin: 0;
                font-family: var(--vscode-editor-font-family, monospace);
              }
            </style>
          </head>
          <body>
            <main>
              <h1>Database Canvas</h1>
              <div class="canvas-toolbar">
                <p id="canvas-instructions">Drag cards to move them. Drag empty space to pan. Arrow keys move the focused card or canvas.</p>
                <button id="reset-layout" type="button">Reset layout</button>
              </div>
              <div class="canvas-viewport" role="region" aria-label="Schema canvas" aria-describedby="canvas-instructions" tabindex="0">
                <div class="schema-diagram">${diagramMarkup}</div>
              </div>
            </main>
            <script nonce="${nonce}" src="${scriptUri}"></script>
          </body>
        </html>
      `;
    },
  );

  context.subscriptions.push(disposable);
}

function renderDiagram({ models, relationships }: ReturnType<typeof readPrismaSchema>) {
  if (models.length === 0) {
    return "<p>No models found in this schema.</p>";
  }

  const modelNames = new Set(models.map(({ name }) => name));
  const relationshipPaths = relationships
    .filter(({ targetModel }) => modelNames.has(targetModel))
    .map(({ sourceModel, targetModel, sourceFields, targetFields }) => `
      <path data-source="${sourceModel}" data-target="${targetModel}" marker-end="url(#relationship-arrow)">
        <title>${sourceModel} (${sourceFields.join(", ")}) to ${targetModel} (${targetFields.join(", ")})</title>
      </path>
    `).join("");
  const relationshipLayer = relationshipPaths ? `
    <svg class="relationship-layer" aria-label="Model relationships">
      <defs>
        <marker id="relationship-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M 0 0 L 8 4 L 0 8 Z" fill="currentColor"></path>
        </marker>
      </defs>
      ${relationshipPaths}
    </svg>
  ` : "";

  const cards = models.map(({ name, fields }) => {
    const fieldRows = fields.map(({ name, type }) => `
      <div>
        <dt>${name}</dt>
        <dd>${type.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</dd>
      </div>
    `).join("");

    return `
      <section class="table-card" data-model="${name}" aria-labelledby="model-${name}" tabindex="0">
        <h2 id="model-${name}">${name}</h2>
        <button class="add-field" type="button" aria-label="Add field to ${name}">Add field</button>
        ${fieldRows ? `<dl>${fieldRows}</dl>` : ""}
      </section>
    `;
  }).join("");

  return relationshipLayer + cards;
}

async function addOptionalStringField(schemaUri: vscode.Uri, modelName: string) {
  const fieldName = await vscode.window.showInputBox({
    prompt: `Name of the optional string field to add to ${modelName}`,
    placeHolder: "bio",
    validateInput: (value) => /^[A-Za-z][A-Za-z0-9_]*$/.test(value)
      ? undefined
      : "Start with a letter and use only letters, digits, or underscores.",
  });
  if (fieldName === undefined) {
    return;
  }

  const document = await vscode.workspace.openTextDocument(schemaUri);
  const { models } = readPrismaSchema(document.getText());
  const model = models.find(({ name }) => name === modelName);
  if (!model) {
    void vscode.window.showWarningMessage(`Model ${modelName} is no longer in the schema.`);
    return;
  }
  if (model.fields.some(({ name }) => name === fieldName)) {
    void vscode.window.showWarningMessage(`${modelName} already has a field named ${fieldName}.`);
    return;
  }

  const brace = document.positionAt(model.closingBraceOffset);
  const line = document.lineAt(brace.line);
  const prefix = line.text.slice(0, brace.character);
  const braceIsOnItsOwnLine = prefix.trim() === "";
  const newline = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const field = `${braceIsOnItsOwnLine ? prefix : newline}  ${fieldName} String?${newline}`;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(schemaUri, braceIsOnItsOwnLine ? line.range.start : brace, field);

  if (!(await vscode.workspace.applyEdit(edit))) {
    void vscode.window.showErrorMessage(`Could not add ${fieldName} to ${modelName}.`);
  }
}

// This method is called when your extension is deactivated
export function deactivate() {}
