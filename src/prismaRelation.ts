import { readPrismaSchema } from "./prismaSchema";

type Schema = ReturnType<typeof readPrismaSchema>;
type Model = Schema["models"][number];

export const relationKinds = ["manyToOne", "oneToOne", "manyToMany"] as const;
export const onDeleteActions = ["", "Cascade", "Restrict", "SetNull", "NoAction"];

const identifierPattern = /^[A-Za-z][A-Za-z0-9_]*$/;
const baseType = (type: string) => type.replace(/(?:\?|\[\])$/, "");

export type RelationInsert = { model: string; lines: string[] };

// Builds the lines that create a relation between two models. Both sides are always written,
// because Prisma requires a back-relation field on the other model.
export function buildRelation(schema: Schema, input: unknown): { inserts: RelationInsert[] } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Choose the tables to connect." };
  }
  const { kind, source, target, fieldName, foreignKey, backName, required, onDelete } = input as Record<string, unknown>;
  const sourceModel = schema.models.find(({ name }) => name === source);
  const targetModel = schema.models.find(({ name }) => name === target);
  if (!sourceModel || !targetModel) {
    return { error: "Choose a table to connect to." };
  }
  if (!relationKinds.includes(kind as typeof relationKinds[number])) {
    return { error: "Choose a relation type." };
  }
  const manyToMany = kind === "manyToMany";
  const names = [
    ["relation field", fieldName],
    ...(manyToMany ? [] : [["foreign key", foreignKey]]),
    ["back field", backName],
  ] as const;
  for (const [label, value] of names) {
    if (typeof value !== "string" || !identifierPattern.test(value)) {
      return { error: `Start the ${label} with a letter and use only letters, digits, or underscores.` };
    }
  }
  const field = fieldName as string;
  const back = backName as string;
  const fk = foreignKey as string;

  const sourceNames = [field, ...(manyToMany ? [] : [fk])];
  const taken = sourceNames.find((name) => sourceModel.fields.some((existing) => existing.name === name));
  if (taken) {
    return { error: `${sourceModel.name} already has a column named ${taken}.` };
  }
  if (targetModel.fields.some(({ name }) => name === back)) {
    return { error: `${targetModel.name} already has a column named ${back}.` };
  }
  const all = sourceModel === targetModel ? [...sourceNames, back] : sourceNames;
  const repeated = all.find((name, index) => all.indexOf(name) !== index);
  if (repeated) {
    return { error: `Use different names; ${repeated} is used twice.` };
  }

  const targetId = targetModel.idField;
  if (!targetId) {
    return { error: `${targetModel.name} needs a single-column @id to be referenced.` };
  }
  if (manyToMany && !sourceModel.idField) {
    return { error: `${sourceModel.name} needs a single-column @id for a many-to-many relation.` };
  }
  const action = typeof onDelete === "string" ? onDelete : "";
  if (!onDeleteActions.includes(action)) {
    return { error: "Choose a valid On delete action." };
  }
  if (action === "SetNull" && required === true) {
    return { error: "Set null needs an optional relation. Clear Required or pick another action." };
  }

  // A second relation between the same tables, or one to itself, needs a name on both sides.
  const linked = sourceModel === targetModel ||
    sourceModel.fields.some(({ type }) => baseType(type) === targetModel.name) ||
    targetModel.fields.some(({ type }) => baseType(type) === sourceModel.name);
  const relationName = linked ? `${sourceModel.name}${field[0].toUpperCase()}${field.slice(1)}` : undefined;
  const nameArgument = relationName ? `${JSON.stringify(relationName)}, ` : "";
  const nameOnly = relationName ? ` @relation(${JSON.stringify(relationName)})` : "";
  const optional = required === true ? "" : "?";

  let sourceLines: string[];
  let targetLine: string;
  if (manyToMany) {
    sourceLines = [`${field} ${targetModel.name}[]${nameOnly}`];
    targetLine = `${back} ${sourceModel.name}[]${nameOnly}`;
  } else {
    // Copy a native type such as @db.Uuid so the foreign key matches the referenced column.
    const idDeclaration = targetModel.fields.find(({ name }) => name === targetId.name);
    const nativeType = idDeclaration?.attributes.find(({ name }) => name.includes("."))?.text;
    const onDeleteArgument = action ? `, onDelete: ${action}` : "";
    sourceLines = [
      `${field} ${targetModel.name}${optional} @relation(${nameArgument}fields: [${fk}], references: [${targetId.name}]${onDeleteArgument})`,
      [`${fk} ${targetId.type}${optional}`, kind === "oneToOne" ? "@unique" : "", nativeType ?? ""].filter(Boolean).join(" "),
    ];
    targetLine = kind === "oneToOne"
      ? `${back} ${sourceModel.name}?${nameOnly}`
      : `${back} ${sourceModel.name}[]${nameOnly}`;
  }

  return {
    inserts: sourceModel === targetModel
      ? [{ model: sourceModel.name, lines: [...sourceLines, targetLine] }]
      : [{ model: sourceModel.name, lines: sourceLines }, { model: targetModel.name, lines: [targetLine] }],
  };
}

// Finds every column that belongs to the relation a field is part of: both relation fields and
// the foreign keys. Refuses when deleting would also break something else.
export function findRelationParts(
  schema: Schema,
  modelName: string,
  fieldName: string,
): { parts: Array<{ model: string; field: string }> } | { error: string } {
  const model = schema.models.find(({ name }) => name === modelName);
  const field = model?.fields.find(({ name }) => name === fieldName);
  const otherModel = field && schema.models.find(({ name }) => name === baseType(field.type));
  if (!model || !field || !otherModel) {
    return { error: `${modelName}.${fieldName} is not a relation.` };
  }

  const name = field.relation?.name;
  const counterparts = otherModel.fields.filter((candidate) =>
    candidate !== field && baseType(candidate.type) === model.name && candidate.relation?.name === name);
  if (counterparts.length > 1) {
    return { error: "This relation matches more than one field on the other table. Edit it in the schema file." };
  }
  const counterpart = counterparts[0];

  const parts = [{ model: model.name, field: field.name }];
  if (counterpart) {
    parts.push({ model: otherModel.name, field: counterpart.name });
  }
  const owner: { model: Model; field: typeof field } | undefined = field.relation?.fields.length
    ? { model, field }
    : counterpart?.relation?.fields.length ? { model: otherModel, field: counterpart } : undefined;
  for (const key of owner?.field.relation?.fields ?? []) {
    const sharedRelation = owner!.model.fields.find((other) =>
      other !== owner!.field && other.relation?.fields.includes(key));
    const usedByBlock = owner!.model.blockAttributes.find(({ fields }) => fields.includes(key));
    if (sharedRelation) {
      return { error: `${owner!.model.name}.${key} also belongs to the ${sharedRelation.name} relation, so change this one in the schema file.` };
    }
    if (usedByBlock) {
      const use = usedByBlock.kind === "id" ? "primary key" : usedByBlock.kind === "unique" ? "unique constraint" : "index";
      return { error: `${owner!.model.name}.${key} is part of the ${use} @@${usedByBlock.kind}([${usedByBlock.fields.join(", ")}]), so change this relation in the schema file.` };
    }
    if (owner!.model.fields.some(({ name }) => name === key)) {
      parts.push({ model: owner!.model.name, field: key });
    }
  }
  return { parts };
}

export function buildBlockAttribute(
  schema: Schema,
  modelName: string,
  input: unknown,
): { line: string } | { error: string } {
  const model = schema.models.find(({ name }) => name === modelName);
  if (!model) {
    return { error: `${modelName} is no longer in the schema.` };
  }
  const { kind, fields } = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (kind !== "index" && kind !== "unique") {
    return { error: "Choose Index or Unique." };
  }
  if (!Array.isArray(fields) || fields.length === 0 || !fields.every((name) => typeof name === "string")) {
    return { error: "Choose at least one column." };
  }
  const columns = fields as string[];
  if (new Set(columns).size !== columns.length) {
    return { error: "Choose each column once." };
  }
  const modelNames = new Set(schema.models.map(({ name }) => name));
  for (const column of columns) {
    const field = model.fields.find(({ name }) => name === column);
    if (!field) {
      return { error: `${modelName} has no column named ${column}.` };
    }
    if (modelNames.has(baseType(field.type))) {
      return { error: `${column} is a relation. Index its foreign key column instead.` };
    }
    if (field.isList) {
      return { error: `${column} is a list and can't be indexed here.` };
    }
    if (kind === "unique" && baseType(field.type) === "Json") {
      return { error: `${column} is JSON and can't be unique.` };
    }
  }
  const same = (other: string[]) => other.length === columns.length && other.every((name, index) => name === columns[index]);
  if (model.blockAttributes.some((attribute) => attribute.kind === kind && same(attribute.fields)) ||
    (kind === "unique" && columns.length === 1 &&
      model.fields.find(({ name }) => name === columns[0])?.attributes.some(({ name }) => name === "unique"))) {
    return { error: `${modelName} already has this ${kind === "unique" ? "unique constraint" : "index"}.` };
  }
  return { line: `@@${kind}([${columns.join(", ")}])` };
}
