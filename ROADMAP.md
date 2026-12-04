# Database Canvas roadmap

Follow the [product requirements](PRD.md) for scope and the [project instructions](AGENTS.md) to launch the Extension Development Host. Check off each milestone when its completion check passes.

## 1. Built — Extension and first model card

- [x] Scaffold the TypeScript extension with pnpm and webpack, register **Open Database Canvas**, and show a styled `User` card in the webview.

**Completion check.** Run the command in the Extension Development Host and see the `User` card with `id` and `email` rows.

## 2. Built — Two sample models and a relationship

- [x] Add a sample `Post` card with an `authorId` field and connect it to the `User` card with one relationship line.

**Completion check.** Open Database Canvas and see both sample cards with a visible line connecting them.

## 3. Built — Display a Prisma schema

- [x] Read the open `schema.prisma` and render its models, fields, and relationships.

**Completion check.** Open a Prisma schema for PostgreSQL whose models and fields differ from the sample. Confirm the cards and lines match that file.

The canvas also supports moving cards and panning. To verify, drag `Post` and check that both arrows follow it, drag empty space to pan, then select **Reset layout** to restore the starting positions.

## 4. Built — Edit the schema from the canvas

- [x] Add an optional field from the canvas, save it to the schema, and keep the canvas and text editor in sync.

**Completion check.** Add `bio String?` to `User` in the canvas and save. Verify the field appears in the schema. Undo the edit and verify it disappears in both views. Add a field in the text editor and verify the open canvas refreshes.

## 5. Next — Preview migration SQL

- [ ] Preview generated migration SQL from the canvas.
- [ ] Define a separate action for applying a migration to a development database.

**Completion check.** Generate a preview for a schema edit, review the SQL, and confirm the development database schema is unchanged until the explicit apply action runs.
