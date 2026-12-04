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

export function buildFieldDefinition(input: unknown): { name: string; declaration: string } | { error: string } {
  if (!input || typeof input !== "object") {
    return { error: "Enter a field name and select a type." };
  }
  const { name, scalar, mode, defaultValue, unique } = input as Record<string, unknown>;
  if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
    return { error: "Start the field name with a letter and use only letters, digits, or underscores." };
  }

  const type = scalarTypes.find((type) => type === scalar);
  const fieldMode = fieldModes.find((option) => option.name === mode);
  if (!type || !fieldMode || typeof unique !== "boolean") {
    return { error: "Select a valid field type and mode." };
  }
  if (unique && (mode === "list" || type === "Json")) {
    return { error: "Unique is unavailable for lists and JSON fields." };
  }

  const preset = fieldDefaults.find((option) => option.value === defaultValue);
  if (defaultValue !== "" && (!preset || (mode === "list" ? !preset.list : !preset.types.includes(type)))) {
    return { error: "Choose a default compatible with the field type and mode." };
  }

  const attributes = [];
  if (preset) {
    attributes.push(`@default(${preset.value})`);
  }
  if (unique) {
    attributes.push("@unique");
  }

  return { name, declaration: [`${name} ${type}${fieldMode.suffix}`, ...attributes].join(" ") };
}
