import { execFile } from "node:child_process";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);

// Prisma writes one "-- Kind" comment line before each statement group.
function splitSqlBlocks(sql: string) {
  return sql.split(/\r?\n(?=-- [A-Za-z]+\r?\n)/).map((block) => block.trim()).filter(Boolean);
}

function quotedName(name: string) {
  return `(?:"(?:[^"]|"")+"\\.)?"${name.replaceAll('"', '""').replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`;
}

// Keep the statements that create or change one table, plus the enums its columns use.
export function sqlForTable(sql: { definition: string; changes: string }, table: string) {
  const tablePattern = new RegExp(`\\b(?:TABLE|ON)\\s+${quotedName(table)}"|\\bDROP INDEX\\s+${quotedName(table)}_`);
  const select = (text: string, pattern: RegExp) =>
    splitSqlBlocks(text).filter((block) => pattern.test(block)).join("\n\n");

  const tableDefinition = select(sql.definition, tablePattern);
  const enums = Array.from(
    sql.definition.matchAll(/\bCREATE TYPE\s+(?:"(?:[^"]|"")+"\.)?"((?:[^"]|"")+)"/g),
    ([, name]) => name,
  ).filter((name) => tableDefinition.includes(`"${name}"`));
  const pattern = enums.length === 0 ? tablePattern : new RegExp(
    `${tablePattern.source}|\\bTYPE\\s+(?:${enums.map((name) => `${quotedName(name.replaceAll('""', '"'))}"`).join("|")})`,
  );

  return { definition: select(sql.definition, pattern), changes: select(sql.changes, pattern) };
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
