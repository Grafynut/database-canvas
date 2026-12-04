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
};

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

  const type = scalarTypes.find((type) => type === scalar);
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

  const preset = fieldDefaults.find((option) => option.value === defaultValue);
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
