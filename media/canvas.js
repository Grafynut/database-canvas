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
  const keepDefault = fieldDefault.querySelector("[data-keep]");
  const fieldEditorTitle = fieldEditor.querySelector("h2");
  const fieldPreview = document.querySelector("#field-preview-code");
  const fieldError = document.querySelector("#field-error");
  const renameWarning = document.querySelector("#rename-warning");
  const tableEditor = document.querySelector("#table-editor");
  const newTableButton = document.querySelector(".new-table-button");
  const addColumnButton = document.querySelector(".add-column-button");
  const tableName = tableEditor.elements.namedItem("tableName");
  const tableId = tableEditor.elements.namedItem("idColumn");
  const tablePreview = document.querySelector("#table-preview-code");
  const tableError = document.querySelector("#table-error");
  const submitLabels = {
    addField: ["Add column", "Adding…"],
    editField: ["Save column", "Saving…"],
    createTable: ["Create table", "Creating…"],
  };
  // What the side editor is doing: { kind: "addField" | "editField" | "createTable", model?, field?, kept? }.
  let editing;
  let saving = false;
  // A delete waiting for confirmation in its row: { model, field, busy }.
  let confirming;
  let pendingNewTable;

  function showError(element, message) {
    element.hidden = !message;
    element.textContent = message ?? "";
  }

  function findRow(model, field) {
    return field === undefined
      ? undefined
      : cards.get(model)?.querySelector(`.field-row[data-field="${CSS.escape(field)}"]`);
  }

  function markEditingRow() {
    for (const row of diagram.querySelectorAll(".field-row[data-editing]")) {
      row.removeAttribute("data-editing");
    }
    if (editing?.kind === "editField") {
      findRow(editing.model, editing.field)?.setAttribute("data-editing", "");
    }
    updateTools();
  }

  // Add column works on the selected table, so it only appears while one is selected.
  function updateTools() {
    const hasTable = cards.has(selectedTable);
    addColumnButton.hidden = !hasTable;
    const label = hasTable ? `Add column to ${selectedTable}` : "Add column";
    addColumnButton.setAttribute("aria-label", label);
    addColumnButton.title = label;
    addColumnButton.setAttribute("aria-expanded", String(editing?.kind === "addField" && editing.model === selectedTable));
    newTableButton.setAttribute("aria-expanded", String(editing?.kind === "createTable"));
  }

  function updateFieldPreview() {
    const isList = fieldMode.value === "list";
    for (const option of fieldDefault.options) {
      if (option.value && !("keep" in option.dataset)) {
        const allowed = isList ? option.dataset.list === "true" : option.dataset.types.split(" ").includes(fieldType.value);
        option.disabled = !allowed;
        option.hidden = !allowed;
      }
    }
    if (fieldDefault.selectedOptions[0]?.disabled) {
      fieldDefault.value = "";
    }

    fieldUnique.disabled = isList || fieldType.value === "Json";
    if (fieldUnique.disabled) {
      fieldUnique.checked = false;
    }
    const suffix = fieldMode.selectedOptions[0].dataset.suffix;
    const declaration = [fieldName.value || "columnName", `${fieldType.value}${suffix}`];
    if (fieldDefault.value) {
      declaration.push(`@default(${fieldDefault.value})`);
    }
    if (fieldUnique.checked) {
      declaration.push("@unique");
    }
    if (editing?.kept) {
      declaration.push(editing.kept);
    }
    fieldPreview.textContent = declaration.join(" ");

    const renamed = editing?.kind === "editField" && fieldName.value !== editing.field;
    showError(renameWarning, renamed ? `Renaming drops ${editing.field} and adds a new column. Its data is lost.` : undefined);
  }

  function updateTablePreview() {
    const declaration = tableId.selectedOptions[0].dataset.declaration;
    tablePreview.textContent = `model ${tableName.value || "TableName"} {\n  ${declaration}\n}`;
  }

  function openEditor(next, row) {
    cancelDelete();
    editing = next;
    const isTable = next.kind === "createTable";
    fieldEditor.hidden = isTable;
    tableEditor.hidden = !isTable;
    const form = isTable ? tableEditor : fieldEditor;
    form.querySelector('button[type="submit"]').textContent = submitLabels[next.kind][0];

    if (isTable) {
      tableEditor.reset();
      showError(tableError);
      updateTablePreview();
      tableName.focus();
    } else {
      fieldEditor.reset();
      showError(fieldError);
      keepDefault.hidden = true;
      keepDefault.disabled = true;
      if (next.kind === "editField") {
        fieldEditorTitle.textContent = `Edit ${next.field} in ${next.model}`;
        fieldName.value = next.field;
        fieldType.value = row.dataset.scalar;
        fieldMode.value = row.dataset.mode;
        fieldUnique.checked = row.dataset.unique === "true";
        // A default the form has no preset for, such as autoincrement(), stays selectable as-is.
        const current = row.dataset.default;
        const isPreset = [...fieldDefault.options].some((option) => option.value === current && !("keep" in option.dataset));
        if (current && !isPreset) {
          keepDefault.value = current;
          keepDefault.textContent = `Keep current: ${current}`;
          keepDefault.hidden = false;
          keepDefault.disabled = false;
        }
        fieldDefault.value = current;
      } else {
        fieldEditorTitle.textContent = `Add column to ${next.model}`;
      }
      updateFieldPreview();
      fieldName.focus();
      if (next.kind === "editField") {
        fieldName.select();
      }
    }
    markEditingRow();
  }

  function closeEditor(restoreFocus = true) {
    const previous = editing;
    editing = undefined;
    fieldEditor.hidden = true;
    tableEditor.hidden = true;
    markEditingRow();
    if (!previous || !restoreFocus) {
      return;
    }
    const card = cards.get(previous.model);
    const trigger = previous.kind === "createTable"
      ? newTableButton
      : previous.kind === "editField"
        ? findRow(previous.model, previous.field)?.querySelector(".edit-field") ?? card
        : addColumnButton.hidden ? card : addColumnButton;
    (trigger ?? viewport).focus({ preventScroll: true });
  }

  function setSaving(value) {
    saving = value;
    const form = editing?.kind === "createTable" ? tableEditor : fieldEditor;
    form.querySelector("fieldset").disabled = value;
    for (const button of form.querySelectorAll(".field-actions button")) {
      button.disabled = value;
    }
    form.setAttribute("aria-busy", String(value));
    if (editing) {
      form.querySelector('button[type="submit"]').textContent = submitLabels[editing.kind][value ? 1 : 0];
    }
  }

  // After "Create table", select the new card and continue straight into adding its columns.
  function openPendingTable() {
    const card = cards.get(pendingNewTable);
    if (!card) {
      return;
    }
    pendingNewTable = undefined;
    card.focus({ preventScroll: true });
    openEditor({ kind: "addField", model: card.dataset.model });
  }

  function confirmDelete(row) {
    cancelDelete();
    confirming = { model: row.closest("[data-model]").dataset.model, field: row.dataset.field, busy: false };
    row.setAttribute("data-confirming", "");
    const prompt = document.createElement("span");
    prompt.className = "field-confirm";
    prompt.innerHTML = `
      <span class="field-confirm-text">Delete column?</span>
      <button type="button" class="danger confirm-delete">Delete</button>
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
        vscode.postMessage({ type: "deleteField", model: confirming.model, fieldName: confirming.field });
      }
    } else if (saving) {
      return;
    } else if (button === newTableButton) {
      openEditor({ kind: "createTable" });
    } else if (button === addColumnButton) {
      if (editing?.kind === "addField" && editing.model === selectedTable) {
        fieldName.focus();
      } else if (cards.has(selectedTable)) {
        openEditor({ kind: "addField", model: selectedTable });
      }
    } else if (button.matches(".edit-field")) {
      openEditor({ kind: "editField", model: card.dataset.model, field: row.dataset.field, kept: row.dataset.kept }, row);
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

  for (const form of [fieldEditor, tableEditor]) {
    form.querySelector(".cancel-editor").addEventListener("click", () => closeEditor());
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        event.stopPropagation();
        closeEditor();
      }
    });
  }
  fieldEditor.addEventListener("input", () => {
    showError(fieldError);
    updateFieldPreview();
  });
  tableEditor.addEventListener("input", () => {
    showError(tableError);
    updateTablePreview();
  });

  fieldEditor.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!editing || editing.kind === "createTable" || saving) {
      return;
    }
    const input = {
      name: fieldName.value,
      scalar: fieldType.value,
      mode: fieldMode.value,
      defaultValue: fieldDefault.value,
      unique: fieldUnique.checked,
    };
    showError(fieldError);
    setSaving(true);
    vscode.postMessage({ type: editing.kind, model: editing.model, fieldName: editing.field, input });
  });

  tableEditor.addEventListener("submit", (event) => {
    event.preventDefault();
    if (editing?.kind !== "createTable" || saving) {
      return;
    }
    showError(tableError);
    setSaving(true);
    vscode.postMessage({ type: "createTable", input: { name: tableName.value, idColumn: tableId.value } });
  });

  function handleEditResult({ kind, error }) {
    if (kind === "deleteField") {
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
    if (!saving || editing?.kind !== kind) {
      return;
    }
    setSaving(false);
    if (error) {
      showError(kind === "createTable" ? tableError : fieldError, error);
      (kind === "createTable" ? tableName : fieldName).focus();
    } else if (kind === "createTable") {
      pendingNewTable = tableName.value;
      closeEditor(false);
      openPendingTable();
    } else {
      if (kind === "editField") {
        editing.field = fieldName.value;
      }
      closeEditor();
    }
  }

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
    if (editing?.kind === "addField" && !saving && cards.has(model)) {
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
    const items = results.map(({ name, databaseName }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.table = name;
      button.textContent = name;
      if (databaseName) {
        const mapping = document.createElement("span");
        mapping.className = "table-nav-database-name";
        mapping.textContent = databaseName;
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
    if (event.button !== 0 || drag || event.target.closest("button")) {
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
    if (data?.type !== "schemaChanged" || data.revision <= revision) {
      return;
    }

    const focused = document.hasFocus() ? document.activeElement : null;
    const focusedModel = focused?.closest("[data-model]")?.dataset.model;
    const focusedField = focused?.closest(".field-row")?.dataset.field;
    const focusedButton = ["edit-field", "delete-field"].find((name) => focused?.classList.contains(name));
    revision = data.revision;
    diagram.innerHTML = data.html;
    // The re-render replaces the rows, so a pending delete prompt is gone.
    confirming = undefined;
    observeDiagram();
    markEditingRow();
    requestTableSql();

    if (focusedModel !== undefined) {
      const card = cards.get(focusedModel);
      const row = findRow(focusedModel, focusedField);
      const button = focusedButton ? (row ?? card)?.querySelector(`.${focusedButton}`) : undefined;
      (button ?? card ?? viewport).focus({ preventScroll: true });
    }
    if (pendingNewTable !== undefined && !saving) {
      openPendingTable();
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
