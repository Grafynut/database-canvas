import * as assert from "node:assert/strict";
import { sqlForTable } from "../migrationPreview";
import { readPrismaSchema } from "../prismaSchema";

const sql = (...blocks: string[]) => blocks.join("\n\n");

suite("Per-table migration previews", () => {
  test("separates mapped tables and enum types with identical names across namespaces", () => {
    const { models } = readPrismaSchema(`
enum PortalState {
  Open
  @@map("State")
  @@schema("portal")
}
enum AdminState {
  Open
  @@map("State")
  @@schema("admin")
}
model PortalEntry {
  id Int @id
  state PortalState
  @@map("Entry")
  @@schema(name: "portal")
}
model AdminEntry {
  id Int @id
  state AdminState
  @@map("Entry")
  @@schema("admin")
}`);
    const portalEnum = '-- CreateEnum\nCREATE TYPE "portal"."State" AS ENUM (\'Open\');';
    const adminEnum = '-- CreateEnum\nCREATE TYPE "admin"."State" AS ENUM (\'Open\');';
    const portalTable = '-- CreateTable\nCREATE TABLE "portal"."Entry" ("state" "portal"."State");';
    const adminTable = '-- CreateTable\nCREATE TABLE "admin"."Entry" ("state" "admin"."State");';
    const portalChange = '-- AlterTable\nALTER TABLE "portal"."Entry" ADD COLUMN "label" TEXT;';
    const adminChange = '-- AlterTable\nALTER TABLE "admin"."Entry" ADD COLUMN "notes" TEXT;';
    const migration = {
      definition: sql(portalEnum, adminEnum, portalTable, adminTable),
      baselineDefinition: "",
      changes: sql(portalChange, adminChange),
    };

    assert.deepEqual(sqlForTable(migration, models[0]), { definition: sql(portalEnum, portalTable), changes: portalChange });
    assert.deepEqual(sqlForTable(migration, models[1]), { definition: sql(adminEnum, adminTable), changes: adminChange });
  });

  test("matches drops and renames by baseline index ownership, including custom names", () => {
    const portalDrop = '-- DropIndex\nDROP INDEX "portal"."lookup";';
    const portalRename = '-- RenameIndex\nALTER INDEX "portal"."old" RENAME TO "new";';
    const adminDrop = '-- DropIndex\nDROP INDEX "admin"."lookup";';
    const adminCreate = '-- CreateIndex\nCREATE INDEX "replacement" ON "admin"."Entry"("id");';
    const portalCreate = '-- CreateIndex\nCREATE INDEX "lookup" ON "portal"."Other"("id");';
    const migration = {
      baselineDefinition: sql(
        '-- CreateIndex\nCREATE UNIQUE INDEX "lookup" ON "portal"."Entry"("id");',
        '-- CreateIndex\nCREATE INDEX "old" ON "portal"."Entry"("tag");',
        '-- CreateIndex\nCREATE INDEX "lookup" ON "admin"."Entry"("id");',
      ),
      definition: sql(adminCreate, portalCreate),
      changes: sql(portalDrop, portalRename, adminDrop, adminCreate, portalCreate),
    };

    assert.deepEqual(sqlForTable(migration, { schemaName: "portal", tableName: "Entry", enumTypes: [] }), {
      definition: "", changes: sql(portalDrop, portalRename),
    });
    assert.deepEqual(sqlForTable(migration, { schemaName: "admin", tableName: "Entry", enumTypes: [] }), {
      definition: adminCreate, changes: sql(adminDrop, adminCreate),
    });
  });

  test("matches unqualified public tables and decodes quoted table names", () => {
    const { models } = readPrismaSchema([
      "model Entry {",
      "  id Int @id",
      '  @@map("An \\"Entry\\"")',
      "}",
    ].join("\n"));
    const publicTable = '-- CreateTable\nCREATE TABLE "An ""Entry""" ("id" INTEGER);';
    const otherTable = '-- CreateTable\nCREATE TABLE "admin"."An ""Entry""" ("id" INTEGER);';
    const drop = '-- DropIndex\nDROP INDEX "custom_lookup";';
    const index = '-- CreateIndex\nCREATE INDEX "custom_lookup" ON "public"."An ""Entry"""("id");';

    assert.deepEqual(sqlForTable({ definition: sql(publicTable, otherTable), baselineDefinition: index, changes: drop }, models[0]), {
      definition: publicTable, changes: drop,
    });
  });

  test("includes changes to the model’s previous table while showing only its current definition", () => {
    const oldTable = { schemaName: "archive", tableName: "OldEntry", enumTypes: [] };
    const table = { schemaName: "public", tableName: "Entry", enumTypes: [] };
    const oldDrop = '-- DropTable\nDROP TABLE "archive"."OldEntry";';
    const create = '-- CreateTable\nCREATE TABLE "public"."Entry" ("id" INTEGER);';
    assert.deepEqual(sqlForTable({ definition: create, baselineDefinition: "", changes: sql(oldDrop, create) }, table, oldTable), {
      definition: create, changes: sql(oldDrop, create),
    });
  });
});
