import * as vscode from "vscode";
import { buildEnumDefinition, buildEnumValue, buildFieldDefinition, buildModelDefinition, buildModelName } from "./prismaField";
import { buildBlockAttribute, buildRelation, findRelationParts } from "./prismaRelation";
import { readPrismaSchema } from "./prismaSchema";

type Schema = ReturnType<typeof readPrismaSchema>;
type Model = Schema["models"][number];

// Every edit re-reads the document, so it applies to the schema as it is now, and goes
// through WorkspaceEdit, so VS Code Undo reverts it in the text editor and the canvas.

async function openSchema(schemaUri: vscode.Uri) {
  const document = await vscode.workspace.openTextDocument(schemaUri);
  return { document, schema: readPrismaSchema(document.getText()) };
}

function newlineOf(document: vscode.TextDocument) {
  return document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
}

function enumOptions(schema: Schema) {
  return schema.enumDefinitions.map(({ name, values }) => ({ name, values: values.map((value) => value.name) }));
}

async function apply(edit: vscode.WorkspaceEdit, failure: string) {
  return (await vscode.workspace.applyEdit(edit)) ? undefined : failure;
}

// Adds lines to a model body. Columns go above any @@ lines (and the blank line before them);
// @@ lines go at the end, separated from the columns by a blank line.
function insertLines(
  edit: vscode.WorkspaceEdit,
  document: vscode.TextDocument,
  model: Model,
  lines: string[],
  kind: "field" | "block",
) {
  const newline = newlineOf(document);
  const firstBlock = model.blockAttributes[0];
  if (kind === "field" && firstBlock) {
    let line = document.positionAt(firstBlock.lineStart).line;
    while (line > 0 && document.lineAt(line - 1).isEmptyOrWhitespace) {
      line -= 1;
    }
    edit.insert(document.uri, new vscode.Position(line, 0), lines.map((text) => `  ${text}${newline}`).join(""));
    return;
  }

  const body = kind === "block" && !firstBlock && model.fields.length > 0 ? ["", ...lines] : lines;
  const brace = document.positionAt(model.closingBraceOffset);
  const braceLine = document.lineAt(brace.line);
  const prefix = braceLine.text.slice(0, brace.character);
  if (prefix.trim() === "") {
    edit.insert(document.uri, braceLine.range.start, body.map((text) => text ? `${prefix}  ${text}${newline}` : newline).join(""));
  } else {
    edit.insert(document.uri, brace, `${newline}${body.map((text) => text ? `  ${text}` : "").join(newline)}${newline}`);
  }
}

function deleteLine(edit: vscode.WorkspaceEdit, document: vscode.TextDocument, offset: number) {
  edit.delete(document.uri, document.lineAt(document.positionAt(offset).line).rangeIncludingLineBreak);
}

function appendBlock(edit: vscode.WorkspaceEdit, document: vscode.TextDocument, lines: string[]) {
  const text = document.getText();
  const newline = newlineOf(document);
  const trailingBreaks = text.match(/(?:\r?\n)*$/)![0].split("\n").length - 1;
  const separator = text.trim() === "" ? "" : newline.repeat(Math.max(0, 2 - trailingBreaks));
  edit.insert(document.uri, document.positionAt(text.length), `${separator}${lines.join(newline)}${newline}`);
}

function nameTaken(schema: Schema, name: string, except?: string) {
  return [...schema.models.map((model) => model.name), ...schema.enums]
    .find((other) => other !== except && other.toLowerCase() === name.toLowerCase());
}

export async function insertPrismaField(schemaUri: vscode.Uri, modelName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const field = buildFieldDefinition(input, { enums: enumOptions(schema) });
  if ("error" in field) {
    return field.error;
  }
  const model = schema.models.find(({ name }) => name === modelName);
  if (!model) {
    return `${modelName} is no longer in the schema.`;
  }
  if (model.fields.some(({ name }) => name === field.name)) {
    return `${modelName} already has a column named ${field.name}.`;
  }

  const edit = new vscode.WorkspaceEdit();
  insertLines(edit, document, model, [field.declaration], "field");
  return apply(edit, `Could not add ${field.name} to ${modelName}.`);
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
    enums: enumOptions(schema),
    renamedFrom: fieldName,
    keepDatabaseName: (input as Record<string, unknown> | undefined)?.keepDatabaseName === true,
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
  // A relation field never goes alone: the other side and the foreign key go with it.
  if (schema.models.some(({ name }) => name === field.type.replace(/(?:\?|\[\])$/, ""))) {
    return deletePrismaRelation(schemaUri, modelName, fieldName);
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

  const edit = new vscode.WorkspaceEdit();
  appendBlock(edit, document, model.lines);
  return apply(edit, `Could not create ${model.name}.`);
}

export async function renamePrismaModel(schemaUri: vscode.Uri, modelName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const model = schema.models.find(({ name }) => name === modelName);
  if (!model) {
    return `${modelName} is no longer in the schema.`;
  }
  const next = buildModelName(input, { taken: [...schema.models.map(({ name }) => name), ...schema.enums], current: modelName });
  if ("error" in next) {
    return next.error;
  }

  const range = (start: number) => new vscode.Range(document.positionAt(start), document.positionAt(start + modelName.length));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(schemaUri, range(model.nameStart), next.name);
  // Every relation field typed with the old name follows the rename.
  for (const other of schema.models) {
    for (const field of other.fields) {
      if (field.type.replace(/(?:\?|\[\])$/, "") === modelName) {
        edit.replace(schemaUri, range(field.typeStart), next.name);
      }
    }
  }
  const keepDatabaseName = (input as Record<string, unknown> | undefined)?.keepDatabaseName === true;
  if (keepDatabaseName && !model.blockAttributes.some(({ kind }) => kind === "map")) {
    insertLines(edit, document, model, [`@@map(${JSON.stringify(modelName)})`], "block");
  }
  return apply(edit, `Could not rename ${modelName}.`);
}

export async function createPrismaRelation(schemaUri: vscode.Uri, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const relation = buildRelation(schema, input);
  if ("error" in relation) {
    return relation.error;
  }
  const edit = new vscode.WorkspaceEdit();
  for (const { model, lines } of relation.inserts) {
    insertLines(edit, document, schema.models.find(({ name }) => name === model)!, lines, "field");
  }
  return apply(edit, "Could not create the relation.");
}

export async function deletePrismaRelation(schemaUri: vscode.Uri, modelName: string, fieldName: string) {
  const { document, schema } = await openSchema(schemaUri);
  const relation = findRelationParts(schema, modelName, fieldName);
  if ("error" in relation) {
    return relation.error;
  }
  const edit = new vscode.WorkspaceEdit();
  for (const part of relation.parts) {
    const field = schema.models.find(({ name }) => name === part.model)!.fields.find(({ name }) => name === part.field)!;
    deleteLine(edit, document, field.start);
  }
  return apply(edit, "Could not delete the relation.");
}

export async function createPrismaEnum(schemaUri: vscode.Uri, input: unknown) {
  const definition = buildEnumDefinition(input);
  if ("error" in definition) {
    return definition.error;
  }
  const { document, schema } = await openSchema(schemaUri);
  const taken = nameTaken(schema, definition.name);
  if (taken) {
    return `${taken} already exists in the schema.`;
  }
  const edit = new vscode.WorkspaceEdit();
  appendBlock(edit, document, definition.lines);
  return apply(edit, `Could not create ${definition.name}.`);
}

function findEnum(schema: Schema, enumName: string) {
  return schema.enumDefinitions.find(({ name }) => name === enumName);
}

export async function addPrismaEnumValue(schemaUri: vscode.Uri, enumName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const definition = findEnum(schema, enumName);
  if (!definition) {
    return `${enumName} is no longer in the schema.`;
  }
  const value = buildEnumValue(input, { existing: definition.values.map(({ name }) => name) });
  if ("error" in value) {
    return value.error;
  }
  const edit = new vscode.WorkspaceEdit();
  const last = definition.values.at(-1);
  if (last) {
    const line = document.lineAt(document.positionAt(last.end).line);
    const indent = line.text.slice(0, line.firstNonWhitespaceCharacterIndex);
    edit.insert(schemaUri, line.range.end, `${newlineOf(document)}${indent}${value.declaration}`);
  } else {
    const brace = document.positionAt(definition.closingBraceOffset);
    edit.insert(schemaUri, brace, `${newlineOf(document)}  ${value.declaration}${newlineOf(document)}`);
  }
  return apply(edit, `Could not add ${value.name}.`);
}

export async function renamePrismaEnumValue(schemaUri: vscode.Uri, enumName: string, valueName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const definition = findEnum(schema, enumName);
  const current = definition?.values.find(({ name }) => name === valueName);
  if (!definition || !current) {
    return `${enumName}.${valueName} is no longer in the schema.`;
  }
  const value = buildEnumValue(input, {
    existing: definition.values.map(({ name }) => name),
    renamedFrom: valueName,
    keepDatabaseName: (input as Record<string, unknown> | undefined)?.keepDatabaseName === true,
    keptAttributes: current.attributes,
  });
  if ("error" in value) {
    return value.error;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(schemaUri, new vscode.Range(document.positionAt(current.start), document.positionAt(current.end)), value.declaration);
  // Defaults name the value, so they follow the rename.
  const text = document.getText();
  for (const model of schema.models) {
    for (const field of model.fields) {
      if (field.type.replace(/(?:\?|\[\])$/, "") !== enumName) {
        continue;
      }
      const declaration = text.slice(field.start, field.end);
      const updated = declaration.replace(new RegExp(`@default\\(\\s*${valueName}\\s*\\)`), `@default(${value.name})`);
      if (updated !== declaration) {
        edit.replace(schemaUri, new vscode.Range(document.positionAt(field.start), document.positionAt(field.end)), updated);
      }
    }
  }
  return apply(edit, `Could not rename ${valueName}.`);
}

export async function deletePrismaEnumValue(schemaUri: vscode.Uri, enumName: string, valueName: string) {
  const { document, schema } = await openSchema(schemaUri);
  const definition = findEnum(schema, enumName);
  const current = definition?.values.find(({ name }) => name === valueName);
  if (!definition || !current) {
    return `${enumName}.${valueName} is no longer in the schema.`;
  }
  if (definition.values.length === 1) {
    return `${valueName} is the only value of ${enumName}. Add another value first.`;
  }
  if (definition.defaultValues.has(valueName)) {
    return `${valueName} is used as a column default. Change that default first.`;
  }
  const edit = new vscode.WorkspaceEdit();
  deleteLine(edit, document, current.start);
  return apply(edit, `Could not delete ${valueName}.`);
}

export async function addPrismaBlockAttribute(schemaUri: vscode.Uri, modelName: string, input: unknown) {
  const { document, schema } = await openSchema(schemaUri);
  const attribute = buildBlockAttribute(schema, modelName, input);
  if ("error" in attribute) {
    return attribute.error;
  }
  const edit = new vscode.WorkspaceEdit();
  insertLines(edit, document, schema.models.find(({ name }) => name === modelName)!, [attribute.line], "block");
  return apply(edit, "Could not add the index.");
}

export async function deletePrismaBlockAttribute(schemaUri: vscode.Uri, modelName: string, text: string) {
  const { document, schema } = await openSchema(schemaUri);
  const model = schema.models.find(({ name }) => name === modelName);
  const attribute = model?.blockAttributes.find((candidate) => candidate.text === text);
  if (!model || !attribute) {
    return `${text} is no longer on ${modelName}.`;
  }
  if (attribute.kind === "id") {
    return "The primary key can only be changed in the schema file.";
  }
  if (attribute.kind === "unique" && model.requiredIdentifiers.length === 1 &&
    model.requiredIdentifiers[0].join() === attribute.fields.join()) {
    return `This is ${modelName}'s only required unique identifier. Add another before deleting it.`;
  }
  const edit = new vscode.WorkspaceEdit();
  deleteLine(edit, document, attribute.start);
  return apply(edit, "Could not delete the index.");
}
