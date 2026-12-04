import { scalarTypes } from "./prismaField";

type PrismaRelationship = {
  sourceModel: string;
  sourceFields: string[];
  targetModel: string;
  targetFields: string[];
};

export type PrismaAttribute = {
  name: string;
  args: string | undefined;
  text: string;
};

export type FieldLock = {
  edit: boolean;
  delete: boolean;
  reason: string;
};

const identifiers = (text: string | undefined) => text?.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];

// Reads "@name" or "@name(...)" attributes. Structure comes from the blanked text so that
// parentheses inside strings are ignored; the returned text comes from the original.
function readAttributes(structural: string, original: string): PrismaAttribute[] {
  const attributes: PrismaAttribute[] = [];
  const pattern = /@([A-Za-z][A-Za-z0-9_.]*)/g;
  let match;
  while ((match = pattern.exec(structural))) {
    let end = match.index + match[0].length;
    let args: string | undefined;
    const open = structural.slice(end).match(/^\s*\(/);
    if (open) {
      const argsStart = end + open[0].length;
      let depth = 1;
      let index = argsStart;
      for (; index < structural.length && depth > 0; index++) {
        if (structural[index] === "(") {
          depth += 1;
        } else if (structural[index] === ")") {
          depth -= 1;
        }
      }
      args = original.slice(argsStart, depth === 0 ? index - 1 : index);
      end = index;
    }
    attributes.push({ name: match[1], args, text: original.slice(match.index, end) });
    pattern.lastIndex = end;
  }
  return attributes;
}

export function readPrismaSchema(schema: string) {
  // Keep offsets intact while hiding braces in strings and line comments.
  const structuralText = schema.replace(
    /"(?:\\[^\r\n]|[^"\\\r\n])*"|\/\/[^\r\n]*/g,
    (text) => " ".repeat(text.length),
  );

  const enums = Array.from(
    structuralText.matchAll(/^[ \t]*enum[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{/gm),
    ([, name]) => name,
  );
  const relationships: PrismaRelationship[] = [];
  const blockFields = new Set<string>();
  const models = Array.from(
    structuralText.matchAll(/^[ \t]*model[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{([^{}]*)\}/gm),
    (model) => {
      const bodyStart = model.index + model[0].length - model[2].length - 1;
      const body = schema.slice(bodyStart, bodyStart + model[2].length);
      const fieldDeclarations = [...body.matchAll(
        /^[ \t]*([A-Za-z][A-Za-z0-9_]*)[ \t]+((?:Unsupported\("(?:\\[^\r\n]|[^"\\\r\n])*"\)|[A-Za-z][A-Za-z0-9_]*)(?:\?|\[\])?)(?=\s|\/\/|@|$)/gm,
      )];

      const fields = fieldDeclarations.map((declaration) => {
        const [header, name, type] = declaration;
        const attributesStart = declaration.index + header.length;
        const lineEnd = model[2].slice(attributesStart).search(/\r?\n|$/) + attributesStart;
        // Comments are blanked in the structural text, so trimming drops a trailing comment too.
        const structuralAttributes = model[2].slice(attributesStart, lineEnd).trimEnd();
        const attributes = readAttributes(
          structuralAttributes,
          body.slice(attributesStart, attributesStart + structuralAttributes.length),
        );

        const relation = structuralAttributes.match(/(?<!@)@relation\s*\(([^)]*)\)/)?.[1];
        if (relation) {
          const sourceFields = identifiers(relation.match(/\bfields\s*:\s*\[([^\]]*)\]/)?.[1]);
          const targetFields = identifiers(relation.match(/\breferences\s*:\s*\[([^\]]*)\]/)?.[1]);
          if (sourceFields.length && sourceFields.length === targetFields.length) {
            relationships.push({
              sourceModel: model[1],
              sourceFields,
              targetModel: type.replace(/(?:\?|\[\])$/, ""),
              targetFields,
            });
          }
        }

        return {
          name,
          type,
          start: bodyStart + declaration.index + header.length - header.trimStart().length,
          end: bodyStart + attributesStart + structuralAttributes.length,
          attributes,
          lock: undefined as FieldLock | undefined,
        };
      });

      for (const [, fieldList] of model[2].matchAll(/@@(?:id|unique|index)\s*\(\s*(?:fields\s*:\s*)?\[([^\]]*)\]/g)) {
        for (const field of identifiers(fieldList)) {
          blockFields.add(`${model[1]}.${field}`);
        }
      }

      // @@map renames the database table; its string is blanked in model[2], so read it from body.
      const mapCall = model[2].match(/^[ \t]*@@map\s*\(/m);
      const tableName = mapCall
        ? body.slice(mapCall.index! + mapCall[0].length).match(/^\s*(?:name\s*:\s*)?"((?:\\[^\r\n]|[^"\\\r\n])*)"/)?.[1]
        : undefined;

      return {
        name: model[1],
        tableName: tableName ?? model[1],
        fields,
        closingBraceOffset: bodyStart + body.length,
      };
    },
  );

  // Lock columns whose change would leave relations, keys, or indexes pointing at nothing.
  const modelNames = new Set(models.map(({ name }) => name));
  const foreignKeys = new Set(relationships.flatMap(({ sourceModel, sourceFields }) =>
    sourceFields.map((field) => `${sourceModel}.${field}`)));
  const referencedKeys = new Set(relationships.flatMap(({ targetModel, targetFields }) =>
    targetFields.map((field) => `${targetModel}.${field}`)));
  const locked = (reason: string): FieldLock => ({ edit: false, delete: false, reason: `${reason} Edit it in the schema file.` });

  for (const model of models) {
    for (const field of model.fields) {
      const key = `${model.name}.${field.name}`;
      const baseType = field.type.replace(/(?:\?|\[\])$/, "");
      if (modelNames.has(baseType)) {
        field.lock = locked("Relation column.");
      } else if (field.attributes.some(({ name }) => name === "id")) {
        field.lock = locked("Primary key.");
      } else if (foreignKeys.has(key)) {
        field.lock = locked("Foreign key used by a relation.");
      } else if (referencedKeys.has(key)) {
        field.lock = locked("Referenced by a relation.");
      } else if (blockFields.has(key)) {
        field.lock = locked("Used by a table-level @@id, @@unique, or @@index.");
      } else if (!scalarTypes.includes(baseType)) {
        field.lock = {
          edit: false,
          delete: true,
          reason: enums.includes(baseType)
            ? "Enum column. Change its type in the schema file."
            : "This column type can only be changed in the schema file.",
        };
      }
    }
  }

  return { models, enums, relationships };
}
