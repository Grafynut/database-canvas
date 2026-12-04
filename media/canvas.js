const diagram = document.querySelector(".schema-diagram");

if (diagram) {
  const viewport = diagram.closest(".canvas-viewport");

  const vscode = acquireVsCodeApi();
  viewport.addEventListener("click", (event) => {
    const button = event.target.closest(".add-field");
    if (!button) return;

    const card = button.closest("[data-model]");

    if (card) {
      vscode.postMessage({
        type: "addField",
        model: card.dataset.model,
      });
    }
  });

  const cards = new Map();
  const groupedPaths = new Map();
  const layout = vscode.getState();
  const offsets = new Map(layout?.cards);
  if (layout?.pan) {
    offsets.set(undefined, layout.pan);
    diagram.style.translate = `${layout.pan.x}px ${layout.pan.y}px`;
    viewport.style.backgroundPosition = `${layout.pan.x}px ${layout.pan.y}px`;
  }
  let revision = 0;
  let activeCard;
  let drag;
  let redrawFrame;

  function redraw() {
    if (groupedPaths.size === 0) {
      return;
    }
    const origin = diagram.getBoundingClientRect();
    const bounds = new Map(
      Array.from(cards, ([model, card]) => [
        model,
        card.getBoundingClientRect(),
      ]),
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

  function saveLayout() {
    vscode.setState({
      pan: offsets.get(undefined),
      cards: [...offsets].filter(([model]) => model !== undefined),
    });
  }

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
        move(
          element,
          drag.offset.x + event.clientX - drag.startX,
          drag.offset.y + event.clientY - drag.startY,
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
    saveLayout();
    scheduleRedraw();
  });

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
      observer.observe(card);
    }

    groupedPaths.clear();
    for (const path of diagram.querySelectorAll("path[data-source]")) {
      const pair = [path.dataset.source, path.dataset.target].sort().join(":");
      const group = groupedPaths.get(pair) ?? [];
      group.push(path);
      groupedPaths.set(pair, group);
    }
    redraw();
  }

  window.addEventListener("message", ({ data }) => {
    if (data?.type !== "schemaChanged" || data.revision <= revision) {
      return;
    }

    const focused = document.hasFocus() ? document.activeElement : null;
    const focusedModel = focused?.closest("[data-model]")?.dataset.model;
    revision = data.revision;
    diagram.innerHTML = data.html;
    observeDiagram();

    if (focusedModel !== undefined) {
      const card = cards.get(focusedModel);
      const button = focused.matches(".add-field") ? card?.querySelector(".add-field") : undefined;
      (button ?? card ?? viewport).focus({ preventScroll: true });
    }
  });

  observeDiagram();
  vscode.postMessage({ type: "schemaReady" });
}
