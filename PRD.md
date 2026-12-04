# Database Canvas product requirements

## Goal and audience

Database Canvas helps developers understand and edit the database schema in their open VS Code project. It shows models, fields, and relationships together so developers can see how a schema change fits into the rest of the project.

The first target is a VS Code workspace with a Prisma schema for PostgreSQL. The schema file is the source of truth for the canvas.

## First version

| Requirement | Acceptance check |
| --- | --- |
| Open a workspace schema as a canvas | Open `schema.prisma` in Database Canvas and see a card for each model. |
| Inspect models and relationships | Each card shows the model name and fields. A schema with a `User`–`Post` relation shows a line connecting those model cards. |
| Add an optional field visually | Select `User` in the canvas and add an optional string named `bio`. The canvas updates and the text editor shows `bio String?` in the `User` model. Saving writes it to `schema.prisma`. |
| Undo a canvas edit | After adding `bio`, use VS Code Undo. The field disappears from both the schema document and the canvas. |
| Refresh after a text edit | Add a field directly in the schema editor. The open canvas updates without reopening the tab. |

## Later milestones

Preview the SQL generated for a schema change so developers can review it before applying it. Applying a migration to a development database is a separate, explicit action. Additional schema formats and database providers can follow the Prisma/PostgreSQL workflow.

See the [roadmap](ROADMAP.md) for build order and [project instructions](AGENTS.md) for development and verification.
