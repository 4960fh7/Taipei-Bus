/** Box with the two stops of a connection and the connections between them. */
(() => {
  "use strict";

  const MINUTE = 60;
  const MAIN_LABEL = "主線"; // See scripts/variant_labels.py.
  const MODES = [
    ["fastest", "最快抵達"],
    ["direct", "一班車直達"],
  ];
  const RADIUS = { min: 100, max: 1500, step: 50 }; // Metres.
  const ENDS = [
    ["from", "起點"],
    ["to", "終點"],
  ];
  const HINT = "輸入站名，或點地圖";

  function create(tag, className, ...content) {
    const element = document.createElement(tag);
    element.className = className;
    element.append(...content);
    return element;
  }

  function createButton(action, ...content) {
    const button = create("button", action, ...content);
    button.type = "button";
    button.dataset.action = action;
    return button;
  }

  function formatMinutes(seconds) {
    const minutes = Math.max(1, Math.round(seconds / MINUTE));
    if (minutes < 60) return `${minutes} 分`;
    return `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分`;
  }

  /** Time of the day in a number of seconds after `time`. */
  function formatClock(time, seconds) {
    return new Date(time + seconds * 1000).toLocaleTimeString("zh-TW", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Taipei",
    });
  }

  /**
   * Create the box.
   *
   * @param {object} input
   * @param {HTMLElement} input.box
   * @param {(place: number|object) => string} input.nameOf Name of a stop, or
   *   of another place.
   * @param {(metres: number) => number} input.walkingTime In seconds.
   * @param {(metres: number) => void} input.onRadius Called while the user
   *   moves the slider.
   * @param {(tag: string, route: number) => HTMLElement} input.createRoute
   * @param {(code: number|null) => string} input.describeStatus Why there is
   *   no bus.
   * @param {(end: string) => void} input.onClear Called when the user has
   *   emptied the field of an end, "from" or "to".
   * @returns {{ render: (state: object) => void, fields: object }} `render`
   *   shows { isOpen, from, to, status, journeys, selected, time, mode,
   *   radius }, where `time` is when the journeys were searched for. `fields`
   *   has the { input, list } of both ends, for createSearch.
   */
  function createPlanBox({
    box,
    nameOf,
    createRoute,
    describeStatus,
    walkingTime,
    onRadius,
    onClear,
  }) {
    /** Row of buttons of which one is pressed. */
    function createChoice(action, label, choices, chosen) {
      const buttons = choices.map(([value, text]) => {
        const button = createButton(action, text);
        button.dataset.value = value;
        button.ariaPressed = String(value === chosen);
        return button;
      });
      const group = create("div", "choice", ...buttons);
      group.role = "group";
      group.ariaLabel = label;
      return group;
    }

    /** Text field of an end with its suggestions. */
    function createField(end, label) {
      const input = create("input", "");
      Object.assign(input, {
        type: "text",
        placeholder: HINT,
        autocomplete: "off",
        spellcheck: false,
        enterKeyHint: "search",
        role: "combobox",
        ariaLabel: label,
        ariaExpanded: "false",
        ariaAutoComplete: "list",
      });
      const list = create("ul", "options scrolls");
      Object.assign(list, {
        id: `${end}-options`,
        role: "listbox",
        ariaLabel: "建議",
        hidden: true,
      });
      input.setAttribute("aria-controls", list.id);
      input.addEventListener("focus", () => input.select());
      input.addEventListener("blur", () => {
        if (input.value.trim() === "" && shown[end] !== null) onClear(end);
        else renderField(end); // Unfinished text does not stay.
      });
      return { input, list, row: create("label", "end", label, input) };
    }

    function renderField(end) {
      const { input } = fields[end];
      if (input === document.activeElement) return;
      input.value = shown[end] === null ? "" : nameOf(shown[end]);
    }

    function createLeg(leg, time, isLast) {
      if (leg.type === "walk") {
        const [start, end] = leg.stops.map(nameOf);
        // The stops of both directions often have the same name.
        const goal = start === end && !isLast ? `另一個「${end}」站牌` : end;
        const text = `步行 ${formatMinutes(leg.seconds)}到${goal}`;
        return create("li", "walk", text);
      }
      const { route, label, stops, terminus, departure, arrival, isLive } = leg;
      const about = isLive ? "" : "約 ";
      const title = create("div", "", createRoute("span", route));
      if (label && label !== MAIN_LABEL) {
        title.append(create("span", "variant", label));
      }
      if (terminus !== null && terminus > 0) {
        const text = `經終點「${nameOf(stops[terminus])}」續開`;
        title.append(create("span", "through", text));
      }
      const start = departure === null ? "" : `${about}${formatClock(time, departure)} `;
      const end = arrival === null ? "" : `約 ${formatClock(time, arrival)} `;
      return create(
        "li",
        "ride",
        title,
        create("div", "", `${start}${nameOf(stops[0])}　上車`),
        create(
          "div",
          "",
          `${end}${nameOf(stops.at(-1))}　` +
            `下車（${stops.length - 1} 站）`,
        ),
      );
    }

    function createJourney(journey, index, { selected, time }) {
      const isSelected = index === selected;
      const { legs, arrival } = journey;
      const rides = legs.filter(({ type }) => type === "bus");
      const routes = create("span", "rides");
      if (rides.length === 0) routes.append("步行");
      for (const { route } of rides) routes.append(createRoute("span", route));
      const { labels = [], departures = [] } = journey;
      if (labels.length > 0) {
        routes.append(create("span", "variant", `限${labels.join("、")}`));
      }
      const button =
        arrival === null
          ? createButton(
              "journey",
              routes,
              create("span", "hint", describeStatus(journey.status)),
            )
          : createButton(
              "journey",
              create("strong", "", formatMinutes(arrival)),
              routes,
              create("span", "clock", `${formatClock(time, arrival)} 到`),
            );
      button.dataset.index = index;
      button.ariaPressed = String(isSelected);
      const item = create("li", "", button);
      if (isSelected) {
        const steps = legs.map((leg, i) =>
          createLeg(leg, time, i === legs.length - 1),
        );
        if (departures.length > 1) {
          const times = departures.map(
            ({ time: seconds, isLive }) =>
              (isLive ? "" : "約 ") + formatClock(time, seconds),
          );
          const text = `接下來的班次：${times.join("、")}`;
          steps.push(create("li", "hint", text));
        }
        item.append(create("ol", "legs", ...steps));
      }
      return item;
    }

    // The fields and the slider have to stay in the document while they are
    // used, so only the rest is created again.
    let shown = { from: null, to: null };
    const fields = Object.fromEntries(
      ENDS.map(([end, label]) => [end, createField(end, label)]),
    );
    const close = createButton("close", "×");
    close.ariaLabel = "關閉路線規劃";
    const swap = createButton("swap", "⇅");
    swap.ariaLabel = "交換起點和終點";
    const rows = create("div", "rows", fields.from.row, fields.to.row);
    const modes = create("div", "");
    const slider = create("input", "");
    Object.assign(slider, { type: "range", ...RADIUS });
    slider.ariaLabel = "步行半徑";
    const distance = create("span", "distance");
    const radiusRow = create("label", "radius-row", "步行", slider, distance);
    const results = create("div", "");
    box.append(
      create("h2", "", "路線規劃"),
      close,
      create("div", "ends", rows, swap),
      fields.from.list,
      fields.to.list,
      modes,
      radiusRow,
      results,
    );
    slider.addEventListener("input", () => onRadius(Number(slider.value)));

    function renderRadius({ mode, radius }) {
      radiusRow.hidden = mode !== "direct";
      slider.value = radius;
      const time = formatMinutes(walkingTime(radius));
      distance.textContent = `${radius} 公尺（${time}）`;
    }

    function renderResults(state) {
      const { status, journeys, mode } = state;
      // The list stays where the user has scrolled it to.
      const top = results.querySelector(".journeys")?.scrollTop ?? 0;
      const content = [];
      if (status) content.push(create("p", "status", status));
      if (journeys.length > 0) {
        if (mode === "direct") {
          const text = `${journeys.length} 條路線可以直達`;
          content.push(create("p", "count", text));
        }
        content.push(
          create(
            "ol",
            "journeys scrolls",
            ...journeys.map((journey, i) => createJourney(journey, i, state)),
          ),
        );
      }
      results.replaceChildren(...content);
      const list = results.querySelector(".journeys");
      if (list) list.scrollTop = top;
    }

    function render(state) {
      shown = { from: state.from, to: state.to };
      for (const [end] of ENDS) renderField(end);
      box.hidden = !state.isOpen;
      if (box.hidden) return;
      modes.replaceChildren(
        createChoice("mode", "規劃方式", MODES, state.mode),
      );
      renderRadius(state);
      renderResults(state);
    }

    return { render, fields };
  }

  window.createPlanBox = createPlanBox;
})();
