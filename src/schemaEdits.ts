import * as vscode from "vscode";
import { buildFieldDefinition, buildModelDefinition } from "./prismaField";
import { readPrismaSchema } from "./prismaSchema";

// Every edit re-reads the document, so it applies to the schema as it is now, and goes
// through WorkspaceEdit, so VS Code Undo reverts it in the text editor and the canvas.

async function openSchema(schemaUri: vscode.Uri) {
  const document = await vscode.workspace.openTextDocument(schemaUri);
  return { document, schema: readPrismaSchema(document.getText()) };
}

function newlineOf(document: vscode.TextDocument) {
  return document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
}

export async function insertPrismaField(schemaUri: vscode.Uri, modelName: string, input: unknown) {
  const field = buildFieldDefinition(input);
  if ("error" in field) {
    return field.error;
  }
  const { document, schema } = await openSchema(schemaUri);
  const model = schema.models.find(({ name }) => name === modelName);
  if (!model) {
    return `${modelName} is no longer in the schema.`;
  }
  if (model.fields.some(({ name }) => name === field.name)) {
    return `${modelName} already has a column named ${field.name}.`;
  }

  const brace = document.positionAt(model.closingBraceOffset);
  const line = document.lineAt(brace.line);
  const prefix = line.text.slice(0, brace.character);
  const braceIsOnItsOwnLine = prefix.trim() === "";
  const newline = newlineOf(document);
  const lineToInsert = `${braceIsOnItsOwnLine ? prefix : newline}  ${field.declaration}${newline}`;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(schemaUri, braceIsOnItsOwnLine ? line.range.start : brace, lineToInsert);

  if (!(await vscode.workspace.applyEdit(edit))) {
    return `Could not add ${field.name} to ${modelName}.`;
  }
}

export async function updatePrismaField(schemaUri: vscode.Uri, modelName: string, fieldName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const model = schema.models.find(({ name }) => name === modelName);
  const field = model?.fields.find(({ name }) => name === fieldName);
  if (!model || !field) {
    return `${modelName}.${fieldName} is no longer in the schema.`;
  }
  if (field.lock && !field.lock.edit) {
    return field.lock.reason;
  }

  const currentDefault = field.attributes.find(({ name }) => name === "default");
  const currentUnique = field.attributes.find(({ name }) => name === "unique");
  const next = buildFieldDefinition(input, {
    currentType: field.type,
    currentDefault: currentDefault?.args?.trim(),
    uniqueText: currentUnique?.text,
    keepRequiredUnique: field.lock?.keepRequiredUnique,
    keptAttributes: field.attributes
      .filter((attribute) => attribute !== currentDefault && attribute !== currentUnique),
  });
  if ("error" in next) {
    return next.error;
  }
  if (next.name !== fieldName && model.fields.some(({ name }) => name === next.name)) {
    return `${modelName} already has a column named ${next.name}.`;
  }

  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    schemaUri,
    new vscode.Range(document.positionAt(field.start), document.positionAt(field.end)),
    next.declaration,
  );
  if (!(await vscode.workspace.applyEdit(edit))) {
    return `Could not save ${fieldName}.`;
  }
}

export async function deletePrismaField(schemaUri: vscode.Uri, modelName: string, fieldName: string) {
  const { document, schema } = await openSchema(schemaUri);
  const field = schema.models
    .find(({ name }) => name === modelName)?.fields
    .find(({ name }) => name === fieldName);
  if (!field) {
    return `${modelName}.${fieldName} is no longer in the schema.`;
  }
  if (field.lock && !field.lock.delete) {
    return field.lock.reason;
  }

  const edit = new vscode.WorkspaceEdit();
  edit.delete(schemaUri, document.lineAt(document.positionAt(field.start).line).rangeIncludingLineBreak);
  if (!(await vscode.workspace.applyEdit(edit))) {
    return `Could not delete ${fieldName}.`;
  }
}

export async function insertPrismaModel(schemaUri: vscode.Uri, input: unknown) {
  const model = buildModelDefinition(input);
  if ("error" in model) {
    return model.error;
  }
  const { document, schema } = await openSchema(schemaUri);
  // PostgreSQL folds unquoted names, so names that differ only in case would be confusing.
  const taken = [...schema.models.map(({ name }) => name), ...schema.enums]
    .find((name) => name.toLowerCase() === model.name.toLowerCase());
  if (taken) {
    return `${taken} already exists in the schema.`;
  }

  const text = document.getText();
  const newline = newlineOf(document);
  const trailingBreaks = text.match(/(?:\r?\n)*$/)![0].split("\n").length - 1;
  const separator = text.trim() === "" ? "" : newline.repeat(Math.max(0, 2 - trailingBreaks));
  const edit = new vscode.WorkspaceEdit();
  edit.insert(schemaUri, document.positionAt(text.length), `${separator}${model.lines.join(newline)}${newline}`);
  if (!(await vscode.workspace.applyEdit(edit))) {
    return `Could not create ${model.name}.`;
  }
}
