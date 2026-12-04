type PrismaRelationship = {
  sourceModel: string;
  sourceFields: string[];
  targetModel: string;
  targetFields: string[];
};

export function readPrismaSchema(schema: string) {
  // Keep offsets intact while hiding braces in strings and line comments.
  const structuralText = schema.replace(
    /"(?:\\[^\r\n]|[^"\\\r\n])*"|\/\/[^\r\n]*/g,
    (text) => " ".repeat(text.length),
  );

  const relationships: PrismaRelationship[] = [];
  const models = Array.from(
    structuralText.matchAll(/^[ \t]*model[ \t]+([A-Za-z][A-Za-z0-9_]*)\s*\{([^{}]*)\}/gm),
    (model) => {
      const bodyStart = model.index + model[0].length - model[2].length - 1;
      const body = schema.slice(bodyStart, bodyStart + model[2].length);
      const fieldDeclarations = [...body.matchAll(
        /^[ \t]*([A-Za-z][A-Za-z0-9_]*)[ \t]+((?:Unsupported\("(?:\\[^\r\n]|[^"\\\r\n])*"\)|[A-Za-z][A-Za-z0-9_]*)(?:\?|\[\])?)(?=\s|\/\/|@|$)/gm,
      )];

      const fields = fieldDeclarations.map((declaration, index) => {
        const [header, name, type] = declaration;
        const attributes = model[2].slice(
          declaration.index + header.length,
          fieldDeclarations[index + 1]?.index,
        );
        const relation = attributes.match(/(?<!@)@relation\s*\(([^)]*)\)/)?.[1];
        if (relation) {
          const sourceFields = relation.match(/\bfields\s*:\s*\[([^\]]*)\]/)?.[1]
            .match(/[A-Za-z][A-Za-z0-9_]*/g);
          const targetFields = relation.match(/\breferences\s*:\s*\[([^\]]*)\]/)?.[1]
            .match(/[A-Za-z][A-Za-z0-9_]*/g);

          if (sourceFields?.length && sourceFields.length === targetFields?.length) {
            relationships.push({
              sourceModel: model[1],
              sourceFields,
              targetModel: type.replace(/(?:\?|\[\])$/, ""),
              targetFields,
            });
          }
        }

        return { name, type };
      });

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

  return { models, relationships };
}
