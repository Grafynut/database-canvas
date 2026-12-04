// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { generateMigrationPreview, sqlForTable } from "./migrationPreview";
import { buildFieldDefinition, fieldDefaults, fieldModes, scalarTypes } from "./prismaField";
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

      const baseline = document.getText();
      let currentSchemaText = baseline;
      const schema = readPrismaSchema(baseline);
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
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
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
      const schemaUri = document.uri;
      const schemaKey = schemaUriKey(schemaUri);
      let diagramMarkup = renderDiagram(schema);
      let revision = 0;
      let diskReadId = 0;
      let panelDisposed = false;
      let sqlCache: { text: string; result: Promise<{ definition: string; changes: string }> } | undefined;
      let tableSqlModel = "";
      let tableSqlRunning = false;
      let tableSqlQueued = false;
      // Generate SQL for the whole schema once per schema text; each table's SQL is filtered from it.
      const loadSchemaSql = (text: string) => {
        if (sqlCache?.text === text) {
          return sqlCache.result;
        }
        const result = (async () => {
          if (!vscode.workspace.isTrusted) {
            throw new Error("Trust this workspace before running its Prisma CLI.");
          }
          if (schemaUri.scheme !== "file") {
            throw new Error("Open a local Prisma schema file to preview SQL.");
          }
          const [definition, changes] = await Promise.all([
            generateMigrationPreview(schemaUri.fsPath, undefined, text),
            text === baseline ? "" : generateMigrationPreview(schemaUri.fsPath, baseline, text),
          ]);
          return { definition, changes };
        })();
        sqlCache = { text, result };
        result.catch(() => {
          if (sqlCache?.result === result) {
            sqlCache = undefined;
          }
        });
        return result;
      };
      // Requests that arrive while Prisma runs collapse into one rerun for the latest table and text.
      const runTableSql = async () => {
        if (tableSqlRunning) {
          tableSqlQueued = true;
          return;
        }
        tableSqlRunning = true;
        try {
          do {
            tableSqlQueued = false;
            const model = tableSqlModel;
            const text = currentSchemaText;
            let message;
            try {
              const table = readPrismaSchema(text).models.find(({ name }) => name === model);
              if (!table) {
                throw new Error(`${model} is no longer in the schema.`);
              }
              message = { type: "tableSql", model, ...sqlForTable(await loadSchemaSql(text), table.tableName) };
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error);
              message = { type: "tableSql", model, error: `Could not preview SQL. ${detail}` };
            }
            if (!tableSqlQueued && !panelDisposed) {
              void panel.webview.postMessage(message);
            }
          } while (tableSqlQueued && !panelDisposed);
        } finally {
          tableSqlRunning = false;
        }
      };
      const publishDiagram = () => {
        void panel.webview.postMessage({ type: "schemaChanged", revision, html: diagramMarkup });
      };
      const updateDiagram = (text: string) => {
        currentSchemaText = text;
        const nextMarkup = renderDiagram(readPrismaSchema(text));
        if (nextMarkup !== diagramMarkup) {
          diagramMarkup = nextMarkup;
          revision += 1;
          publishDiagram();
        }
      };
      const documentSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
        if (schemaUriKey(event.document.uri) === schemaKey && event.contentChanges.length > 0) {
          diskReadId += 1;
          updateDiagram(event.document.getText());
        }
      });
      const hasUnsavedChanges = () => vscode.workspace.textDocuments.some(
        (openDocument) => schemaUriKey(openDocument.uri) === schemaKey && openDocument.isDirty,
      );
      const watcher = schemaUri.scheme === "untitled" ? undefined : vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.joinPath(schemaUri, ".."), "*"),
        false,
        false,
        true,
      );
      const refreshFromDisk = async (uri: vscode.Uri) => {
        if (schemaUriKey(uri) !== schemaKey || hasUnsavedChanges()) {
          return;
        }

        const readId = ++diskReadId;
        try {
          const bytes = await vscode.workspace.fs.readFile(schemaUri);
          const text = await vscode.workspace.decode(bytes, { uri: schemaUri });
          if (readId === diskReadId && !hasUnsavedChanges()) {
            updateDiagram(text);
          }
        } catch {
          // Atomic saves can briefly remove the file. The create event retries the read.
        }
      };
      watcher?.onDidChange(refreshFromDisk);
      watcher?.onDidCreate(refreshFromDisk);
      const visibilitySubscription = panel.onDidChangeViewState((event) => {
        if (event.webviewPanel.visible) {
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
          if (message.type === "previewTableSql") {
            if ("model" in message && typeof message.model === "string") {
              tableSqlModel = message.model;
              void runTableSql();
            }
            return;
          }
          if (
            message.type !== "addField" ||
            !("model" in message) ||
            typeof message.model !== "string" ||
            !("field" in message)
          ) {
            return;
          }

          const sendResult = (error?: string) => {
            void panel.webview.postMessage({ type: "fieldResult", error });
          };
          if (pendingFieldEdits.has(schemaKey)) {
            sendResult("Another field is being added. Try again in a moment.");
            return;
          }
          const field = buildFieldDefinition(message.field);
          if ("error" in field) {
            sendResult(field.error);
            return;
          }

          pendingFieldEdits.add(schemaKey);
          try {
            sendResult(await insertPrismaField(schemaUri, message.model, field));
          } catch {
            sendResult(`Could not edit the schema for ${message.model}.`);
          } finally {
            pendingFieldEdits.delete(schemaKey);
          }
        },
      );
      panel.onDidDispose(() => {
        panelDisposed = true;
        diskReadId += 1;
        watcher?.dispose();
        visibilitySubscription.dispose();
        messageSubscription.dispose();
        documentSubscription.dispose();
      });

      panel.webview.html = `
        <!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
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

              .canvas-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
              }

              .canvas-toolbar button,
              .field-actions button,
              .sql-panel-header button {
                padding: 4px 10px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 4px;
                background: var(--vscode-button-secondaryBackground, ButtonFace);
                color: var(--vscode-button-secondaryForeground, ButtonText);
                font: inherit;
                cursor: pointer;
              }

              .canvas-workspace {
                display: flex;
                flex: 1;
                min-height: 0;
                gap: 12px;
              }

              .field-editor {
                display: flex;
                flex: 0 0 280px;
                flex-direction: column;
                align-self: flex-start;
                box-sizing: border-box;
                max-height: 100%;
                min-width: 0;
                overflow: auto;
                gap: 14px;
                padding: 14px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 12px;
                background: var(--vscode-editorWidget-background, Canvas);
              }

              .field-editor[hidden] {
                display: none;
              }

              .field-editor h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }

              .field-editor fieldset {
                min-inline-size: 0;
                margin: 0;
                padding: 0;
                border: 0;
              }

              .field-options {
                display: grid;
                grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                gap: 10px;
              }

              .field-options label {
                display: grid;
                gap: 4px;
              }

              .field-option-wide {
                grid-column: 1 / -1;
              }

              .field-options .field-checkbox {
                display: flex;
                align-items: center;
                gap: 6px;
              }

              .field-editor input:not([type="checkbox"]),
              .field-editor select {
                width: 100%;
                box-sizing: border-box;
                min-height: 30px;
                padding: 4px 6px;
                border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, GrayText));
                border-radius: 4px;
                background: var(--vscode-input-background, Field);
                color: var(--vscode-input-foreground, FieldText);
                font: inherit;
              }

              .field-preview {
                display: grid;
                gap: 4px;
                padding: 8px;
                border-radius: 4px;
                background: var(--vscode-editor-background, Canvas);
                color: var(--vscode-editor-foreground, CanvasText);
              }

              .field-preview code {
                overflow-wrap: anywhere;
                font-family: var(--vscode-editor-font-family, monospace);
              }

              #field-error {
                margin: 0;
                color: var(--vscode-errorForeground, CanvasText);
                overflow-wrap: anywhere;
              }

              .field-actions {
                display: flex;
                justify-content: flex-end;
                flex-wrap: wrap;
                gap: 8px;
              }

              #submit-field {
                background: var(--vscode-button-background, ButtonFace);
                color: var(--vscode-button-foreground, ButtonText);
              }

              #submit-field:hover:not(:disabled) {
                background: var(--vscode-button-hoverBackground, ButtonFace);
              }

              .field-actions button:disabled {
                cursor: default;
                opacity: 0.65;
              }

              .canvas-toolbar button[aria-pressed="true"] {
                background: var(--vscode-button-background, ButtonFace);
                color: var(--vscode-button-foreground, ButtonText);
              }

              .sql-panel {
                display: flex;
                flex: 0 0 340px;
                flex-direction: column;
                box-sizing: border-box;
                max-height: 100%;
                min-width: 0;
                overflow: auto;
                gap: 12px;
                padding: 14px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 12px;
                background: var(--vscode-editorWidget-background, Canvas);
              }

              .sql-panel[hidden],
              .sql-panel [hidden] {
                display: none;
              }

              .sql-panel-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
              }

              .sql-panel h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }

              .sql-panel h3 {
                margin: 0;
                font-size: 1em;
                font-weight: 600;
              }

              .sql-panel section {
                display: grid;
                gap: 4px;
              }

              .sql-panel p {
                margin: 0;
                color: var(--vscode-descriptionForeground, CanvasText);
                overflow-wrap: anywhere;
                white-space: pre-wrap;
              }

              .sql-panel p[data-error] {
                color: var(--vscode-errorForeground, CanvasText);
              }

              .sql-panel pre {
                margin: 4px 0 0;
                padding: 8px;
                overflow: auto;
                border-radius: 4px;
                background: var(--vscode-editor-background, Canvas);
                color: var(--vscode-editor-foreground, CanvasText);
                font-family: var(--vscode-editor-font-family, monospace);
                font-size: var(--vscode-editor-font-size, 12px);
              }

              @media (max-width: 650px) {
                .canvas-workspace {
                  flex-direction: column;
                }

                .field-editor,
                .sql-panel {
                  flex: 0 1 auto;
                  align-self: stretch;
                  max-height: 55vh;
                }
              }

              .canvas-viewport {
                flex: 1;
                min-width: 0;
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
              .canvas-toolbar button:focus-visible,
              .sql-panel-header button:focus-visible,
              .field-editor :is(button, input, select):focus-visible,
              .add-field:focus-visible {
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

              .table-card[data-selected] {
                border-color: var(--vscode-focusBorder, Highlight);
                box-shadow: 0 0 0 1px var(--vscode-focusBorder, Highlight);
              }

              .table-card-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
              }

              .table-card h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }

              .add-field {
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                width: 28px;
                height: 28px;
                padding: 0;
                border: 0;
                border-radius: 4px;
                background: transparent;
                color: var(--vscode-icon-foreground, CanvasText);
                cursor: pointer;
              }

              .add-field:hover {
                background: var(--vscode-toolbar-hoverBackground, ButtonFace);
              }

              .add-field svg {
                pointer-events: none;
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
                <div class="canvas-actions">
                  <button id="preview-sql" type="button" aria-pressed="false" aria-controls="sql-panel" title="Show the SQL for the selected table">Preview SQL</button>
                  <button id="reset-layout" type="button">Reset layout</button>
                </div>
              </div>
              <div class="canvas-workspace">
                ${renderFieldEditor()}
                <div class="canvas-viewport" role="region" aria-label="Schema canvas" aria-describedby="canvas-instructions" tabindex="0">
                  <div class="schema-diagram">${diagramMarkup}</div>
                </div>
                <aside id="sql-panel" class="sql-panel" aria-labelledby="sql-panel-title" hidden>
                  <div class="sql-panel-header">
                    <h2 id="sql-panel-title">SQL preview</h2>
                    <button type="button" id="close-sql">Close</button>
                  </div>
                  <p id="sql-status" role="status"></p>
                  <section id="sql-changes-section" hidden>
                    <h3>Pending changes</h3>
                    <p class="sql-note">Since opening Database Canvas</p>
                    <pre><code id="sql-changes"></code></pre>
                  </section>
                  <section id="sql-definition-section" hidden>
                    <h3>Table definition</h3>
                    <pre><code id="sql-definition"></code></pre>
                  </section>
                </aside>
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

function renderFieldEditor() {
  const types = scalarTypes.map((type) => `<option value="${type}">${type}</option>`).join("");
  const modes = fieldModes.map(({ name, label, suffix }) => `
    <option value="${name}" data-suffix="${suffix}" ${name === "optional" ? "selected" : ""}>${label}</option>
  `).join("");
  const defaults = fieldDefaults.map(({ value, label, types, list }) => `
    <option value="${value.replaceAll('"', "&quot;")}" data-types="${types.join(" ")}" data-list="${Boolean(list)}">${label}</option>
  `).join("");

  return `
    <form id="field-editor" class="field-editor" aria-labelledby="field-editor-title" hidden>
      <h2 id="field-editor-title">Add field</h2>
      <fieldset>
        <div class="field-options">
          <label class="field-option-wide">Field name
            <input name="fieldName" placeholder="bio" required pattern="[A-Za-z][A-Za-z0-9_]*" autocomplete="off" spellcheck="false">
          </label>
          <label>Type <select name="scalar">${types}</select></label>
          <label>Mode <select name="mode">${modes}</select></label>
          <label class="field-option-wide">Default
            <select name="defaultValue"><option value="">No default</option>${defaults}</select>
          </label>
          <label class="field-checkbox field-option-wide"><input type="checkbox" name="unique"> Unique</label>
        </div>
      </fieldset>
      <div class="field-preview">
        <span>Prisma preview</span>
        <code id="field-preview-code"></code>
      </div>
      <p id="field-error" role="alert" hidden></p>
      <div class="field-actions">
        <button type="button" id="cancel-field">Cancel</button>
        <button type="submit" id="submit-field">Add field</button>
      </div>
    </form>
  `;
}

function schemaUriKey(uri: vscode.Uri) {
  return process.platform === "win32" && uri.scheme === "file"
    ? uri.fsPath.toLowerCase()
    : uri.toString();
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
        <header class="table-card-header">
          <h2 id="model-${name}">${name}</h2>
          <button class="add-field" type="button" aria-label="Add field to ${name}" title="Add field">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
            </svg>
          </button>
        </header>
        ${fieldRows ? `<dl>${fieldRows}</dl>` : ""}
      </section>
    `;
  }).join("");

  return relationshipLayer + cards;
}

async function insertPrismaField(schemaUri: vscode.Uri, modelName: string, field: { name: string; declaration: string }) {
  const document = await vscode.workspace.openTextDocument(schemaUri);
  const { models } = readPrismaSchema(document.getText());
  const model = models.find(({ name }) => name === modelName);
  if (!model) {
    return `Model ${modelName} is no longer in the schema.`;
  }
  if (model.fields.some(({ name }) => name === field.name)) {
    return `${modelName} already has a field named ${field.name}.`;
  }

  const brace = document.positionAt(model.closingBraceOffset);
  const line = document.lineAt(brace.line);
  const prefix = line.text.slice(0, brace.character);
  const braceIsOnItsOwnLine = prefix.trim() === "";
  const newline = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const lineToInsert = `${braceIsOnItsOwnLine ? prefix : newline}  ${field.declaration}${newline}`;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(schemaUri, braceIsOnItsOwnLine ? line.range.start : brace, lineToInsert);

  if (!(await vscode.workspace.applyEdit(edit))) {
    return `Could not add ${field.name} to ${modelName}.`;
  }
}

// This method is called when your extension is deactivated
export function deactivate() {}
