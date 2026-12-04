import { execFile } from "node:child_process";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);

// Prisma writes one "-- Kind" comment line before each statement group.
function splitSqlBlocks(sql: string) {
  return sql.split(/\r?\n(?=-- [A-Za-z]+[ \t]*\r?\n)/).map((block) => block.trim()).filter(Boolean);
}

type DatabaseName = { name: string; schemaName: string };
type SqlTable = { tableName: string; schemaName: string; enumTypes: DatabaseName[] };

const sqlIdentifier = String.raw`"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*`;
const qualifiedSqlName = `(${sqlIdentifier})(?:\\s*\\.\\s*(${sqlIdentifier}))?`;
const tableStatements = new RegExp(String.raw`^[ \t]*(?:CREATE|ALTER|DROP)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?${qualifiedSqlName}`, "gim");
const enumStatements = new RegExp(String.raw`^[ \t]*(?:CREATE|ALTER|DROP)\s+TYPE\s+(?:IF\s+EXISTS\s+)?${qualifiedSqlName}`, "gim");
const indexDefinitions = new RegExp(String.raw`^[ \t]*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${qualifiedSqlName}\s+ON\s+(?:ONLY\s+)?${qualifiedSqlName}`, "gim");
const indexChanges = new RegExp(String.raw`^[ \t]*(?:ALTER|DROP)\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?${qualifiedSqlName}`, "gim");

function readSqlName(match: RegExpMatchArray, offset: number, defaultSchema = "public"): DatabaseName {
  const decode = (part: string) => part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part.toLowerCase();
  const first = decode(match[offset]);
  const second = match[offset + 1];
  return second ? { schemaName: first, name: decode(second) } : { schemaName: defaultSchema, name: first };
}

function databaseKey({ schemaName, name }: DatabaseName) {
  return JSON.stringify([schemaName, name]);
}

function findIndexOwners(definition: string) {
  return new Map(Array.from(definition.matchAll(indexDefinitions), (match) => {
    const table = readSqlName(match, 3);
    const index = readSqlName(match, 1, table.schemaName);
    return [databaseKey(index), databaseKey(table)];
  }));
}

// Changes to an existing index identify it by index name, so resolve it against the baseline.
export function sqlForTable(
  sql: { definition: string; baselineDefinition: string; changes: string },
  table: SqlTable,
  previousTable?: SqlTable,
) {
  const select = (text: string, tables: SqlTable[], indexOwners = new Map<string, string>()) => {
    const tableKeys = new Set(tables.map(({ tableName, schemaName }) => databaseKey({ name: tableName, schemaName })));
    const enumKeys = new Set(tables.flatMap(({ enumTypes }) => enumTypes.map(databaseKey)));
    return splitSqlBlocks(text).filter((block) =>
      Array.from(block.matchAll(tableStatements)).some((match) => tableKeys.has(databaseKey(readSqlName(match, 1)))) ||
      Array.from(block.matchAll(indexDefinitions)).some((match) => tableKeys.has(databaseKey(readSqlName(match, 3)))) ||
      Array.from(block.matchAll(enumStatements)).some((match) => enumKeys.has(databaseKey(readSqlName(match, 1)))) ||
      Array.from(block.matchAll(indexChanges)).some((match) => {
        const owner = indexOwners.get(databaseKey(readSqlName(match, 1)));
        return owner !== undefined && tableKeys.has(owner);
      }),
    ).join("\n\n");
  };

  const indexOwners = new Map([...findIndexOwners(sql.definition), ...findIndexOwners(sql.baselineDefinition)]);
  return {
    definition: select(sql.definition, [table]),
    changes: select(sql.changes, previousTable ? [table, previousTable] : [table], indexOwners),
  };
}

export async function generateMigrationPreview(schemaPath: string, before: string | undefined, after: string) {
  let prismaCli: string;
  try {
    const resolveProjectPackage = createRequire(join(dirname(schemaPath), "package.json"));
    prismaCli = resolveProjectPackage.resolve("prisma/build/index.js");
  } catch {
    throw new Error("Install the Prisma CLI in the schema's project with pnpm add -D prisma@7, then try again.");
  }

  const directory = await mkdtemp(join(tmpdir(), "database-canvas-"));
  const beforePath = join(directory, "before.prisma");
  const afterPath = join(directory, "after.prisma");
  const configPath = join(directory, "prisma.config.cjs");
  const outputPath = join(directory, "preview.sql");

  try {
    if (before !== undefined) {
      await writeFile(beforePath, before, { mode: 0o600 });
    }
    await writeFile(afterPath, after, { mode: 0o600 });
    // Prisma 7 needs a datasource to diff two schemas, but never connects to it.
    await writeFile(
      configPath,
      'module.exports = { datasource: { url: "postgresql://placeholder@localhost:5432/placeholder" } };\n',
      { mode: 0o600 },
    );
    const { stderr } = await runFile("node", [
      prismaCli, "migrate", "diff", "--config", configPath,
      ...(before === undefined ? ["--from-empty"] : ["--from-schema", beforePath]), "--to-schema", afterPath, "--script", "--output", outputPath,
    ], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", CHECKPOINT_DISABLE: "1" },
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    try {
      return (await readFile(outputPath, "utf8")).trimEnd();
    } catch {
      throw new Error(stderr.trim().slice(0, 800) || "Prisma finished without writing a SQL preview.");
    }
  } catch (error) {
    if (error && typeof error === "object") {
      if ("code" in error && error.code === "ENOENT") {
        throw new Error("Node.js must be available on PATH to run the Prisma CLI.");
      }
      if ("code" in error && (error.code === "EACCES" || error.code === "EPERM")) {
        throw new Error("VS Code could not start Node.js due to a permission error.");
      }
      if ("killed" in error && error.killed) {
        throw new Error("The Prisma CLI did not finish generating the SQL preview within 30 seconds.");
      }
      if ("stderr" in error && typeof error.stderr === "string" && error.stderr.trim()) {
        throw new Error(error.stderr.trim().slice(0, 800));
      }
    }
    throw error;
  } finally {
    await Promise.allSettled([unlink(beforePath), unlink(afterPath), unlink(configPath), unlink(outputPath)]);
    await rmdir(directory).catch(() => undefined);
  }
}
