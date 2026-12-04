# Working on Database Canvas

## Project setup

- Database Canvas is a VS Code extension written in TypeScript. Use pnpm for dependencies and scripts. Webpack builds the extension into `dist/extension.js`, the entry point declared in `package.json`.
- Start in [src/extension.ts](src/extension.ts). Its `activate` function registers `database-canvas.openCanvas`, which opens the webview. The command title and ID are declared in [package.json](package.json). Keep the two IDs in sync when changing the command.

## Collaboration

- By default, guide the maintainer through one step at a time. Explain which file to open, what the change does, and how to tell it worked. Edit project files when the maintainer explicitly asks for an edit.
- Use the [PRD](PRD.md) for product requirements and the [roadmap](ROADMAP.md) for build order. Update the roadmap when a milestone's completion check passes.

## Verify changes

1. Run `pnpm install` if dependencies are missing, then run `pnpm run compile` from the project root.
2. Open the project in VS Code and press **F5** to launch the Extension Development Host.
3. In that second window, open the Command Palette and run **Open Database Canvas**. Use the [roadmap](ROADMAP.md) to check the behavior for the milestone you changed.
