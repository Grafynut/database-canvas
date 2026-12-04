// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { generateMigrationPreview, sqlForTable } from "./migrationPreview";
import {
  fieldDefaults,
  fieldModes,
  idColumns,
  scalarTypes,
} from "./prismaField";
import { readPrismaSchema } from "./prismaSchema";
import {
  deletePrismaField,
  insertPrismaField,
  insertPrismaModel,
  updatePrismaField,
} from "./schemaEdits";

// This method is called when your extension is activated
// Your ex  tension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {
  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  console.log(
    'Congratulations, your extension "database-canvas" is now active!',
  );
  const pendingSchemaEdits = new Set<string>();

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
      let sqlCache:
        | {
            text: string;
            result: Promise<{ definition: string; baselineDefinition: string; changes: string }>;
          }
        | undefined;
      let baselineDefinition: Promise<string> | undefined;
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
            throw new Error(
              "Trust this workspace before running its Prisma CLI.",
            );
          }
          if (schemaUri.scheme !== "file") {
            throw new Error("Open a local Prisma schema file to preview SQL.");
          }
          if (!baselineDefinition) {
            baselineDefinition = generateMigrationPreview(schemaUri.fsPath, undefined, baseline);
            void baselineDefinition.catch(() => { baselineDefinition = undefined; });
          }
          const [definition, originalDefinition, changes] = await Promise.all([
            text === baseline ? baselineDefinition : generateMigrationPreview(schemaUri.fsPath, undefined, text),
            baselineDefinition,
            text === baseline
              ? ""
              : generateMigrationPreview(schemaUri.fsPath, baseline, text),
          ]);
          return { definition, baselineDefinition: originalDefinition, changes };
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
              const table = readPrismaSchema(text).models.find(
                ({ name }) => name === model,
              );
              if (!table) {
                throw new Error(`${model} is no longer in the schema.`);
              }
              message = {
                type: "tableSql",
                model,
                ...sqlForTable(await loadSchemaSql(text), table, models.find(({ name }) => name === model)),
              };
            } catch (error) {
              const detail =
                error instanceof Error ? error.message : String(error);
              message = {
                type: "tableSql",
                model,
                error: `Could not preview SQL. ${detail}`,
              };
            }
            if (!tableSqlQueued && !panelDisposed && text === currentSchemaText) {
              void panel.webview.postMessage(message);
            }
          } while (tableSqlQueued && !panelDisposed);
        } finally {
          tableSqlRunning = false;
        }
      };
      const publishDiagram = () => {
        void panel.webview.postMessage({
          type: "schemaChanged",
          revision,
          html: diagramMarkup,
        });
      };
      const updateDiagram = (text: string) => {
        if (text === currentSchemaText) {
          return;
        }
        currentSchemaText = text;
        const nextMarkup = renderDiagram(readPrismaSchema(text));
        if (nextMarkup !== diagramMarkup) {
          diagramMarkup = nextMarkup;
          revision += 1;
          publishDiagram();
        } else {
          void panel.webview.postMessage({ type: "tableSqlInvalidated" });
        }
      };
      const documentSubscription = vscode.workspace.onDidChangeTextDocument(
        (event) => {
          if (
            schemaUriKey(event.document.uri) === schemaKey &&
            event.contentChanges.length > 0
          ) {
            diskReadId += 1;
            updateDiagram(event.document.getText());
          }
        },
      );
      const hasUnsavedChanges = () =>
        vscode.workspace.textDocuments.some(
          (openDocument) =>
            schemaUriKey(openDocument.uri) === schemaKey &&
            openDocument.isDirty,
        );
      const watcher =
        schemaUri.scheme === "untitled"
          ? undefined
          : vscode.workspace.createFileSystemWatcher(
              new vscode.RelativePattern(
                vscode.Uri.joinPath(schemaUri, ".."),
                "*",
              ),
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
          if (
            typeof message !== "object" ||
            message === null ||
            !("type" in message)
          ) {
            return;
          }
          if (message.type === "schemaReady") {
            publishDiagram();
            return;
          }
          if (message.type === "copySql") {
            if ("text" in message && typeof message.text === "string") {
              let error: string | undefined;
              try {
                await vscode.env.clipboard.writeText(message.text);
              } catch {
                error = "Could not copy to the clipboard.";
              }
              void panel.webview.postMessage({ type: "sqlCopied", error });
            }
            return;
          }
          if (message.type === "previewTableSql") {
            if ("model" in message && typeof message.model === "string") {
              tableSqlModel = message.model;
              void runTableSql();
            }
            return;
          }
          const model =
            "model" in message && typeof message.model === "string"
              ? message.model
              : undefined;
          const fieldName =
            "fieldName" in message && typeof message.fieldName === "string"
              ? message.fieldName
              : undefined;
          const input = "input" in message ? message.input : undefined;
          let edit: (() => Promise<string | undefined>) | undefined;
          if (message.type === "addField" && model) {
            edit = () => insertPrismaField(schemaUri, model, input);
          } else if (message.type === "editField" && model && fieldName) {
            edit = () => updatePrismaField(schemaUri, model, fieldName, input);
          } else if (message.type === "deleteField" && model && fieldName) {
            edit = () => deletePrismaField(schemaUri, model, fieldName);
          } else if (message.type === "createTable") {
            edit = () => insertPrismaModel(schemaUri, input);
          }
          if (!edit) {
            return;
          }

          const sendResult = (error?: string) => {
            void panel.webview.postMessage({
              type: "editResult",
              kind: message.type,
              error,
            });
          };
          // One schema edit at a time per file, across all open canvases.
          if (pendingSchemaEdits.has(schemaKey)) {
            sendResult("Another change is being saved. Try again in a moment.");
            return;
          }
          pendingSchemaEdits.add(schemaKey);
          try {
            sendResult(await edit());
          } catch {
            sendResult("Could not edit the schema.");
          } finally {
            pendingSchemaEdits.delete(schemaKey);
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
                position: relative;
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
              .table-navigator summary,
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

              .table-navigator summary {
                list-style: none;
              }

              .table-navigator[open] summary {
                background: var(--vscode-button-background, ButtonFace);
                color: var(--vscode-button-foreground, ButtonText);
              }

              .table-navigator-panel {
                position: absolute;
                z-index: 3;
                inset-inline-end: 0;
                inset-block-start: calc(100% + 6px);
                box-sizing: border-box;
                width: min(100%, 280px);
                padding: 8px;
                border: 1px solid var(--vscode-contrastBorder, var(--vscode-panel-border, GrayText));
                border-radius: 8px;
                background: var(--vscode-editorWidget-background, Canvas);
              }

              .table-navigator-panel label {
                display: grid;
                gap: 4px;
                padding: 2px 4px 8px;
              }

              .table-navigator-panel input {
                box-sizing: border-box;
                width: 100%;
                min-height: 30px;
                padding: 4px 6px;
                border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, GrayText));
                border-radius: 4px;
                background: var(--vscode-input-background, Field);
                color: var(--vscode-input-foreground, FieldText);
                font: inherit;
              }

              #table-nav-list {
                max-height: min(260px, 40vh);
                overflow: auto;
                overscroll-behavior: contain;
                margin: 0;
                padding: 2px 4px;
                list-style: none;
              }

              #table-nav-list button {
                display: grid;
                gap: 2px;
                width: 100%;
                min-height: 28px;
                padding: 4px 8px;
                border-color: transparent;
                background: transparent;
                color: inherit;
                text-align: start;
                overflow-wrap: anywhere;
              }

              .table-nav-database-name {
                font-family: var(--vscode-editor-font-family, monospace);
                font-size: 0.85em;
              }

              #table-nav-list button:hover {
                background: var(--vscode-list-hoverBackground, ButtonFace);
              }

              #table-nav-list button[aria-current="true"] {
                background: var(--vscode-list-activeSelectionBackground, Highlight);
                color: var(--vscode-list-activeSelectionForeground, HighlightText);
              }

              #table-nav-empty {
                padding: 8px 4px;
              }

              .canvas-workspace {
                display: flex;
                flex: 1;
                min-height: 0;
                gap: 12px;
              }

              .side-editor {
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

              .side-editor[hidden] {
                display: none;
              }

              .side-editor h2 {
                margin: 0;
                font-size: 1.15em;
                overflow-wrap: anywhere;
              }

              .side-editor fieldset {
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

              .side-editor input:not([type="checkbox"]),
              .side-editor select {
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

              .field-preview pre {
                margin: 0;
                white-space: pre-wrap;
              }

              .editor-note {
                margin: 0;
                padding-left: 8px;
                border-left: 2px solid var(--vscode-editorWarning-foreground, GrayText);
                overflow-wrap: anywhere;
              }

              .editor-error {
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

              .field-actions .primary {
                background: var(--vscode-button-background, ButtonFace);
                color: var(--vscode-button-foreground, ButtonText);
              }

              .field-actions .primary:hover:not(:disabled) {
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

              .sql-section-header {
                display: flex;
                align-items: center;
                gap: 8px;
              }

              .sql-section-header h3 {
                flex: 1;
              }

              .copy-sql-status {
                color: var(--vscode-descriptionForeground, CanvasText);
              }

              .copy-sql {
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                width: 26px;
                height: 26px;
                padding: 0;
                border: 0;
                border-radius: 4px;
                background: transparent;
                color: var(--vscode-icon-foreground, CanvasText);
                cursor: pointer;
              }

              .copy-sql:hover:not(:disabled) {
                background: var(--vscode-toolbar-hoverBackground, ButtonFace);
              }

              .copy-sql:disabled {
                cursor: default;
                opacity: 0.5;
              }

              .copy-sql svg {
                pointer-events: none;
              }

              .copy-sql .icon-check,
              .copy-sql[data-copied] .icon-copy {
                display: none;
              }

              .copy-sql[data-copied] .icon-check {
                display: block;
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

                .side-editor,
                .sql-panel {
                  flex: 0 1 auto;
                  align-self: stretch;
                  max-height: 55vh;
                }
              }

              .canvas-viewport {
                position: relative;
                flex: 1;
                min-width: 0;
                min-height: 0;
                overflow: clip;
                padding: 12px 12px 12px 64px;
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
              .table-navigator :is(summary, input):focus-visible,
              .sql-panel-header button:focus-visible,
              .copy-sql:focus-visible,
              .side-editor :is(button, input, select):focus-visible,
              .table-card button:focus-visible,
              .floating-tools button:focus-visible {
                outline: 2px solid var(--vscode-focusBorder, Highlight);
                outline-offset: 2px;
              }

              .schema-diagram {
                position: relative;
                transform-origin: 0 0;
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

              /* Lines touching the selected table stand out; the rest step back. */
              .relationship-layer path[data-highlighted] {
                stroke: var(--vscode-focusBorder, Highlight);
                stroke-width: 2.5;
              }

              .schema-diagram[data-has-selection] .relationship-layer path[data-source]:not([data-highlighted]) {
                opacity: 0.35;
              }

              .relationship-arrow-active path {
                fill: var(--vscode-focusBorder, Highlight);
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

              .field-row-actions button {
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

              .field-row-actions button:hover {
                background: var(--vscode-toolbar-hoverBackground, ButtonFace);
              }

              .table-card svg,
              .floating-tools svg {
                flex: 0 0 auto;
                pointer-events: none;
              }

              .table-card dl {
                margin: 8px 0 0;
              }

              .table-card dl > div {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 4px 12px;
                min-height: 24px;
                padding: 4px 0 4px 8px;
                border-left: 2px solid transparent;
                border-top: 1px solid var(--vscode-panel-border, GrayText);
                overflow-wrap: anywhere;
              }

              .table-card dt,
              .table-card dd {
                margin: 0;
                font-family: var(--vscode-editor-font-family, monospace);
              }

              .table-card dd {
                display: flex;
                align-items: center;
                gap: 6px;
              }

              /* Row actions stay out of the way until the row is pointed at or focused. */
              .field-row-actions {
                display: flex;
                gap: 2px;
                margin-right: -4px;
              }

              .field-row-actions button,
              .field-lock {
                width: 22px;
                height: 22px;
              }

              .field-row:not(:hover, :focus-within, [data-editing]) .field-row-actions button {
                opacity: 0;
              }

              @media (hover: none) {
                .field-row .field-row-actions button {
                  opacity: 1;
                }
              }

              .field-lock {
                display: grid;
                place-items: center;
                margin-right: -4px;
                color: var(--vscode-descriptionForeground, GrayText);
                opacity: 0.7;
              }

              .field-row[data-editing] {
                border-left-color: var(--vscode-focusBorder, Highlight);
                background: var(--vscode-list-inactiveSelectionBackground, transparent);
              }

              .field-row[data-confirming] {
                border-left-color: var(--vscode-errorForeground, CanvasText);
              }

              .field-confirm {
                display: flex;
                align-items: center;
                gap: 6px;
                font-family: var(--vscode-font-family, system-ui);
              }

              .field-row[data-confirming] :is(.field-type, .field-row-actions, .field-lock) {
                display: none;
              }

              .field-confirm-text {
                color: var(--vscode-errorForeground, CanvasText);
              }

              .field-confirm button {
                padding: 2px 8px;
                border: 1px solid var(--vscode-panel-border, GrayText);
                border-radius: 4px;
                background: var(--vscode-button-secondaryBackground, ButtonFace);
                color: var(--vscode-button-secondaryForeground, ButtonText);
                font: inherit;
                cursor: pointer;
              }

              .field-confirm .danger {
                border-color: var(--vscode-errorForeground, CanvasText);
                background: transparent;
                color: var(--vscode-errorForeground, CanvasText);
              }

              .field-confirm .danger:hover:not(:disabled) {
                background: var(--vscode-inputValidation-errorBackground, transparent);
              }

              /* Panels floating over the canvas; they stay put while the canvas pans and zooms. */
              .floating-tools {
                position: absolute;
                z-index: 2;
                display: flex;
                gap: 4px;
                padding: 4px;
                border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, GrayText));
                border-radius: 10px;
                background: var(--vscode-editorWidget-background, Canvas);
                box-shadow: 0 2px 8px var(--vscode-widget-shadow, transparent);
              }

              /* Editing tools: left edge, vertically centered. */
              .canvas-tools {
                top: 50%;
                left: 12px;
                flex-direction: column;
                transform: translateY(-50%);
              }

              /* View tools: top right corner. */
              .zoom-tools {
                top: 12px;
                right: 12px;
                align-items: stretch;
              }

              .floating-tools button {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                padding: 0;
                border: 0;
                border-radius: 6px;
                background: transparent;
                color: var(--vscode-icon-foreground, CanvasText);
                cursor: pointer;
              }

              .floating-tools-divider {
                width: 1px;
                margin: 4px 2px;
                background: var(--vscode-panel-border, GrayText);
              }

              .floating-tools .zoom-reset-button {
                width: 48px;
                font: inherit;
                font-size: 0.8em;
                font-variant-numeric: tabular-nums;
              }

              .floating-tools button:disabled {
                cursor: default;
                opacity: 0.4;
              }

              .floating-tools button[hidden] {
                display: none;
              }

              .floating-tools button:hover:not(:disabled) {
                background: var(--vscode-toolbar-hoverBackground, ButtonFace);
              }

              /* The tool whose form is open. */
              .floating-tools button[aria-expanded="true"],
              .floating-tools button[aria-expanded="true"]:hover {
                background: var(--vscode-button-background, ButtonFace);
                color: var(--vscode-button-foreground, ButtonText);
              }

              /* Add column arrives with the table selection that enables it. */
              .add-column-button:not([hidden]) {
                animation: tool-arrive 140ms ease-out;
              }

              @keyframes tool-arrive {
                from {
                  opacity: 0;
                  transform: scale(0.8);
                }
              }

              @media (prefers-reduced-motion: reduce) {
                .add-column-button:not([hidden]) {
                  animation: none;
                }
              }

              .empty-schema {
                grid-column: 1 / -1;
                margin: 0;
                color: var(--vscode-descriptionForeground, GrayText);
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
                  <details id="table-navigator" class="table-navigator">
                    <summary>Find table</summary>
                    <div class="table-navigator-panel">
                      <label>Search tables
                        <input id="table-nav-search" type="search" aria-controls="table-nav-list" autocomplete="off" spellcheck="false">
                      </label>
                      <ul id="table-nav-list" aria-label="Tables"></ul>
                      <p id="table-nav-empty" role="status" hidden></p>
                    </div>
                  </details>
                </div>
              </div>
              <div class="canvas-workspace">
                ${renderFieldEditor()}
                ${renderTableEditor()}
                <div class="canvas-viewport" role="region" aria-label="Schema canvas" aria-describedby="canvas-instructions" tabindex="0">
                  <div class="schema-diagram">${diagramMarkup}</div>
                  <div class="floating-tools canvas-tools" role="toolbar" aria-label="Canvas tools" aria-orientation="vertical">
                    <button class="new-table-button" type="button" aria-label="New table" aria-expanded="false" aria-controls="table-editor" title="New table">${icon("newTable")}</button>
                    <button class="add-column-button" type="button" aria-label="Add column" aria-expanded="false" aria-controls="field-editor" title="Add column" hidden>${icon("addColumn")}</button>
                  </div>
                  <div class="floating-tools zoom-tools" role="toolbar" aria-label="View">
                    <button class="zoom-out-button" type="button" aria-label="Zoom out" title="Zoom out (Ctrl+scroll)">${icon("zoomOut")}</button>
                    <button class="zoom-reset-button" type="button" aria-label="Reset zoom to 100%" title="Reset zoom to 100%">100%</button>
                    <button class="zoom-in-button" type="button" aria-label="Zoom in" title="Zoom in (Ctrl+scroll)">${icon("zoomIn")}</button>
                    <span class="floating-tools-divider" role="separator" aria-orientation="vertical"></span>
                    <button id="reset-layout" type="button" aria-label="Reset layout" title="Reset layout: card positions, pan, and zoom">${icon("resetLayout")}</button>
                  </div>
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
                    <div class="sql-section-header">
                      <h3>Table definition</h3>
                      <span id="copy-sql-status" class="copy-sql-status" role="status"></span>
                      <button type="button" id="copy-sql" class="copy-sql" aria-label="Copy table definition" title="Copy table definition">
                        <svg class="icon-copy" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                          <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2" />
                          <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1" fill="none" stroke="currentColor" stroke-width="1.2" />
                        </svg>
                        <svg class="icon-check" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                          <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                      </button>
                    </div>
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

const icons = {
  newTable: '<path d="M2 3h9v8H2z M2 6h9 M5.5 6v5 M12.5 9.5v5 M10 12h5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />',
  zoomIn: '<path d="M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.3 10.3L14 14 M7 5v4 M5 7h4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />',
  zoomOut: '<path d="M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.3 10.3L14 14 M5 7h4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />',
  resetLayout: '<path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2 M4.5 2.5v2.5H7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />',
  addColumn: '<path d="M2 4h8 M2 7.5h8 M2 11h5 M12.5 9v5.5 M9.75 11.75h5.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />',
  edit: '<path d="M10.5 2.5l3 3L6 13H3v-3z M9 4l3 3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />',
  delete:
    '<path d="M2.5 4.5h11 M6 4.5V3h4v1.5 M4 4.5l.7 9h6.6l.7-9 M6.8 7v4.5 M9.2 7v4.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />',
  lock: '<path d="M4.5 7.5h7v6h-7z M6 7.5V5.5a2 2 0 0 1 4 0v2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />',
};

function icon(name: keyof typeof icons) {
  return `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${icons[name]}</svg>`;
}

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderFieldEditor() {
  const types = scalarTypes
    .map((type) => `<option value="${type}">${type}</option>`)
    .join("");
  const modes = fieldModes
    .map(
      ({ name, label, suffix }) => `
    <option value="${name}" data-suffix="${suffix}" ${name === "optional" ? "selected" : ""}>${label}</option>
  `,
    )
    .join("");
  const defaults = fieldDefaults
    .map(
      ({ value, label, types, list }) => `
    <option value="${escapeHtml(value)}" data-types="${types.join(" ")}" data-list="${Boolean(list)}">${label}</option>
  `,
    )
    .join("");

  return `
    <form id="field-editor" class="side-editor" aria-labelledby="field-editor-title" hidden>
      <h2 id="field-editor-title">Add column</h2>
      <fieldset>
        <div class="field-options">
          <label class="field-option-wide">Column name
            <input name="fieldName" placeholder="bio" required pattern="[A-Za-z][A-Za-z0-9_]*" autocomplete="off" spellcheck="false">
          </label>
          <label>Type <select name="scalar">${types}</select></label>
          <label>Mode <select name="mode">${modes}</select></label>
          <label class="field-option-wide">Default
            <select name="defaultValue">
              <option value="">No default</option>
              <option data-keep hidden disabled></option>
              ${defaults}
            </select>
          </label>
          <label class="field-checkbox field-option-wide"><input type="checkbox" name="unique"> Unique</label>
        </div>
      </fieldset>
      <p id="rename-warning" class="editor-note" hidden></p>
      <div class="field-preview">
        <span>Prisma preview</span>
        <code id="field-preview-code"></code>
      </div>
      <p id="field-error" class="editor-error" role="alert" hidden></p>
      <div class="field-actions">
        <button type="button" class="cancel-editor">Cancel</button>
        <button type="submit" class="primary">Add column</button>
      </div>
    </form>
  `;
}

function renderTableEditor() {
  const ids = idColumns
    .map(
      ({ value, label, declaration }) => `
    <option value="${value}" data-declaration="${escapeHtml(declaration)}">${label}</option>
  `,
    )
    .join("");

  return `
    <form id="table-editor" class="side-editor" aria-labelledby="table-editor-title" hidden>
      <h2 id="table-editor-title">New table</h2>
      <fieldset>
        <div class="field-options">
          <label class="field-option-wide">Table name
            <input name="tableName" placeholder="Order" required pattern="[A-Za-z][A-Za-z0-9_]*" autocomplete="off" spellcheck="false">
          </label>
          <label class="field-option-wide">ID column <select name="idColumn">${ids}</select></label>
        </div>
      </fieldset>
      <div class="field-preview">
        <span>Prisma preview</span>
        <pre><code id="table-preview-code"></code></pre>
      </div>
      <p id="table-error" class="editor-error" role="alert" hidden></p>
      <div class="field-actions">
        <button type="button" class="cancel-editor">Cancel</button>
        <button type="submit" class="primary">Create table</button>
      </div>
    </form>
  `;
}

function schemaUriKey(uri: vscode.Uri) {
  return process.platform === "win32" && uri.scheme === "file"
    ? uri.fsPath.toLowerCase()
    : uri.toString();
}

function renderFieldRow(
  field: ReturnType<
    typeof readPrismaSchema
  >["models"][number]["fields"][number],
) {
  const { name, type, attributes, lock } = field;
  const baseType = type.replace(/(?:\?|\[\])$/, "");
  const mode = type.endsWith("?")
    ? "optional"
    : type.endsWith("[]")
      ? "list"
      : "required";
  const defaultAttribute = attributes.find(
    (attribute) => attribute.name === "default",
  );
  const uniqueAttribute = attributes.find(
    (attribute) => attribute.name === "unique",
  );
  const kept = attributes
    .filter(
      (attribute) =>
        attribute !== defaultAttribute && attribute !== uniqueAttribute,
    )
    .map(({ text }) => text)
    .join(" ");
  const label = escapeHtml(name);

  const actions = [
    lock && !lock.edit
      ? ""
      : `
      <button class="edit-field" type="button" aria-label="Edit ${label}" title="Edit column">${icon("edit")}</button>`,
    lock && !lock.delete
      ? ""
      : `
      <button class="delete-field" type="button" aria-label="Delete ${label}" title="Delete column">${icon("delete")}</button>`,
  ].join("");
  const trailing = actions
    ? `<span class="field-row-actions">${actions}</span>`
    : `<span class="field-lock" role="img" aria-label="${escapeHtml(lock?.reason ?? "")}">${icon("lock")}</span>`;

  return `
    <div class="field-row" data-field="${label}" data-scalar="${escapeHtml(baseType)}" data-mode="${mode}"
      data-default="${escapeHtml(defaultAttribute?.args?.trim() ?? "")}" data-unique="${Boolean(uniqueAttribute)}"
      data-kept="${escapeHtml(kept)}" ${lock ? `title="${escapeHtml(lock.reason)}"` : ""}>
      <dt>${label}</dt>
      <dd><span class="field-type">${escapeHtml(type)}</span>${trailing}</dd>
    </div>
  `;
}

function renderDiagram({
  models,
  relationships,
}: ReturnType<typeof readPrismaSchema>) {
  if (models.length === 0) {
    return `<p class="empty-schema">No tables yet. Use New table on the left to create the first one.</p>`;
  }

  const modelNames = new Set(models.map(({ name }) => name));
  const relationshipPaths = relationships
    .filter(({ targetModel }) => modelNames.has(targetModel))
    .map(
      ({ sourceModel, targetModel, sourceFields, targetFields }) => `
      <path data-source="${sourceModel}" data-target="${targetModel}" marker-end="url(#relationship-arrow)">
        <title>${sourceModel} (${sourceFields.join(", ")}) to ${targetModel} (${targetFields.join(", ")})</title>
      </path>
    `,
    )
    .join("");
  const relationshipLayer = relationshipPaths
    ? `
    <svg class="relationship-layer" aria-label="Model relationships">
      <defs>
        <marker id="relationship-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M 0 0 L 8 4 L 0 8 Z" fill="currentColor"></path>
        </marker>
        <marker id="relationship-arrow-active" class="relationship-arrow-active" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M 0 0 L 10 5 L 0 10 Z" fill="currentColor"></path>
        </marker>
      </defs>
      ${relationshipPaths}
    </svg>
  `
    : "";

  const cards = models
    .map(({ name, tableName, schemaName, fields }) => {
      const fieldRows = fields.map(renderFieldRow).join("");
      return `
      <section class="table-card" data-model="${name}" data-table-name="${escapeHtml(tableName)}" data-schema-name="${escapeHtml(schemaName)}" aria-labelledby="model-${name}" tabindex="0">
        <header class="table-card-header">
          <h2 id="model-${name}">${name}</h2>
        </header>
        ${fieldRows ? `<dl>${fieldRows}</dl>` : ""}
      </section>
    `;
    })
    .join("");

  return relationshipLayer + cards;
}

// This method is called when your extension is deactivated
export function deactivate() {}
