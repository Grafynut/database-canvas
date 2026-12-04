import type { PrismaAttribute } from "./prismaSchema";

export const scalarTypes = [
  "String", "Boolean", "Int", "BigInt", "Float", "Decimal", "DateTime", "Json", "Bytes",
];

export const fieldModes = [
  { name: "required", label: "Required", suffix: "" },
  { name: "optional", label: "Optional", suffix: "?" },
  { name: "list", label: "List", suffix: "[]" },
];

export const fieldDefaults: Array<{ value: string; label: string; types: string[]; list?: boolean }> = [
  { value: '""', label: "Empty text", types: ["String"] },
  { value: "uuid()", label: "Generated UUID", types: ["String"] },
  { value: "cuid()", label: "Generated CUID", types: ["String"] },
  { value: "false", label: "False", types: ["Boolean"] },
  { value: "true", label: "True", types: ["Boolean"] },
  { value: "0", label: "Zero", types: ["Int", "BigInt", "Float", "Decimal"] },
  { value: "now()", label: "Current timestamp", types: ["DateTime"] },
  { value: "[]", label: "Empty list", types: [], list: true },
];

export type FieldDefinitionOptions = {
  // Existing type and custom default when editing a column.
  currentType?: string;
  currentDefault?: string;
  // The current unique attribute text, such as @unique(map: "x"), kept when Unique stays checked.
  uniqueText?: string;
  keepRequiredUnique?: boolean;
  // Attributes the form does not manage, such as @map or @db.VarChar(255).
  keptAttributes?: PrismaAttribute[];
  // Enums in the schema; a column may use one as its type and one of its values as default.
  enums?: Array<{ name: string; values: string[] }>;
  // When renaming, the old name; with keepDatabaseName, @map keeps the database column.
  renamedFrom?: string;
  keepDatabaseName?: boolean;
};

const identifierPattern = /^[A-Za-z][A-Za-z0-9_]*$/;

export function buildFieldDefinition(
  input: unknown,
  options: FieldDefinitionOptions = {},
): { name: string; declaration: string } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Enter a column name and select a type." };
  }
  const { name, scalar, mode, defaultValue, unique } = input as Record<string, unknown>;
  if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
    return { error: "Start the column name with a letter and use only letters, digits, or underscores." };
  }

  const enumType = options.enums?.find((candidate) => candidate.name === scalar);
  const type = scalarTypes.find((type) => type === scalar) ?? enumType?.name;
  const fieldMode = fieldModes.find((option) => option.name === mode);
  if (!type || !fieldMode || typeof unique !== "boolean") {
    return { error: "Select a valid column type and mode." };
  }
  if (options.keepRequiredUnique && (!unique || fieldMode.name !== "required")) {
    return { error: "Keep this column required and unique, or add another required unique identifier first." };
  }
  const isList = fieldMode.name === "list";
  if (unique && (isList || type === "Json")) {
    return { error: "Unique is unavailable for lists and JSON columns." };
  }

  const keptAttributes = options.keptAttributes ?? [];
  const currentScalar = options.currentType?.replace(/(?:\?|\[\])$/, "");
  const scalarChanged = currentScalar !== undefined && currentScalar !== type;
  const nativeType = keptAttributes.find(({ name }) => name.includes("."));
  if (scalarChanged && nativeType) {
    return { error: `Change the column type and @${nativeType.name} together in the schema file.` };
  }
  if ((type !== "DateTime" || isList) && keptAttributes.some(({ name }) => name === "updatedAt")) {
    return { error: "@updatedAt requires a single DateTime value. Remove it in the schema file to change this type." };
  }

  const enumDefault = enumType && typeof defaultValue === "string" && enumType.values.includes(defaultValue)
    ? defaultValue
    : undefined;
  const preset = enumType
    ? (enumDefault && !isList ? { value: enumDefault, label: enumDefault, types: [enumType.name] } : undefined)
    : fieldDefaults.find((option) => option.value === defaultValue);
  const keepsCurrentDefault = !preset && defaultValue !== "" && defaultValue === options.currentDefault;
  if (keepsCurrentDefault && (currentScalar !== type || options.currentType?.endsWith("[]") !== isList)) {
    return { error: "Choose a compatible preset or No default when changing the type or switching to or from a list." };
  }
  if (defaultValue !== "" && !keepsCurrentDefault &&
    (!preset || (isList ? !preset.list : !preset.types.includes(type)))) {
    return { error: "Choose a default compatible with the column type and mode." };
  }

  const attributes = [];
  if (preset || keepsCurrentDefault) {
    attributes.push(`@default(${defaultValue})`);
  }
  if (unique) {
    attributes.push(options.uniqueText ?? "@unique");
  }
  if (options.renamedFrom !== undefined && options.keepDatabaseName && name !== options.renamedFrom &&
    !keptAttributes.some(({ name }) => name === "map")) {
    attributes.push(`@map(${JSON.stringify(options.renamedFrom)})`);
  }

  return {
    name,
    declaration: [`${name} ${type}${fieldMode.suffix}`, ...attributes, ...keptAttributes.map(({ text }) => text)].join(" "),
  };
}

export const idColumns = [
  { value: "int", label: "Int, auto-increment", declaration: "id Int @id @default(autoincrement())" },
  { value: "uuid", label: "String, generated UUID", declaration: "id String @id @default(uuid())" },
  { value: "cuid", label: "String, generated CUID", declaration: "id String @id @default(cuid())" },
];

export function buildModelDefinition(input: unknown): { name: string; lines: string[] } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Enter a table name and choose an ID column." };
  }
  const { name, idColumn } = input as Record<string, unknown>;
  if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
    return { error: "Start the table name with a letter and use only letters, digits, or underscores." };
  }
  const id = idColumns.find(({ value }) => value === idColumn);
  if (!id) {
    return { error: "Choose an ID column." };
  }
  return { name, lines: [`model ${name} {`, `  ${id.declaration}`, "}"] };
}

export function buildEnumDefinition(input: unknown): { name: string; lines: string[] } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Enter an enum name and at least one value." };
  }
  const { name, values } = input as Record<string, unknown>;
  if (typeof name !== "string" || !identifierPattern.test(name)) {
    return { error: "Start the enum name with a letter and use only letters, digits, or underscores." };
  }
  const list = typeof values === "string" ? values.split(/[\s,]+/).filter(Boolean) : [];
  if (list.length === 0) {
    return { error: "Add at least one value." };
  }
  const invalid = list.find((value) => !identifierPattern.test(value));
  if (invalid) {
    return { error: `${invalid} is not a valid value. Start with a letter and use only letters, digits, or underscores.` };
  }
  const duplicate = list.find((value, index) => list.indexOf(value) !== index);
  if (duplicate) {
    return { error: `${duplicate} is listed twice.` };
  }
  return { name, lines: [`enum ${name} {`, ...list.map((value) => `  ${value}`), "}"] };
}

export function buildEnumValue(
  input: unknown,
  options: { existing: string[]; renamedFrom?: string; keepDatabaseName?: boolean; keptAttributes?: PrismaAttribute[] },
): { name: string; declaration: string } | { error: string } {
  const name = input && typeof input === "object" ? (input as Record<string, unknown>).name : undefined;
  if (typeof name !== "string" || !identifierPattern.test(name)) {
    return { error: "Start the value with a letter and use only letters, digits, or underscores." };
  }
  if (name !== options.renamedFrom && options.existing.includes(name)) {
    return { error: `${name} is already a value of this enum.` };
  }
  const kept = options.keptAttributes ?? [];
  const attributes = kept.map(({ text }) => text);
  if (options.renamedFrom !== undefined && options.keepDatabaseName && name !== options.renamedFrom &&
    !kept.some(({ name }) => name === "map")) {
    attributes.unshift(`@map(${JSON.stringify(options.renamedFrom)})`);
  }
  return { name, declaration: [name, ...attributes].join(" ") };
}

export function buildModelName(
  input: unknown,
  options: { taken: string[]; current: string },
): { name: string } | { error: string } {
  const name = input && typeof input === "object" ? (input as Record<string, unknown>).name : undefined;
  if (typeof name !== "string" || !identifierPattern.test(name)) {
    return { error: "Start the table name with a letter and use only letters, digits, or underscores." };
  }
  if (name === options.current) {
    return { error: "Enter a different name." };
  }
  const taken = options.taken.find((other) => other !== options.current && other.toLowerCase() === name.toLowerCase());
  if (taken) {
    return { error: `${taken} already exists in the schema.` };
  }
  return { name };
}
