const diagram = document.querySelector(".schema-diagram");

if (diagram) {
  const viewport = diagram.closest(".canvas-viewport");

  const vscode = acquireVsCodeApi();
  const tableNavigator = document.querySelector("#table-navigator");
  const tableSearch = document.querySelector("#table-nav-search");
  const tableList = document.querySelector("#table-nav-list");
  const tableListEmpty = document.querySelector("#table-nav-empty");
  const tableCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  let tableEntries = [];
  const previewSql = document.querySelector("#preview-sql");
  const sqlPanel = document.querySelector("#sql-panel");
  const sqlTitle = document.querySelector("#sql-panel-title");
  const sqlStatus = document.querySelector("#sql-status");
  const sqlChangesSection = document.querySelector("#sql-changes-section");
  const sqlDefinitionSection = document.querySelector("#sql-definition-section");
  const sqlChanges = document.querySelector("#sql-changes");
  const sqlDefinition = document.querySelector("#sql-definition");
  const copySql = document.querySelector("#copy-sql");
  const copySqlStatus = document.querySelector("#copy-sql-status");
  let copyResetTimer;
  const cards = new Map();
  const fieldEditor = document.querySelector("#field-editor");
  const fieldName = fieldEditor.elements.namedItem("fieldName");
  const fieldType = fieldEditor.elements.namedItem("scalar");
  const fieldMode = fieldEditor.elements.namedItem("mode");
  const fieldDefault = fieldEditor.elements.namedItem("defaultValue");
  const fieldUnique = fieldEditor.elements.namedItem("unique");
  const fieldKeepName = fieldEditor.elements.namedItem("keepDatabaseName");
  const keepDefault = fieldDefault.querySelector("[data-keep]");
  const enumTypeGroup = fieldType.querySelector("[data-enum-types]");
  const enumDefaultGroup = fieldDefault.querySelector("[data-enum-defaults]");
  const fieldEditorTitle = fieldEditor.querySelector("h2");
  const fieldPreview = document.querySelector("#field-preview-code");
  const renameWarning = document.querySelector("#rename-warning");
  const tableEditor = document.querySelector("#table-editor");
  const tableName = tableEditor.elements.namedItem("tableName");
  const tableId = tableEditor.elements.namedItem("idColumn");
  const tablePreview = document.querySelector("#table-preview-code");
  const renameTableEditor = document.querySelector("#rename-table-editor");
  const enumEditor = document.querySelector("#enum-editor");
  const valueEditor = document.querySelector("#value-editor");
  const indexEditor = document.querySelector("#index-editor");
  const relationEditor = document.querySelector("#relation-editor");
  const newTableButton = document.querySelector(".new-table-button");
  const newEnumButton = document.querySelector(".new-enum-button");
  const addColumnButton = document.querySelector(".add-column-button");
  const addRelationButton = document.querySelector(".add-relation-button");
  const addIndexButton = document.querySelector(".add-index-button");
  const contextDivider = document.querySelector(".context-divider");
  const forms = [fieldEditor, tableEditor, renameTableEditor, enumEditor, valueEditor, indexEditor, relationEditor];

  // What the side editor is doing: { kind, model?, field?, kept?, ... }. Each kind names its form,
  // its submit labels (idle, busy), how it fills the form, previews, and what it sends.
  let editing;
  let saving = false;
  // A delete waiting for confirmation in its row: { model, field, kind, busy }.
  let confirming;
  // A table or enum to select once the canvas shows it, after it was created or renamed.
  let pendingSelection;
  // Dragging from a card's connector handle: { pointerId, source, moved, target }.
  let connecting;
  let suppressHandleClick = false;
  let relationPreviewTimer;
  let relationPreviewId = 0;

  const lowerFirst = (text) => text ? text[0].toLowerCase() + text.slice(1) : text;
  const value = (form, name) => form.elements.namedItem(name);
  const cardKind = (model) => cards.get(model)?.dataset.kind;
  const enumCards = () => [...cards.values()].filter((card) => card.dataset.kind === "enum");

  function showError(element, message) {
    element.hidden = !message;
    element.textContent = message ?? "";
  }

  function formError(form) {
    return form.querySelector(".editor-error");
  }

  function previewOf(form) {
    return form.querySelector(".editor-preview") ?? form.querySelector("code");
  }

  function findRow(model, field) {
    return field === undefined
      ? undefined
      : cards.get(model)?.querySelector(`.field-row[data-field="${CSS.escape(field)}"]`);
  }

  function renameNote(form, from, to, kept, keep, what) {
    const note = form.querySelector(".rename-note") ?? renameWarning;
    const renamed = to !== "" && to !== from;
    showError(note, !renamed ? undefined
      : kept || keep ? `The database ${what} keeps the name ${from}, so no data moves.`
        : `Renaming drops ${from} and adds ${to} in the database. Its data is lost.`);
  }

  // --- Column form -----------------------------------------------------------------------

  function refreshEnumTypes() {
    const names = enumCards().map((card) => card.dataset.model);
    enumTypeGroup.replaceChildren(...names.map((name) => new Option(name, name)));
    enumTypeGroup.hidden = names.length === 0;
  }

  function updateFieldPreview() {
    const isList = fieldMode.value === "list";
    const enumCard = cardKind(fieldType.value) === "enum" ? cards.get(fieldType.value) : undefined;
    if (enumDefaultGroup.dataset.for !== fieldType.value) {
      const values = enumCard ? [...enumCard.querySelectorAll(".value-row")].map((row) => row.dataset.field) : [];
      enumDefaultGroup.replaceChildren(...values.map((name) => new Option(name, name)));
      enumDefaultGroup.dataset.for = fieldType.value;
    }
    enumDefaultGroup.hidden = !enumCard || isList;
    for (const option of fieldDefault.options) {
      if (!option.value || "keep" in option.dataset) {
        continue;
      }
      const allowed = option.parentElement === enumDefaultGroup
        ? !isList
        : !enumCard && (isList ? option.dataset.list === "true" : option.dataset.types.split(" ").includes(fieldType.value));
      option.disabled = !allowed;
      option.hidden = !allowed;
    }
    if (fieldDefault.selectedOptions[0]?.disabled) {
      fieldDefault.value = "";
    }

    fieldUnique.disabled = isList || fieldType.value === "Json";
    if (fieldUnique.disabled) {
      fieldUnique.checked = false;
    }
    const renamed = editing?.kind === "editField" && fieldName.value !== editing.field;
    const mapped = /@map\(/.test(editing?.kept ?? "");
    fieldKeepName.closest("label").hidden = !renamed || mapped;
    const suffix = fieldMode.selectedOptions[0].dataset.suffix;
    const declaration = [fieldName.value || "columnName", `${fieldType.value}${suffix}`];
    if (fieldDefault.value) {
      declaration.push(`@default(${fieldDefault.value})`);
    }
    if (fieldUnique.checked) {
      declaration.push("@unique");
    }
    if (renamed && !mapped && fieldKeepName.checked) {
      declaration.push(`@map("${editing.field}")`);
    }
    if (editing?.kept) {
      declaration.push(editing.kept);
    }
    fieldPreview.textContent = declaration.join(" ");
    if (editing?.kind === "editField") {
      renameNote(fieldEditor, editing.field, fieldName.value, mapped, fieldKeepName.checked, "column");
    } else {
      showError(renameWarning);
    }
  }

  function prepareFieldEditor(next, row) {
    refreshEnumTypes();
    keepDefault.hidden = true;
    keepDefault.disabled = true;
    delete enumDefaultGroup.dataset.for;
    if (next.kind === "editField") {
      fieldEditorTitle.textContent = `Edit ${next.field} in ${next.model}`;
      fieldName.value = next.field;
      fieldType.value = row.dataset.scalar;
      fieldMode.value = row.dataset.mode;
      fieldUnique.checked = row.dataset.unique === "true";
      updateFieldPreview();
      // A default the form has no option for, such as autoincrement(), stays selectable as-is.
      const current = row.dataset.default;
      const known = [...fieldDefault.options].some((option) => option.value === current && !("keep" in option.dataset));
      if (current && !known) {
        keepDefault.value = current;
        keepDefault.textContent = `Keep current: ${current}`;
        keepDefault.hidden = false;
        keepDefault.disabled = false;
      }
      fieldDefault.value = current;
    } else {
      fieldEditorTitle.textContent = `Add column to ${next.model}`;
    }
  }

  // --- Other forms -------------------------------------------------------------------------

  function updateTablePreview() {
    const declaration = tableId.selectedOptions[0].dataset.declaration;
    tablePreview.textContent = `model ${tableName.value || "TableName"} {\n  ${declaration}\n}`;
  }

  function updateRenameTablePreview() {
    const name = value(renameTableEditor, "tableName").value;
    const mapped = cards.get(editing.model)?.dataset.mapped === "true";
    const keep = value(renameTableEditor, "keepDatabaseName");
    keep.closest("label").hidden = mapped;
    const map = !mapped && keep.checked && name !== editing.model ? `\n  …\n  @@map("${editing.model}")` : "";
    previewOf(renameTableEditor).textContent = `model ${name || "TableName"} {${map || "\n  …"}\n}`;
    renameNote(renameTableEditor, editing.model, name, mapped, keep.checked, "table");
  }

  function updateEnumPreview() {
    const values = value(enumEditor, "values").value.split(/[\s,]+/).filter(Boolean);
    previewOf(enumEditor).textContent =
      `enum ${value(enumEditor, "enumName").value || "EnumName"} {\n${(values.length ? values : ["VALUE"]).map((name) => `  ${name}`).join("\n")}\n}`;
  }

  function updateValuePreview() {
    const name = value(valueEditor, "valueName").value || "VALUE";
    const keep = value(valueEditor, "keepDatabaseName");
    const renaming = editing.kind === "renameEnumValue";
    const mapped = renaming && /@map\(/.test(editing.kept ?? "");
    keep.closest("label").hidden = !renaming || mapped || name === editing.field;
    const parts = [name];
    if (renaming && !mapped && keep.checked && name !== editing.field) {
      parts.push(`@map("${editing.field}")`);
    }
    if (renaming && editing.kept) {
      parts.push(editing.kept);
    }
    previewOf(valueEditor).textContent = parts.join(" ");
    if (renaming) {
      renameNote(valueEditor, editing.field, value(valueEditor, "valueName").value, mapped, keep.checked, "value");
    } else {
      showError(valueEditor.querySelector(".rename-note"));
    }
  }

  function updateIndexPreview() {
    const choice = indexEditor.querySelector(".index-choice");
    for (const label of choice.querySelectorAll("label")) {
      const position = editing.order.indexOf(label.querySelector("input").value);
      label.querySelector(".index-order").textContent = position < 0 ? "" : String(position + 1);
    }
    previewOf(indexEditor).textContent = `@@${value(indexEditor, "kind").value}([${editing.order.join(", ") || "…"}])`;
  }

  function prepareIndexEditor(next) {
    const rows = [...cards.get(next.model).querySelectorAll(".field-row")]
      .filter((row) => row.dataset.relation !== "true" && row.dataset.mode !== "list");
    const choice = indexEditor.querySelector(".index-choice");
    choice.replaceChildren(...rows.map((row) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = row.dataset.field;
      const order = document.createElement("span");
      order.className = "index-order";
      label.append(order, box, ` ${row.dataset.field}`);
      return label;
    }));
    indexEditor.querySelector("h2").textContent = `Add index to ${next.model}`;
  }

  // --- Relation form ---------------------------------------------------------------------------

  const plural = (word) =>
    /[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;

  const kindMeaning = {
    manyToOne: (source, target) => `Each ${source} has one ${target}. A ${target} has many ${plural(source)}.`,
    oneToOne: (source, target) => `Each ${source} has at most one ${target}, and the other way round.`,
    manyToMany: (source, target) => `${plural(source)} and ${plural(target)} link freely. Prisma adds a join table.`,
  };

  const columnsOf = (model) =>
    new Set([...(cards.get(model)?.querySelectorAll(".field-row") ?? [])].map((row) => row.dataset.field));

  // Returns the name, or the name with the lowest number after it that the model does not use yet.
  function freeName(name, taken) {
    let candidate = name;
    for (let number = 2; taken.has(candidate); number += 1) {
      candidate = `${name}${number}`;
    }
    taken.add(candidate);
    return candidate;
  }

  // Suggests names that fit the table pair and are free in each table. A name the user typed is kept,
  // and the foreign key and back field follow the relation field until they are edited too.
  function suggestRelationNames() {
    const kind = value(relationEditor, "kind").value;
    const target = value(relationEditor, "target").value;
    const source = editing.source;
    if (!target) {
      return;
    }
    const inputs = Object.fromEntries(["fieldName", "foreignKey", "backName"].map((name) => [name, value(relationEditor, name)]));
    const sourceTaken = columnsOf(source);
    const targetTaken = source === target ? sourceTaken : columnsOf(target);
    const pick = (name, suggestion, taken) => {
      const input = inputs[name];
      if (input.dataset.edited) {
        taken.add(input.value);
      } else {
        input.value = freeName(suggestion, taken);
      }
      return input.value;
    };

    let field;
    let back;
    if (source === target) {
      field = pick("fieldName", kind === "manyToMany" ? `linked${plural(target)}` : "parent", sourceTaken);
      back = kind === "manyToMany" ? `linkedFrom${plural(source)}` : kind === "oneToOne" ? "child" : "children";
    } else {
      field = pick("fieldName", kind === "manyToMany" ? lowerFirst(plural(target)) : lowerFirst(target), sourceTaken);
      back = kind === "manyToMany" || kind === "manyToOne" ? lowerFirst(plural(source)) : lowerFirst(source);
      // A second relation to the same table reads better as "authorPosts" than as "posts2".
      if (targetTaken.has(back) && !inputs.backName.dataset.edited) {
        back = `${field}${back[0].toUpperCase()}${back.slice(1)}`;
      }
    }
    if (kind !== "manyToMany") {
      pick("foreignKey", `${field}Id`, sourceTaken);
    }
    pick("backName", back, targetTaken);
  }

  function collectRelation() {
    return {
      kind: value(relationEditor, "kind").value,
      source: editing.source,
      target: value(relationEditor, "target").value,
      fieldName: value(relationEditor, "fieldName").value,
      foreignKey: value(relationEditor, "foreignKey").value,
      backName: value(relationEditor, "backName").value,
      required: value(relationEditor, "required").checked,
      onDelete: value(relationEditor, "onDelete").value,
    };
  }

  // Rewrites the form's wording for the current table pair, then asks the extension for the lines.
  function updateRelationPreview() {
    const kind = value(relationEditor, "kind").value;
    const target = value(relationEditor, "target").value;
    const source = editing.source;
    const other = target || "the other table";
    const required = value(relationEditor, "required").checked;
    const foreignKey = value(relationEditor, "foreignKey").value || "the foreign key";

    relationEditor.querySelector("h2").textContent = target ? `New relation: ${source} → ${target}` : `New relation from ${source}`;
    relationEditor.querySelector(".relation-source").textContent = source;
    for (const meaning of relationEditor.querySelectorAll(".relation-kind-meaning")) {
      meaning.textContent = kindMeaning[meaning.dataset.kind](source, other);
    }
    relationEditor.querySelector(".relation-source-legend").textContent = `In ${source}`;
    relationEditor.querySelector(".relation-target-legend").textContent = source === target ? `In ${source}, the other side` : `In ${other}`;
    for (const option of relationEditor.querySelectorAll(".foreign-key-option")) {
      option.hidden = kind === "manyToMany";
    }
    relationEditor.querySelector(".required-label").textContent = `Every ${source} must have a ${other}`;
    const requiredNote = relationEditor.querySelector(".required-note");
    requiredNote.hidden = !required || kind === "manyToMany";
    requiredNote.textContent = `${foreignKey} will be NOT NULL. If ${source} already has rows, give them a value before you migrate.`;

    // On delete reads as a choice about the referenced row, with Prisma's default spelled out.
    relationEditor.querySelector(".on-delete-label").textContent = `When a ${other} is deleted`;
    const onDelete = value(relationEditor, "onDelete");
    const dependents = kind === "oneToOne" ? `its ${source}` : `its ${plural(source)}`;
    const optionText = {
      "": `Default: ${required ? "block the delete" : `clear ${foreignKey}`}`,
      Cascade: `Delete ${dependents} too`,
      Restrict: `Block the delete while ${dependents} exist`,
      SetNull: `Clear ${foreignKey}${required ? " (needs an optional relation)" : ""}`,
      NoAction: "Leave it to the database (no action)",
    };
    for (const option of onDelete.options) {
      option.textContent = optionText[option.value];
    }
    const setNull = onDelete.querySelector('option[value="SetNull"]');
    setNull.disabled = required;
    if (setNull.disabled && setNull.selected) {
      onDelete.value = "";
    }
    relationEditor.querySelector(".swap-relation").disabled = !target || target === source;

    clearTimeout(relationPreviewTimer);
    if (!target) {
      previewOf(relationEditor).textContent = "Choose a table to see the lines this adds.";
      return;
    }
    relationPreviewTimer = setTimeout(() => {
      relationPreviewId += 1;
      vscode.postMessage({ type: "previewRelation", requestId: relationPreviewId, input: collectRelation() });
    }, 150);
  }

  function showRelationPreview({ inserts, error }) {
    const preview = previewOf(relationEditor);
    if (error) {
      preview.textContent = "";
      showError(formError(relationEditor), error);
      return;
    }
    showError(formError(relationEditor));
    preview.textContent = inserts
      .map(({ model, lines }) => `model ${model} {\n  …\n${lines.map((line) => `  ${line}`).join("\n")}\n}`)
      .join("\n\n");
  }

  function fillRelationTargets(source, selected) {
    const tables = [...cards.values()].filter((card) => card.dataset.kind === "table").map((card) => card.dataset.model);
    const target = value(relationEditor, "target");
    target.replaceChildren(
      new Option("Choose a table", ""),
      ...tables.map((name) => new Option(name === source ? `${name} (itself)` : name, name)),
    );
    target.value = selected ?? "";
  }

  function prepareRelationEditor(next) {
    next.source = next.model;
    fillRelationTargets(next.source, next.target);
    for (const name of ["fieldName", "foreignKey", "backName"]) {
      delete value(relationEditor, name).dataset.edited;
    }
    previewOf(relationEditor).textContent = "";
    suggestRelationNames();
  }

  // Swapping the ends keeps the type, so "each Post has one User" becomes "each User has one Post".
  function swapRelation() {
    const target = value(relationEditor, "target").value;
    if (!editing || editing.kind !== "createRelation" || !target || target === editing.source) {
      return;
    }
    const source = editing.source;
    editing.source = target;
    fillRelationTargets(target, source);
    for (const name of ["fieldName", "foreignKey", "backName"]) {
      delete value(relationEditor, name).dataset.edited;
    }
    showError(formError(relationEditor));
    suggestRelationNames();
    updateRelationPreview();
  }

  relationEditor.querySelector(".swap-relation").addEventListener("click", swapRelation);

  function fieldInput() {
    return {
      name: fieldName.value,
      scalar: fieldType.value,
      mode: fieldMode.value,
      defaultValue: fieldDefault.value,
      unique: fieldUnique.checked,
      keepDatabaseName: fieldKeepName.checked,
    };
  }

  const editors = {
    addField: {
      form: fieldEditor, labels: ["Add column", "Adding…"], prepare: prepareFieldEditor, preview: updateFieldPreview,
      collect: () => ({ type: "addField", model: editing.model, input: fieldInput() }),
    },
    editField: {
      form: fieldEditor, labels: ["Save column", "Saving…"], prepare: prepareFieldEditor, preview: updateFieldPreview,
      collect: () => ({ type: "editField", model: editing.model, fieldName: editing.field, input: fieldInput() }),
    },
    createTable: {
      form: tableEditor, labels: ["Create table", "Creating…"], preview: updateTablePreview,
      collect: () => ({ type: "createTable", input: { name: tableName.value, idColumn: tableId.value } }),
    },
    renameTable: {
      form: renameTableEditor, labels: ["Rename table", "Renaming…"], preview: updateRenameTablePreview,
      prepare: (next) => {
        renameTableEditor.querySelector("h2").textContent = `Rename ${next.model}`;
        value(renameTableEditor, "tableName").value = next.model;
      },
      collect: () => ({
        type: "renameTable", model: editing.model,
        input: { name: value(renameTableEditor, "tableName").value, keepDatabaseName: value(renameTableEditor, "keepDatabaseName").checked },
      }),
    },
    createEnum: {
      form: enumEditor, labels: ["Create enum", "Creating…"], preview: updateEnumPreview,
      collect: () => ({ type: "createEnum", input: { name: value(enumEditor, "enumName").value, values: value(enumEditor, "values").value } }),
    },
    addEnumValue: {
      form: valueEditor, labels: ["Add value", "Adding…"], preview: updateValuePreview,
      prepare: (next) => {
        valueEditor.querySelector("h2").textContent = `Add value to ${next.model}`;
      },
      collect: () => ({ type: "addEnumValue", model: editing.model, input: { name: value(valueEditor, "valueName").value } }),
    },
    renameEnumValue: {
      form: valueEditor, labels: ["Rename value", "Renaming…"], preview: updateValuePreview,
      prepare: (next) => {
        valueEditor.querySelector("h2").textContent = `Rename ${next.field} in ${next.model}`;
        value(valueEditor, "valueName").value = next.field;
      },
      collect: () => ({
        type: "renameEnumValue", model: editing.model, fieldName: editing.field,
        input: { name: value(valueEditor, "valueName").value, keepDatabaseName: value(valueEditor, "keepDatabaseName").checked },
      }),
    },
    addIndex: {
      form: indexEditor, labels: ["Add index", "Adding…"], prepare: prepareIndexEditor, preview: updateIndexPreview,
      collect: () => ({ type: "addIndex", model: editing.model, input: { kind: value(indexEditor, "kind").value, fields: editing.order } }),
    },
    createRelation: {
      form: relationEditor, labels: ["Create relation", "Creating…"], prepare: prepareRelationEditor, preview: updateRelationPreview,
      collect: () => ({ type: "createRelation", input: collectRelation() }),
    },
  };

  // --- Editor lifecycle -----------------------------------------------------------------------

  function markEditingRow() {
    for (const row of diagram.querySelectorAll(".field-row[data-editing]")) {
      row.removeAttribute("data-editing");
    }
    if (editing?.kind === "editField" || editing?.kind === "renameEnumValue") {
      findRow(editing.model, editing.field)?.setAttribute("data-editing", "");
    }
    updateTools();
  }

  // The rail's lower group acts on the selected card, so it only shows what fits that card.
  function updateTools() {
    const kind = cardKind(selectedTable);
    const isTable = kind === "table";
    const isEnum = kind === "enum";
    const tools = [
      [addColumnButton, isTable || isEnum, isEnum ? `Add value to ${selectedTable}` : `Add column to ${selectedTable}`,
        (isEnum ? editing?.kind === "addEnumValue" : editing?.kind === "addField") && editing.model === selectedTable],
      [addRelationButton, isTable, `Add relation from ${selectedTable}`, editing?.kind === "createRelation" && editing.model === selectedTable],
      [addIndexButton, isTable, `Add index to ${selectedTable}`, editing?.kind === "addIndex" && editing.model === selectedTable],
    ];
    for (const [button, visible, label, expanded] of tools) {
      button.hidden = !visible;
      button.setAttribute("aria-label", label);
      button.title = label;
      button.setAttribute("aria-expanded", String(Boolean(expanded)));
    }
    contextDivider.hidden = !isTable && !isEnum;
    addColumnButton.setAttribute("aria-controls", isEnum ? "value-editor" : "field-editor");
    newTableButton.setAttribute("aria-expanded", String(editing?.kind === "createTable"));
    newEnumButton.setAttribute("aria-expanded", String(editing?.kind === "createEnum"));
  }

  function openEditor(next, row) {
    cancelDelete();
    editing = next;
    const editor = editors[next.kind];
    for (const form of forms) {
      form.hidden = form !== editor.form;
    }
    editor.form.reset();
    showError(formError(editor.form));
    editor.form.querySelector('button[type="submit"]').textContent = editor.labels[0];
    if (next.kind === "addIndex") {
      next.order = [];
    }
    editor.prepare?.(next, row);
    editor.preview();
    const first = next.kind === "createRelation" && next.target
      ? editor.form.querySelector('input[name="kind"]:checked')
      : editor.form.querySelector("input:not([type=checkbox]), select, textarea");
    first?.focus();
    if (next.kind === "editField" || next.kind === "renameTable" || next.kind === "renameEnumValue") {
      first?.select?.();
    }
    markEditingRow();
  }

  function closeEditor(restoreFocus = true) {
    const previous = editing;
    editing = undefined;
    clearTimeout(relationPreviewTimer);
    for (const form of forms) {
      form.hidden = true;
    }
    markEditingRow();
    if (!previous || !restoreFocus) {
      return;
    }
    const card = cards.get(previous.model);
    const triggers = {
      createTable: newTableButton,
      createEnum: newEnumButton,
      editField: findRow(previous.model, previous.field)?.querySelector(".edit-field"),
      renameEnumValue: findRow(previous.model, previous.field)?.querySelector(".edit-field"),
      renameTable: card?.querySelector(".rename-table"),
      createRelation: addRelationButton.hidden ? undefined : addRelationButton,
      addIndex: addIndexButton.hidden ? undefined : addIndexButton,
    };
    const trigger = triggers[previous.kind] ?? (addColumnButton.hidden ? undefined : addColumnButton) ?? card;
    (trigger ?? viewport).focus({ preventScroll: true });
  }

  function setSaving(next) {
    saving = next;
    if (!editing) {
      return;
    }
    const { form, labels } = editors[editing.kind];
    form.querySelector("fieldset").disabled = next;
    for (const button of form.querySelectorAll(".field-actions button")) {
      button.disabled = next;
    }
    form.setAttribute("aria-busy", String(next));
    form.querySelector('button[type="submit"]').textContent = labels[next ? 1 : 0];
  }

  // After creating or renaming a table or enum, select its card; a new table continues into Add column.
  function openPendingSelection() {
    const card = cards.get(pendingSelection?.name);
    if (!card) {
      return;
    }
    const { openAddColumn } = pendingSelection;
    pendingSelection = undefined;
    card.focus({ preventScroll: true });
    if (openAddColumn) {
      openEditor({ kind: "addField", model: card.dataset.model });
    }
  }

  function confirmDelete(row) {
    cancelDelete();
    const card = row.closest("[data-model]");
    const isEnum = card.dataset.kind === "enum";
    const isRelation = row.dataset.relation === "true";
    confirming = { model: card.dataset.model, field: row.dataset.field, kind: isEnum ? "deleteEnumValue" : "deleteField", busy: false };
    row.setAttribute("data-confirming", "");
    const prompt = document.createElement("span");
    prompt.className = "field-confirm";
    prompt.innerHTML = `
      <span class="field-confirm-text">${isEnum ? "Delete value?" : isRelation ? "Remove relation?" : "Delete column?"}</span>
      <button type="button" class="danger confirm-delete">${isRelation ? "Remove" : "Delete"}</button>
      <button type="button" class="cancel-delete">Cancel</button>
    `;
    row.querySelector("dd").append(prompt);
    prompt.querySelector(".cancel-delete").focus({ preventScroll: true });
  }

  function cancelDelete(restoreFocus = false) {
    const row = confirming && findRow(confirming.model, confirming.field);
    confirming = undefined;
    if (row) {
      row.removeAttribute("data-confirming");
      row.querySelector(".field-confirm")?.remove();
      if (restoreFocus) {
        row.querySelector(".delete-field")?.focus({ preventScroll: true });
      }
    }
  }

  viewport.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    const card = button?.closest("[data-model]");
    const row = button?.closest(".field-row");
    if (!button) {
      return;
    }
    if (button.matches(".cancel-delete")) {
      cancelDelete(true);
    } else if (button.matches(".confirm-delete")) {
      if (confirming && !confirming.busy) {
        confirming.busy = true;
        for (const control of row.querySelectorAll(".field-confirm button")) {
          control.disabled = true;
        }
        vscode.postMessage({ type: confirming.kind, model: confirming.model, fieldName: confirming.field });
      }
    } else if (button.matches(".delete-index")) {
      const indexRow = button.closest(".index-row");
      button.disabled = true;
      indexRow.querySelector(".index-error")?.remove();
      vscode.postMessage({ type: "deleteIndex", model: card.dataset.model, fieldName: indexRow.dataset.index });
    } else if (saving) {
      return;
    } else if (button === newTableButton) {
      openEditor({ kind: "createTable" });
    } else if (button === newEnumButton) {
      openEditor({ kind: "createEnum" });
    } else if (button === addColumnButton) {
      const kind = cardKind(selectedTable) === "enum" ? "addEnumValue" : "addField";
      if (editing?.kind === kind && editing.model === selectedTable) {
        editors[kind].form.querySelector("input")?.focus();
      } else if (cards.has(selectedTable)) {
        openEditor({ kind, model: selectedTable });
      }
    } else if (button === addRelationButton && cards.has(selectedTable)) {
      openEditor({ kind: "createRelation", model: selectedTable });
    } else if (button === addIndexButton && cards.has(selectedTable)) {
      openEditor({ kind: "addIndex", model: selectedTable });
    } else if (button.matches(".connect-handle")) {
      if (suppressHandleClick) {
        suppressHandleClick = false;
      } else {
        openEditor({ kind: "createRelation", model: card.dataset.model });
      }
    } else if (button.matches(".rename-table")) {
      openEditor({ kind: "renameTable", model: card.dataset.model });
    } else if (button.matches(".edit-field")) {
      const kind = card.dataset.kind === "enum" ? "renameEnumValue" : "editField";
      openEditor({ kind, model: card.dataset.model, field: row.dataset.field, kept: row.dataset.kept }, row);
    } else if (button.matches(".delete-field")) {
      confirmDelete(row);
    }
  });

  viewport.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && confirming && !confirming.busy && event.target.closest("[data-confirming]")) {
      event.preventDefault();
      cancelDelete(true);
    }
  });

  for (const form of forms) {
    form.querySelector(".cancel-editor").addEventListener("click", () => closeEditor());
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        event.stopPropagation();
        closeEditor();
      }
    });
    form.addEventListener("input", (event) => {
      if (!editing || editors[editing.kind].form !== form) {
        return;
      }
      // The relation form's error comes from its live preview, so it is not cleared on every keystroke.
      if (form !== relationEditor) {
        showError(formError(form));
      }
      if (form === relationEditor) {
        if (["fieldName", "foreignKey", "backName"].includes(event.target.name)) {
          // Clearing a name hands it back to the suggestions.
          if (event.target.value) {
            event.target.dataset.edited = "true";
          } else {
            delete event.target.dataset.edited;
          }
        }
        suggestRelationNames();
      }
      if (form === indexEditor && event.target.type === "checkbox") {
        editing.order = event.target.checked
          ? [...editing.order, event.target.value]
          : editing.order.filter((name) => name !== event.target.value);
      }
      editors[editing.kind].preview();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!editing || editors[editing.kind].form !== form || saving) {
        return;
      }
      const message = editors[editing.kind].collect();
      showError(formError(form));
      setSaving(true);
      vscode.postMessage(message);
    });
  }

  function handleEditResult({ kind, error }) {
    if (kind === "deleteField" && relationMenu?.busy) {
      finishRelationRemoval(error);
      return;
    }
    if (kind === "deleteField" || kind === "deleteEnumValue") {
      const row = confirming && findRow(confirming.model, confirming.field);
      if (row && error) {
        confirming.busy = false;
        row.querySelector(".field-confirm-text").textContent = error;
        row.querySelector(".confirm-delete").remove();
        row.querySelector(".cancel-delete").disabled = false;
        row.querySelector(".cancel-delete").focus({ preventScroll: true });
      } else {
        confirming = undefined;
      }
      return;
    }
    if (kind === "deleteIndex") {
      const button = diagram.querySelector(".delete-index:disabled");
      if (button && error) {
        button.disabled = false;
        const message = document.createElement("span");
        message.className = "index-error editor-error";
        message.setAttribute("role", "alert");
        message.textContent = error;
        button.closest(".index-row").append(message);
      }
      return;
    }
    if (!saving || editing?.kind !== kind) {
      return;
    }
    setSaving(false);
    if (error) {
      showError(formError(editors[kind].form), error);
      editors[kind].form.querySelector("input:not([type=checkbox]), select")?.focus();
      return;
    }
    if (kind === "createTable") {
      pendingSelection = { name: tableName.value, openAddColumn: true };
      closeEditor(false);
      openPendingSelection();
    } else if (kind === "createEnum") {
      pendingSelection = { name: value(enumEditor, "enumName").value };
      closeEditor(false);
      openPendingSelection();
    } else if (kind === "renameTable") {
      // Carry the card's position and selection over to its new name.
      const from = editing.model;
      const to = value(renameTableEditor, "tableName").value;
      if (offsets.has(from)) {
        offsets.set(to, offsets.get(from));
        offsets.delete(from);
        const offset = offsets.get(to);
        cards.get(to)?.style.setProperty("translate", `${offset.x}px ${offset.y}px`);
      }
      if (selectedTable === from) {
        selectedTable = to;
        cards.get(to)?.setAttribute("data-selected", "");
      }
      saveLayout();
      scheduleRedraw();
      pendingSelection = { name: to };
      closeEditor(false);
      openPendingSelection();
    } else {
      if (kind === "editField" || kind === "renameEnumValue") {
        editing.field = (kind === "editField" ? fieldName : value(valueEditor, "valueName")).value;
      }
      closeEditor();
    }
  }

  // --- Remove relation: click or press Enter on a line ------------------------------------------

  let relationMenu;

  function closeRelationMenu(restoreFocus = false) {
    if (!relationMenu) {
      return;
    }
    const { element, hit } = relationMenu;
    relationMenu = undefined;
    element.remove();
    hit.removeAttribute("data-open");
    hit.setAttribute("aria-expanded", "false");
    if (restoreFocus && hit.isConnected) {
      hit.focus({ preventScroll: true });
    }
  }

  // Opens a small menu next to the line. It names every column the removal takes out, or why
  // this relation has to be changed in the schema file instead.
  function openRelationMenu(hit, clientX, clientY) {
    closeRelationMenu();
    const { relationSource: source, relationField: field, relationTarget: target, parts, locked } = hit.dataset;
    const element = document.createElement("div");
    element.className = "relation-menu";
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-label", `Relation ${source}.${field}`);

    const title = document.createElement("p");
    title.className = "relation-menu-title";
    title.textContent = `${source}.${field} → ${target}`;
    const note = document.createElement("p");
    note.className = "relation-menu-note";
    note.textContent = locked ?? `Removes ${parts.replace(/, ([^,]*)$/, " and $1")}. Undo with Ctrl+Z.`;
    const error = document.createElement("p");
    error.className = "editor-error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const actions = document.createElement("div");
    actions.className = "relation-menu-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = locked ? "Close" : "Cancel";
    cancel.addEventListener("click", () => closeRelationMenu(true));
    actions.append(cancel);
    if (!locked) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "Remove relation";
      remove.addEventListener("click", () => {
        if (relationMenu?.busy || saving) {
          return;
        }
        relationMenu.busy = true;
        remove.disabled = true;
        cancel.disabled = true;
        remove.textContent = "Removing…";
        error.hidden = true;
        vscode.postMessage({ type: "deleteField", model: source, fieldName: field });
      });
      actions.append(remove);
    }
    element.append(title, note, error, actions);
    element.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !relationMenu?.busy) {
        event.preventDefault();
        event.stopPropagation();
        closeRelationMenu(true);
      }
    });

    viewport.append(element);
    // Place it beside the pointer (or the line's middle), kept inside the canvas.
    const view = viewport.getBoundingClientRect();
    const size = element.getBoundingClientRect();
    const left = Math.min(Math.max(8, clientX - view.left + 12), view.width - size.width - 8);
    const top = Math.min(Math.max(8, clientY - view.top + 12), view.height - size.height - 8);
    element.style.left = `${left + viewport.scrollLeft}px`;
    element.style.top = `${top + viewport.scrollTop}px`;

    hit.setAttribute("data-open", "");
    hit.setAttribute("aria-expanded", "true");
    relationMenu = { element, hit, error, busy: false };
    cancel.focus({ preventScroll: true });
  }

  // Called from handleEditResult when the removal came from the menu.
  function finishRelationRemoval(error) {
    if (!error) {
      closeRelationMenu();
      return;
    }
    const { element } = relationMenu;
    relationMenu.busy = false;
    relationMenu.error.textContent = error;
    relationMenu.error.hidden = false;
    for (const button of element.querySelectorAll("button")) {
      button.disabled = false;
    }
    const remove = element.querySelector(".danger");
    if (remove) {
      remove.textContent = "Remove relation";
    }
  }

  viewport.addEventListener("click", (event) => {
    const hit = event.target.closest?.(".relation-hit");
    if (hit) {
      openRelationMenu(hit, event.clientX, event.clientY);
    }
  });

  viewport.addEventListener("keydown", (event) => {
    const hit = event.target.closest?.(".relation-hit");
    if (hit && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      const box = hit.getBoundingClientRect();
      openRelationMenu(hit, box.left + box.width / 2, box.top + box.height / 2);
    }
  });

  // Anything that moves the canvas or clicks elsewhere closes the menu, so it never points at the wrong line.
  viewport.addEventListener("pointerdown", (event) => {
    if (relationMenu && !relationMenu.busy && !event.target.closest(".relation-menu, .relation-hit")) {
      closeRelationMenu();
    }
  }, true);
  viewport.addEventListener("wheel", () => {
    if (relationMenu && !relationMenu.busy) {
      closeRelationMenu();
    }
  }, { passive: true });

  // Hit paths follow their visible line after every redraw.
  function syncRelationHits() {
    for (const hit of diagram.querySelectorAll(".relation-hit")) {
      const line = diagram.querySelector(
        `path[data-source="${CSS.escape(hit.dataset.relationSource)}"][data-field="${CSS.escape(hit.dataset.relationField)}"]`,
      );
      const d = line?.getAttribute("d");
      if (d) {
        hit.setAttribute("d", d);
      }
    }
  }

  // --- Connector drag: from the selected table's handle onto another table ----------------

  function connectLine() {
    return diagram.querySelector(".connect-line");
  }

  function endConnecting() {
    if (!connecting) {
      return;
    }
    cards.get(connecting.target)?.removeAttribute("data-drop-target");
    connectLine()?.removeAttribute("data-active");
    connecting = undefined;
  }

  viewport.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(".connect-handle");
    if (!handle || event.button !== 0 || saving) {
      return;
    }
    event.preventDefault();
    connecting = {
      pointerId: event.pointerId,
      source: handle.closest("[data-model]").dataset.model,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    handle.setPointerCapture(event.pointerId);
  });

  viewport.addEventListener("pointermove", (event) => {
    if (connecting?.pointerId !== event.pointerId) {
      return;
    }
    if (!connecting.moved && Math.hypot(event.clientX - connecting.startX, event.clientY - connecting.startY) < 4) {
      return;
    }
    connecting.moved = true;
    const box = diagram.getBoundingClientRect();
    const handle = cards.get(connecting.source)?.querySelector(".connect-handle").getBoundingClientRect();
    const line = connectLine();
    if (handle && line) {
      const x1 = (handle.left + handle.width / 2 - box.left) / zoom;
      const y1 = (handle.top + handle.height / 2 - box.top) / zoom;
      line.setAttribute("d", `M ${x1} ${y1} L ${(event.clientX - box.left) / zoom} ${(event.clientY - box.top) / zoom}`);
      line.setAttribute("data-active", "");
    }
    const hovered = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-kind="table"]')?.dataset.model;
    const target = hovered === connecting.source ? undefined : hovered;
    if (target !== connecting.target) {
      cards.get(connecting.target)?.removeAttribute("data-drop-target");
      cards.get(target)?.setAttribute("data-drop-target", "");
      connecting.target = target;
    }
  });

  const finishConnecting = (event) => {
    if (connecting?.pointerId !== event.pointerId) {
      return;
    }
    const { moved, source, target } = connecting;
    endConnecting();
    if (moved) {
      // The click that follows a drag must not also open the form a second time.
      suppressHandleClick = true;
      setTimeout(() => {
        suppressHandleClick = false;
      }, 0);
      if (target && event.type === "pointerup") {
        openEditor({ kind: "createRelation", model: source, target });
      }
    }
  };
  viewport.addEventListener("pointerup", finishConnecting);
  viewport.addEventListener("pointercancel", finishConnecting);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && connecting) {
      event.preventDefault();
      endConnecting();
    }
  });

  const groupedPaths = new Map();
  const layout = vscode.getState();
  const offsets = new Map(layout?.cards);
  if (layout?.pan) {
    offsets.set(undefined, layout.pan);
    diagram.style.translate = `${layout.pan.x}px ${layout.pan.y}px`;
    viewport.style.backgroundPosition = `${layout.pan.x}px ${layout.pan.y}px`;
  }
  const minZoom = 0.25;
  const maxZoom = 2;
  let zoom = Math.min(maxZoom, Math.max(minZoom, Number(layout?.zoom) || 1));
  const zoomInButton = document.querySelector(".zoom-in-button");
  const zoomOutButton = document.querySelector(".zoom-out-button");
  const zoomResetButton = document.querySelector(".zoom-reset-button");
  let selectedTable = layout?.selectedTable;
  let shownSqlTable;
  let revision = 0;
  let activeCard;
  let drag;
  let redrawFrame;

  function redraw() {
    if (groupedPaths.size === 0) {
      return;
    }
    // Screen rectangles are scaled; convert them back to the diagram's own coordinates.
    const box = diagram.getBoundingClientRect();
    const origin = { left: 0, top: 0 };
    const bounds = new Map(
      Array.from(cards, ([model, card]) => {
        const rect = card.getBoundingClientRect();
        return [model, {
          left: (rect.left - box.left) / zoom,
          top: (rect.top - box.top) / zoom,
          right: (rect.right - box.left) / zoom,
          bottom: (rect.bottom - box.top) / zoom,
          width: rect.width / zoom,
          height: rect.height / zoom,
        }];
      }),
    );

    for (const group of groupedPaths.values()) {
      group.forEach((path, index) => {
        const source = bounds.get(path.dataset.source);
        const target = bounds.get(path.dataset.target);
        const position = (index + 1) / (group.length + 1);

        if (source === target) {
          const x = source.left - origin.left + source.width * position;
          const y = source.top - origin.top;
          path.setAttribute(
            "d",
            `M ${x - 9} ${y} C ${x - 9} ${y - 18}, ${x + 9} ${y - 18}, ${x + 9} ${y}`,
          );
        } else if (source.bottom <= target.top || target.bottom <= source.top) {
          const targetIsBelow = target.top > source.top;
          const x1 = source.left - origin.left + source.width * position;
          const x2 = target.left - origin.left + target.width * position;
          const y1 = (targetIsBelow ? source.bottom : source.top) - origin.top;
          const y2 = (targetIsBelow ? target.top : target.bottom) - origin.top;
          path.setAttribute("d", `M ${x1} ${y1} L ${x2} ${y2}`);
        } else {
          const targetIsRight = target.left > source.left;
          const x1 = (targetIsRight ? source.right : source.left) - origin.left;
          const x2 = (targetIsRight ? target.left : target.right) - origin.left;
          const y1 = source.top - origin.top + source.height * position;
          const y2 = target.top - origin.top + target.height * position;
          path.setAttribute("d", `M ${x1} ${y1} L ${x2} ${y2}`);
        }
      });
    }
    syncRelationHits();
  }

  function scheduleRedraw() {
    if (redrawFrame === undefined) {
      redrawFrame = requestAnimationFrame(() => {
        redrawFrame = undefined;
        redraw();
      });
    }
  }

  function move(element, x, y) {
    const model = element.dataset.model;
    offsets.set(model, { x, y });
    element.style.translate = `${x}px ${y}px`;
    if (element === diagram) {
      viewport.style.backgroundPosition = `${x}px ${y}px`;
    } else {
      if (activeCard !== model) {
        cards.get(activeCard)?.removeAttribute("data-active");
        element.setAttribute("data-active", "");
        activeCard = model;
      }
      scheduleRedraw();
    }
  }

  function applyZoom() {
    diagram.style.scale = zoom === 1 ? "" : String(zoom);
    viewport.style.backgroundSize = `${20 * zoom}px ${20 * zoom}px`;
    zoomResetButton.textContent = `${Math.round(zoom * 100)}%`;
    zoomInButton.disabled = zoom >= maxZoom;
    zoomOutButton.disabled = zoom <= minZoom;
  }

  // Zoom keeps the point under (x, y), in viewport coordinates, where it is on screen.
  function setZoom(nextZoom, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    const next = Math.min(maxZoom, Math.max(minZoom, Math.round(nextZoom * 100) / 100));
    if (next === zoom) {
      return;
    }
    const pan = offsets.get(undefined) ?? { x: 0, y: 0 };
    const pointX = x - diagram.offsetLeft;
    const pointY = y - diagram.offsetTop;
    const ratio = next / zoom;
    zoom = next;
    move(diagram, pointX - (pointX - pan.x) * ratio, pointY - (pointY - pan.y) * ratio);
    applyZoom();
    saveLayout();
    scheduleRedraw();
  }

  function saveLayout() {
    vscode.setState({
      zoom,
      pan: offsets.get(undefined),
      cards: [...offsets].filter(([model]) => model !== undefined),
      sqlOpen: !sqlPanel.hidden,
      selectedTable,
    });
  }

  function showSqlStatus(message, isError = false) {
    sqlStatus.hidden = !message;
    sqlStatus.textContent = message ?? "";
    sqlStatus.toggleAttribute("data-error", isError);
  }

  function showSqlSections(visible) {
    sqlChangesSection.hidden = !visible;
    sqlDefinitionSection.hidden = !visible;
  }

  function requestTableSql() {
    if (sqlPanel.hidden) {
      return;
    }
    sqlTitle.textContent = selectedTable ? `SQL for ${selectedTable}` : "SQL preview";
    if (shownSqlTable !== selectedTable) {
      shownSqlTable = undefined;
      showSqlSections(false);
    }
    if (!selectedTable) {
      showSqlStatus("Select a table to see its SQL.");
    } else if (cardKind(selectedTable) === "enum") {
      showSqlStatus("Enums appear in the SQL of the tables that use them.");
      showSqlSections(false);
    } else if (!cards.has(selectedTable)) {
      showSqlStatus(`${selectedTable} is no longer in the schema.`);
      showSqlSections(false);
    } else {
      showSqlStatus("Generating SQL…");
      vscode.postMessage({ type: "previewTableSql", model: selectedTable });
    }
  }

  function highlightRelationships() {
    for (const path of diagram.querySelectorAll("path[data-source]")) {
      const active = selectedTable !== undefined &&
        (path.dataset.source === selectedTable || path.dataset.target === selectedTable);
      path.toggleAttribute("data-highlighted", active);
      path.setAttribute("marker-end", `url(#relationship-arrow${active ? "-active" : ""})`);
      if (active) {
        // Later SVG children paint on top, so highlighted lines are never hidden by dimmed ones.
        path.parentNode.append(path);
      }
    }
    diagram.toggleAttribute("data-has-selection", cards.has(selectedTable));
  }


  function selectTable(model) {
    if (model === selectedTable) {
      return;
    }
    cards.get(selectedTable)?.removeAttribute("data-selected");
    selectedTable = model;
    cards.get(model)?.setAttribute("data-selected", "");
    highlightRelationships();
    // An open Add column form follows the selection, keeping what was typed.
    if (editing?.kind === "addField" && !saving && cardKind(model) === "table") {
      editing.model = model;
      fieldEditorTitle.textContent = `Add column to ${model}`;
    }
    updateTools();
    saveLayout();
    requestTableSql();
  }

  function renderTableList() {
    if (!tableNavigator.open) {
      return;
    }

    const focused = document.hasFocus() ? document.activeElement : null;
    const focusedName = tableList.contains(focused) ? focused.dataset.table : undefined;
    const query = tableSearch.value.trim().toLowerCase();
    const results = tableEntries.filter(({ name, databaseName }) =>
      name.toLowerCase().includes(query) || databaseName?.toLowerCase().includes(query),
    );
    let nextFocus;
    const items = results.map(({ name, databaseName, note }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.table = name;
      button.textContent = name;
      if (databaseName || note) {
        const mapping = document.createElement("span");
        mapping.className = "table-nav-database-name";
        mapping.textContent = databaseName ?? note;
        button.append(mapping);
      }
      if (name === selectedTable) {
        button.setAttribute("aria-current", "true");
      }
      if (name === focusedName) {
        nextFocus = button;
      }
      item.append(button);
      return item;
    });
    tableList.replaceChildren(...items);
    tableListEmpty.hidden = results.length > 0;
    tableListEmpty.textContent = tableEntries.length === 0 ? "No tables in this schema." : "No matching tables.";
    if (focusedName !== undefined) {
      (nextFocus ?? tableSearch).focus({ preventScroll: true });
    }
  }

  function focusTable(model) {
    const card = cards.get(model);
    if (!card) {
      return;
    }

    tableNavigator.open = false;
    selectTable(model);
    const view = viewport.getBoundingClientRect();
    const bounds = card.getBoundingClientRect();
    const pan = offsets.get(undefined) ?? { x: 0, y: 0 };
    move(
      diagram,
      pan.x + view.left - bounds.left + Math.max(12, (view.width - bounds.width) / 2),
      pan.y + view.top - bounds.top + Math.max(12, (view.height - bounds.height) / 2),
    );
    card.focus({ preventScroll: true });
    saveLayout();
  }

  tableNavigator.addEventListener("toggle", () => {
    if (tableNavigator.open) {
      renderTableList();
      tableSearch.focus();
      tableSearch.select();
    }
  });
  tableSearch.addEventListener("input", renderTableList);
  tableList.addEventListener("click", (event) => {
    const item = event.target.closest("button[data-table]");
    if (item) {
      focusTable(item.dataset.table);
    }
  });
  tableNavigator.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && tableNavigator.open) {
      event.preventDefault();
      event.stopPropagation();
      tableNavigator.open = false;
      tableNavigator.querySelector("summary").focus();
      return;
    }
    const searching = event.target === tableSearch;
    if (!searching && !tableList.contains(event.target)) {
      return;
    }
    if (searching && event.key === "Enter") {
      const first = tableList.querySelector("button");
      if (first) {
        event.preventDefault();
        focusTable(first.dataset.table);
      }
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const buttons = Array.from(tableList.querySelectorAll("button"));
      const index = buttons.indexOf(event.target);
      let next = buttons[index + 1];
      if (event.key === "ArrowUp") {
        next = index < 0 ? buttons.at(-1) : buttons[index - 1] ?? tableSearch;
      }
      if (next) {
        event.preventDefault();
        next.focus();
      }
    }
  });
  tableNavigator.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !tableNavigator.contains(event.relatedTarget)) {
      tableNavigator.open = false;
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (tableNavigator.open && !tableNavigator.contains(event.target)) {
      tableNavigator.open = false;
    }
  });

  function setSqlPanelOpen(open) {
    sqlPanel.hidden = !open;
    previewSql.setAttribute("aria-pressed", String(open));
    saveLayout();
    requestTableSql();
  }

  function showCopyResult(message, copied) {
    clearTimeout(copyResetTimer);
    copySql.toggleAttribute("data-copied", copied);
    copySqlStatus.textContent = message ?? "";
    if (message) {
      copyResetTimer = setTimeout(() => showCopyResult(), 1500);
    }
  }

  copySql.addEventListener("click", () => {
    if (!copySql.disabled) {
      vscode.postMessage({ type: "copySql", text: sqlDefinition.textContent });
    }
  });

  previewSql.addEventListener("click", () => setSqlPanelOpen(sqlPanel.hidden));
  document.querySelector("#close-sql").addEventListener("click", () => {
    setSqlPanelOpen(false);
    previewSql.focus();
  });
  viewport.addEventListener("focusin", (event) => {
    const card = event.target.closest("[data-model]");
    if (card) {
      selectTable(card.dataset.model);
    }
  });

  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag || event.target.closest("button, .relation-hit, .relation-menu")) {
      return;
    }

    const card = event.target.closest("[data-model]");
    const model = card?.dataset.model;
    drag = {
      pointerId: event.pointerId,
      model,
      startX: event.clientX,
      startY: event.clientY,
      offset: offsets.get(model) ?? { x: 0, y: 0 },
    };
    event.preventDefault();
    (card ?? viewport).focus({ preventScroll: true });
    viewport.setPointerCapture(event.pointerId);
    viewport.setAttribute("data-dragging", "");
  });

  viewport.addEventListener("pointermove", (event) => {
    if (drag?.pointerId === event.pointerId) {
      const element = drag.model === undefined ? diagram : cards.get(drag.model);
      if (element) {
        // Cards move in diagram coordinates, so pointer distance shrinks or grows with zoom.
        const scale = element === diagram ? 1 : zoom;
        move(
          element,
          drag.offset.x + (event.clientX - drag.startX) / scale,
          drag.offset.y + (event.clientY - drag.startY) / scale,
        );
      }
    }
  });

  const endDrag = (event) => {
    if (drag?.pointerId === event.pointerId) {
      drag = undefined;
      viewport.removeAttribute("data-dragging");
      saveLayout();
    }
  };
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("lostpointercapture", endDrag);

  const arrowOffsets = new Map([
    ["ArrowLeft", [-16, 0]],
    ["ArrowRight", [16, 0]],
    ["ArrowUp", [0, -16]],
    ["ArrowDown", [0, 16]],
  ]);
  viewport.addEventListener("keydown", (event) => {
    const direction = arrowOffsets.get(event.key);
    if (!direction || drag || event.altKey || event.ctrlKey || event.metaKey || event.target.closest("button")) {
      return;
    }

    const element = event.target.closest("[data-model]") ?? diagram;
    const offset = offsets.get(element.dataset.model) ?? { x: 0, y: 0 };
    event.preventDefault();
    move(element, offset.x + direction[0], offset.y + direction[1]);
    saveLayout();
  });

  document.querySelector("#reset-layout").addEventListener("click", () => {
    for (const card of cards.values()) {
      card.style.translate = "";
    }
    offsets.clear();
    diagram.style.translate = "";
    viewport.style.backgroundPosition = "";
    cards.get(activeCard)?.removeAttribute("data-active");
    activeCard = undefined;
    zoom = 1;
    applyZoom();
    saveLayout();
    scheduleRedraw();
  });

  const zoomStep = 1.25;
  zoomInButton.addEventListener("click", () => setZoom(zoom * zoomStep));
  zoomOutButton.addEventListener("click", () => setZoom(zoom / zoomStep));
  zoomResetButton.addEventListener("click", () => setZoom(1));
  viewport.addEventListener("wheel", (event) => {
    if (!event.ctrlKey && !event.metaKey) {
      return;
    }
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    setZoom(
      zoom * Math.exp(-event.deltaY * 0.002),
      event.clientX - rect.left - viewport.clientLeft,
      event.clientY - rect.top - viewport.clientTop,
    );
  }, { passive: false });

  const observer = new ResizeObserver(scheduleRedraw);

  function observeDiagram() {
    observer.disconnect();
    observer.observe(diagram);
    cards.clear();
    for (const card of diagram.querySelectorAll("[data-model]")) {
      const model = card.dataset.model;
      cards.set(model, card);
      const offset = offsets.get(model);
      if (offset) {
        card.style.translate = `${offset.x}px ${offset.y}px`;
      }
      if (model === activeCard) {
        card.setAttribute("data-active", "");
      }
      if (model === selectedTable) {
        card.setAttribute("data-selected", "");
      }
      observer.observe(card);
    }
    tableEntries = [...cards].map(([name, card]) => {
      if (card.dataset.kind === "enum") {
        return { name, databaseName: undefined, note: "enum" };
      }
      const { tableName = name, schemaName = "public" } = card.dataset;
      const databaseName = schemaName !== "public" ? `${schemaName}.${tableName}` : tableName;
      return { name, databaseName: databaseName === name ? undefined : databaseName };
    }).sort((left, right) => tableCollator.compare(left.name, right.name));
    renderTableList();

    groupedPaths.clear();
    for (const path of diagram.querySelectorAll("path[data-source]")) {
      const pair = [path.dataset.source, path.dataset.target].sort().join(":");
      const group = groupedPaths.get(pair) ?? [];
      group.push(path);
      groupedPaths.set(pair, group);
    }
    highlightRelationships();
    redraw();
  }

  window.addEventListener("message", ({ data }) => {
    if (data?.type === "tableSqlInvalidated") {
      requestTableSql();
      return;
    }
    if (data?.type === "tableSql") {
      if (sqlPanel.hidden || data.model !== selectedTable) {
        return;
      }
      if (data.error) {
        shownSqlTable = undefined;
        showSqlSections(false);
        showSqlStatus(data.error, true);
        return;
      }
      shownSqlTable = data.model;
      showSqlStatus();
      sqlChanges.textContent = data.changes || `-- No changes to ${data.model} since opening Database Canvas.`;
      sqlDefinition.textContent = data.definition || "-- Prisma generated no SQL for this table.";
      copySql.disabled = !data.definition;
      showSqlSections(true);
      return;
    }
    if (data?.type === "sqlCopied") {
      showCopyResult(data.error ?? "Copied", !data.error);
      return;
    }
    if (data?.type === "editResult") {
      handleEditResult(data);
      return;
    }
    if (data?.type === "relationPreview") {
      if (editing?.kind === "createRelation" && data.requestId === relationPreviewId) {
        showRelationPreview(data);
      }
      return;
    }
    if (data?.type !== "schemaChanged" || data.revision <= revision) {
      return;
    }

    const focused = document.hasFocus() ? document.activeElement : null;
    const focusedModel = focused?.closest("[data-model]")?.dataset.model;
    const focusedField = focused?.closest(".field-row")?.dataset.field;
    const focusedButton = ["edit-field", "delete-field"].find((name) => focused?.classList.contains(name));
    revision = data.revision;
    diagram.innerHTML = data.html;
    // The re-render replaces the rows, so a pending delete prompt or connector drag is gone.
    confirming = undefined;
    endConnecting();
    closeRelationMenu();
    observeDiagram();
    markEditingRow();
    requestTableSql();

    if (focusedModel !== undefined) {
      const card = cards.get(focusedModel);
      const row = findRow(focusedModel, focusedField);
      const button = focusedButton ? (row ?? card)?.querySelector(`.${focusedButton}`) : undefined;
      (button ?? card ?? viewport).focus({ preventScroll: true });
    }
    if (pendingSelection !== undefined && !saving) {
      openPendingSelection();
    }
  });

  applyZoom();
  observeDiagram();
  updateTools();
  if (layout?.sqlOpen) {
    setSqlPanelOpen(true);
  }
  vscode.postMessage({ type: "schemaReady" });
}
