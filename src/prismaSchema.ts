import { scalarTypes } from "./prismaField";

type PrismaRelationship = {
  sourceModel: string;
  // The relation field that holds @relation(fields: ...), such as Post.author.
  field: string;
  sourceFields: string[];
  targetModel: string;
  targetFields: string[];
};

export type PrismaAttribute = {
  name: string;
  args: string | undefined;
  text: string;
};

export type BlockAttribute = {
  kind: string;
  fields: string[];
  text: string;
  start: number;
  end: number;
  lineStart: number;
};

export type EnumValue = {
  name: string;
  start: number;
  end: number;
  attributes: PrismaAttribute[];
};

export type FieldLock = {
  edit: boolean;
  delete: boolean;
  reason: string;
  keepRequiredUnique?: boolean;
};

const identifiers = (text: string | undefined): string[] => text?.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];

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

function readDatabaseName(structural: string, original: string, attribute: "map" | "schema") {
  const call = new RegExp(`^[ \\t]*@@${attribute}\\s*\\(`, "m").exec(structural);
  const quoted = call && original.slice(call.index + call[0].length)
    .match(/^\s*(?:name\s*:\s*)?("(?:\\[^\r\n]|[^"\\\r\n])*")/)?.[1];
  if (quoted) {
    try {
      return JSON.parse(quoted) as string;
    } catch {
      return undefined;
    }
  }
}

function readRelationName(attribute: PrismaAttribute | undefined) {
  const quoted = attribute?.args?.match(/^\s*(?:name\s*:\s*)?("(?:\\[^\r\n]|[^"\\\r\n])*")/)?.[1]
    ?? attribute?.args?.match(/\bname\s*:\s*("(?:\\[^\r\n]|[^"\\\r\n])*")/)?.[1];
  if (quoted) {
    try {
      return JSON.parse(quoted) as string;
    } catch {
      return undefined;
    }
  }
}

// Reads "@@name(...)" lines of a model or enum body.
function readBlockAttributes(structuralBody: string, body: string, bodyStart: number): BlockAttribute[] {
  return Array.from(structuralBody.matchAll(/^[ \t]*@@[A-Za-z]/gm), (match) => {
    const atStart = match.index + match[0].indexOf("@@");
    const lineEnd = structuralBody.slice(atStart).search(/\r?\n|$/) + atStart;
    const structural = structuralBody.slice(atStart, lineEnd).trimEnd();
    const [attribute] = readAttributes(structural.slice(1), body.slice(atStart + 1, atStart + structural.length));
    const fieldList = attribute?.args === undefined
      ? undefined
      : structural.slice(structural.indexOf("(") + 1).match(/^\s*(?:fields\s*:\s*)?\[([^\]]*)\]/)?.[1];
    return {
      kind: attribute?.name ?? "",
      fields: fieldList === undefined
        ? []
        : Array.from(fieldList.matchAll(/(?:^|,)\s*([A-Za-z][A-Za-z0-9_]*)(?:\s*\([^)]*\))?/g), ([, name]) => name),
      text: body.slice(atStart, atStart + structural.length),
      start: bodyStart + atStart,
      end: bodyStart + atStart + structural.length,
      lineStart: bodyStart + match.index,
    };
  });
}

export function readPrismaSchema(schema: string) {
  // Preserve offsets and line breaks while hiding strings and comments.
  const structuralText = schema.replace(
    /"(?:\\[^\r\n]|[^"\\\r\n])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (text) => text.replace(/[^\r\n]/g, " "),
  );

  const enumLocations = new Map(
    Array.from(structuralText.matchAll(/^[ \t]*enum[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{([^{}]*)(?:\}|$)/gm), (match) => {
      const [, name, structuralBody] = match;
      const bodyStart = match.index + match[0].indexOf("{") + 1;
      const body = schema.slice(bodyStart, bodyStart + structuralBody.length);
      return [name, {
        name: readDatabaseName(structuralBody, body, "map") ?? name,
        schemaName: readDatabaseName(structuralBody, body, "schema") ?? "public",
      }] as const;
    }),
  );
  const enums = [...enumLocations.keys()];
  const enumDefinitions = Array.from(
    structuralText.matchAll(/^[ \t]*enum[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{([^{}]*)\}/gm),
    (match) => {
      const [, name, structuralBody] = match;
      const bodyStart = match.index + match[0].indexOf("{") + 1;
      const body = schema.slice(bodyStart, bodyStart + structuralBody.length);
      const values: EnumValue[] = Array.from(
        structuralBody.matchAll(/^([ \t]*)([A-Za-z][A-Za-z0-9_]*)(?=[ \t]|\r?\n|$)/gm),
        (value) => {
          const valueStart = value.index + value[1].length;
          const lineEnd = structuralBody.slice(valueStart).search(/\r?\n|$/) + valueStart;
          const structural = structuralBody.slice(valueStart, lineEnd).trimEnd();
          const nameEnd = value[2].length;
          return {
            name: value[2],
            start: bodyStart + valueStart,
            end: bodyStart + valueStart + structural.length,
            attributes: readAttributes(structural.slice(nameEnd), body.slice(valueStart + nameEnd, valueStart + structural.length)),
          };
        },
      );
      return {
        name,
        nameStart: match.index + match[0].indexOf(name, match[0].indexOf("enum") + 4),
        values,
        closingBraceOffset: bodyStart + structuralBody.length,
        usedBy: [] as string[],
        defaultValues: new Set<string>(),
      };
    },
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

      const fields = fieldDeclarations.flatMap((declaration) => {
        const [header, name, type] = declaration;
        const nameStart = declaration.index + header.length - header.trimStart().length;
        if (!model[2].startsWith(name, nameStart)) {
          return [];
        }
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
              field: name,
              sourceFields,
              targetModel: type.replace(/(?:\?|\[\])$/, ""),
              targetFields,
            });
          }
        }

        const relationAttribute = attributes.find((attribute) => attribute.name === "relation");
        return [{
          name,
          type,
          isList: type.endsWith("[]"),
          isOptional: type.endsWith("?"),
          typeStart: bodyStart + declaration.index + header.length - type.length,
          relation: relationAttribute && {
            name: readRelationName(relationAttribute),
            fields: identifiers(relation?.match(/\bfields\s*:\s*\[([^\]]*)\]/)?.[1]),
            references: identifiers(relation?.match(/\breferences\s*:\s*\[([^\]]*)\]/)?.[1]),
          },
          start: bodyStart + nameStart,
          end: bodyStart + attributesStart + structuralAttributes.length,
          attributes,
          lock: undefined as FieldLock | undefined,
        }];
      });

      const requiredFields = new Set(fields
        .filter(({ type }) => !type.endsWith("?") && !type.endsWith("[]") && !type.startsWith("Unsupported("))
        .map(({ name }) => name));
      const requiredIdentifiers = fields
        .filter(({ name, attributes }) => requiredFields.has(name) && attributes.some(({ name }) => name === "id" || name === "unique"))
        .map(({ name }) => [name]);

      for (const [, constraint, fieldList] of model[2].matchAll(/@@(id|unique|index)\s*\(\s*(?:fields\s*:\s*)?\[([^\]]*)\]/g)) {
        // Skip per-field arguments such as sort and length when collecting the actual column names.
        const columns = Array.from(
          fieldList.matchAll(/(?:^|,)\s*([A-Za-z][A-Za-z0-9_]*)(?:\s*\([^)]*\))?/g),
          ([, name]) => name,
        );
        for (const field of columns) {
          blockFields.add(`${model[1]}.${field}`);
        }
        if (constraint !== "index" && columns.length > 0 && columns.every((field) => requiredFields.has(field))) {
          requiredIdentifiers.push(columns);
        }
      }

      const blockAttributes = readBlockAttributes(model[2], body, bodyStart);
      const idFields = fields.filter(({ attributes }) => attributes.some(({ name }) => name === "id"));
      return {
        name: model[1],
        nameStart: model.index + model[0].indexOf(model[1], model[0].indexOf("model") + 5),
        blockAttributes,
        idField: idFields.length === 1 && !blockAttributes.some(({ kind }) => kind === "id")
          ? { name: idFields[0].name, type: idFields[0].type.replace(/(?:\?|\[\])$/, "") }
          : undefined,
        tableName: readDatabaseName(model[2], body, "map") ?? model[1],
        schemaName: readDatabaseName(model[2], body, "schema") ?? "public",
        fields,
        enumTypes: fields.flatMap(({ type }) => {
          const location = enumLocations.get(type.replace(/(?:\?|\[\])$/, ""));
          return location ? [location] : [];
        }),
        requiredIdentifiers: /^\s*@@ignore\b/m.test(model[2]) ? [] : requiredIdentifiers,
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
      const baseType = field.type.replace(/(?:\?|\[\])$/, "");
      const enumDefinition = enumDefinitions.find(({ name }) => name === baseType);
      if (enumDefinition) {
        enumDefinition.usedBy.push(`${model.name}.${field.name}`);
        const defaultValue = field.attributes.find(({ name }) => name === "default")?.args?.trim();
        if (defaultValue) {
          enumDefinition.defaultValues.add(defaultValue);
        }
      }
    }
  }

  for (const model of models) {
    for (const field of model.fields) {
      const key = `${model.name}.${field.name}`;
      const baseType = field.type.replace(/(?:\?|\[\])$/, "");
      if (modelNames.has(baseType)) {
        field.lock = {
          edit: false,
          delete: true,
          reason: "Relation. Deleting it removes both sides and the foreign key.",
        };
      } else if (field.attributes.some(({ name }) => name === "id")) {
        field.lock = locked("Primary key.");
      } else if (foreignKeys.has(key)) {
        field.lock = locked("Foreign key used by a relation.");
      } else if (referencedKeys.has(key)) {
        field.lock = locked("Referenced by a relation.");
      } else if (blockFields.has(key)) {
        field.lock = locked("Used by a table-level @@id, @@unique, or @@index.");
      } else if (model.requiredIdentifiers.length > 0 && model.requiredIdentifiers.every((identifier) => identifier.includes(field.name))) {
        field.lock = {
          edit: scalarTypes.includes(baseType) || enums.includes(baseType),
          delete: false,
          keepRequiredUnique: true,
          reason: "This column is the model's only required unique identifier. Add another before deleting it.",
        };
      } else if (!scalarTypes.includes(baseType) && !enums.includes(baseType)) {
        field.lock = {
          edit: false,
          delete: true,
          reason: "This column type can only be changed in the schema file.",
        };
      }
    }
  }

  return { models, enums, enumDefinitions, relationships };
}
