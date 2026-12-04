import * as assert from "node:assert/strict";
import { buildFieldDefinition } from "../prismaField";
import { readPrismaSchema } from "../prismaSchema";

const input = {
  name: "label",
  scalar: "String",
  mode: "required",
  defaultValue: "",
  unique: false,
};

suite("Prisma column type changes", () => {
  test("rejects changing the scalar of a column with a native type", () => {
    const options = {
      currentType: "String",
      keptAttributes: [{ name: "pg.VarChar", args: "150", text: "@pg.VarChar(150)" }],
    };

    const result = buildFieldDefinition({ ...input, scalar: "Int" }, options);
    assert.ok("error" in result && result.error.includes("@pg.VarChar"));
  });

  test("preserves native types, mappings, and custom defaults when only nullability changes", () => {
    const result = buildFieldDefinition({ ...input, mode: "optional", defaultValue: '"free"' }, {
      currentType: "String",
      currentDefault: '"free"',
      keptAttributes: [
        { name: "db.VarChar", args: "150", text: "@db.VarChar(150)" },
        { name: "map", args: '"label_text"', text: '@map("label_text")' },
      ],
    });

    assert.deepEqual(result, {
      name: "label",
      declaration: 'label String? @default("free") @db.VarChar(150) @map("label_text")',
    });
  });

  test("requires replacing or clearing a custom default when the scalar or list mode changes", () => {
    const options = { currentType: "String", currentDefault: '"free"' };
    for (const change of [{ scalar: "Int" }, { mode: "list" }]) {
      const result = buildFieldDefinition({ ...input, ...change, defaultValue: '"free"' }, options);
      assert.ok("error" in result && result.error.includes("compatible preset or No default"));
    }

    assert.deepEqual(buildFieldDefinition({ ...input, scalar: "Int", defaultValue: "0" }, options), {
      name: "label", declaration: "label Int @default(0)",
    });
    assert.deepEqual(buildFieldDefinition({ ...input, scalar: "Int" }, options), {
      name: "label", declaration: "label Int",
    });
  });

  test("keeps @updatedAt on a single DateTime field only", () => {
    const options = {
      currentType: "DateTime",
      keptAttributes: [{ name: "updatedAt", args: undefined, text: "@updatedAt" }],
    };
    for (const change of [{ scalar: "String" }, { mode: "list" }]) {
      const result = buildFieldDefinition({ ...input, scalar: "DateTime", ...change }, options);
      assert.ok("error" in result && result.error.includes("@updatedAt requires"));
    }

    assert.deepEqual(buildFieldDefinition({ ...input, scalar: "DateTime", mode: "optional" }, options), {
      name: "label", declaration: "label DateTime? @updatedAt",
    });
  });
});

suite("Prisma required unique identifiers", () => {
  function columnLock(...lines: string[]) {
    const schema = readPrismaSchema(["model Invite {", "  code String @unique", ...lines, "}"].join("\n"));
    return schema.models[0].fields.find(({ name }) => name === "code")?.lock;
  }

  test("protects the only required key even with a nullable unique field and a regular index", () => {
    const lock = columnLock("  nickname String? @unique", "  label String", "  @@index([label])");
    assert.equal(lock?.edit, true);
    assert.equal(lock?.delete, false);
    assert.equal(lock?.keepRequiredUnique, true);
  });

  test("does not count unique constraints inside comments", () => {
    const lock = columnLock("  /*", "  backup String @unique", "  @@unique([backup])", "  */");
    assert.equal(lock?.keepRequiredUnique, true);
  });

  test("allows another required unique field, primary key, or required compound key to take over", () => {
    assert.equal(columnLock("  backup String @unique"), undefined);
    assert.equal(columnLock("  id Int @id"), undefined);
    assert.equal(columnLock("  region String", "  number Int", "  @@id([region, number])"), undefined);
    assert.equal(columnLock("  region String", "  number Int", "  @@unique(fields: [region(sort: Desc), number])"), undefined);
  });

  test("does not require an identifier on an ignored model", () => {
    assert.equal(columnLock("  @@ignore"), undefined);
  });

  test("rejects clearing Unique or changing mode, and permits edits that keep the identifier", () => {
    const options = { keepRequiredUnique: true };
    for (const change of [{ unique: false }, { mode: "optional" }, { mode: "list" }]) {
      const result = buildFieldDefinition({ ...input, unique: true, ...change }, options);
      assert.ok("error" in result && result.error.includes("required and unique"));
    }

    assert.deepEqual(buildFieldDefinition({ ...input, name: "inviteCode", unique: true }, options), {
      name: "inviteCode", declaration: "inviteCode String @unique",
    });
  });
});
