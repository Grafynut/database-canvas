import * as assert from "node:assert/strict";
import { buildEnumDefinition, buildEnumValue, buildFieldDefinition } from "../prismaField";
import { buildBlockAttribute, buildRelation, findRelationParts } from "../prismaRelation";
import { readPrismaSchema } from "../prismaSchema";

const schema = readPrismaSchema(`
enum Role {
  READER
  ADMIN
}

model User {
  id    String @id @default(uuid()) @db.Uuid
  email String @unique
  role  Role   @default(READER)
  posts Post[]
}

model Post {
  id       Int    @id @default(autoincrement())
  title    String
  authorId String @db.Uuid
  author   User   @relation(fields: [authorId], references: [id])

  @@index([title])
}

model Tag {
  id   Int    @id
  name String
}
`);

suite("Relations", () => {
  test("many-to-one writes the relation, a matching foreign key, and the back field", () => {
    const result = buildRelation(schema, {
      kind: "manyToOne", source: "Tag", target: "User", fieldName: "owner", foreignKey: "ownerId",
      backName: "tags", required: true, onDelete: "Cascade",
    });
    assert.deepEqual(result, {
      inserts: [
        { model: "Tag", lines: [
          "owner User @relation(fields: [ownerId], references: [id], onDelete: Cascade)",
          "ownerId String @db.Uuid",
        ] },
        { model: "User", lines: ["tags Tag[]"] },
      ],
    });
  });

  test("a second relation between the same tables is named on both sides", () => {
    const result = buildRelation(schema, {
      kind: "oneToOne", source: "Post", target: "User", fieldName: "editor", foreignKey: "editorId",
      backName: "editedPost", required: false, onDelete: "SetNull",
    });
    assert.deepEqual(result, {
      inserts: [
        { model: "Post", lines: [
          'editor User? @relation("PostEditor", fields: [editorId], references: [id], onDelete: SetNull)',
          "editorId String? @unique @db.Uuid",
        ] },
        { model: "User", lines: ['editedPost Post? @relation("PostEditor")'] },
      ],
    });
  });

  test("many-to-many puts list fields on both tables", () => {
    const result = buildRelation(schema, {
      kind: "manyToMany", source: "Post", target: "Tag", fieldName: "tags", foreignKey: "", backName: "posts",
      required: false, onDelete: "",
    });
    assert.deepEqual(result, {
      inserts: [{ model: "Post", lines: ["tags Tag[]"] }, { model: "Tag", lines: ["posts Post[]"] }],
    });
  });

  test("refuses set null on a required relation and taken names", () => {
    const base = { kind: "manyToOne", source: "Tag", target: "User", fieldName: "owner", foreignKey: "ownerId", backName: "tags" };
    assert.ok("error" in buildRelation(schema, { ...base, required: true, onDelete: "SetNull" }));
    assert.ok("error" in buildRelation(schema, { ...base, backName: "posts", required: false, onDelete: "" }));
  });

  test("deleting a relation removes both sides and the foreign key", () => {
    assert.deepEqual(findRelationParts(schema, "User", "posts"), {
      parts: [
        { model: "User", field: "posts" },
        { model: "Post", field: "author" },
        { model: "Post", field: "authorId" },
      ],
    });
  });
});

suite("Enums and safe renames", () => {
  test("columns can use an enum type and one of its values as default", () => {
    const result = buildFieldDefinition(
      { name: "level", scalar: "Role", mode: "required", defaultValue: "ADMIN", unique: false },
      { enums: [{ name: "Role", values: ["READER", "ADMIN"] }] },
    );
    assert.deepEqual(result, { name: "level", declaration: "level Role @default(ADMIN)" });
  });

  test("renaming a column keeps the database name with @map", () => {
    const result = buildFieldDefinition(
      { name: "headline", scalar: "String", mode: "required", defaultValue: "", unique: false },
      { currentType: "String", renamedFrom: "title", keepDatabaseName: true },
    );
    assert.deepEqual(result, { name: "headline", declaration: 'headline String @map("title")' });
  });

  test("enum definitions and value renames", () => {
    assert.deepEqual(buildEnumDefinition({ name: "Status", values: "DRAFT, LIVE" }), {
      name: "Status", lines: ["enum Status {", "  DRAFT", "  LIVE", "}"],
    });
    assert.deepEqual(buildEnumValue({ name: "PUBLISHED" }, { existing: ["DRAFT", "LIVE"], renamedFrom: "LIVE", keepDatabaseName: true }), {
      name: "PUBLISHED", declaration: 'PUBLISHED @map("LIVE")',
    });
    assert.ok("error" in buildEnumValue({ name: "DRAFT" }, { existing: ["DRAFT"] }));
  });

  test("the parser records enum values and which defaults use them", () => {
    const role = schema.enumDefinitions.find(({ name }) => name === "Role");
    assert.deepEqual(role?.values.map(({ name }) => name), ["READER", "ADMIN"]);
    assert.ok(role?.defaultValues.has("READER"));
    assert.deepEqual(role?.usedBy, ["User.role"]);
  });
});

suite("Indexes", () => {
  test("adds an index or unique constraint on chosen columns", () => {
    assert.deepEqual(buildBlockAttribute(schema, "Post", { kind: "unique", fields: ["title", "authorId"] }), {
      line: "@@unique([title, authorId])",
    });
  });

  test("refuses duplicates, relation fields, and unknown columns", () => {
    assert.ok("error" in buildBlockAttribute(schema, "Post", { kind: "index", fields: ["title"] }));
    assert.ok("error" in buildBlockAttribute(schema, "User", { kind: "unique", fields: ["email"] }));
    assert.ok("error" in buildBlockAttribute(schema, "Post", { kind: "index", fields: ["author"] }));
    assert.ok("error" in buildBlockAttribute(schema, "Post", { kind: "index", fields: ["missing"] }));
  });
});
