/** Box with the two stops of a connection and the connections between them. */
(() => {
  "use strict";

  const MINUTE = 60;
  const MAIN_LABEL = "主線"; // See scripts/variant_labels.py.
  const HINTS = {
    from: "再點起點的站牌，選「從這裡出發」",
    to: "再點終點的站牌，選「到這裡」",
  };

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
   * @param {(stop: number) => string} input.nameOf
   * @param {(tag: string, route: number) => HTMLElement} input.createRoute
   * @returns {(state: object) => void} Shows { from, to, status, journeys,
   *   selected, time }, where `time` is when the journeys were searched for.
   */
  function createPlanBox({ box, nameOf, createRoute }) {
    function createEnd(label, stop, hint) {
      const name = stop === null ? hint : nameOf(stop);
      const value = create("span", stop === null ? "hint" : "", name);
      return [create("dt", "", label), create("dd", "", value)];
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
      return create(
        "li",
        "ride",
        title,
        create(
          "div",
          "",
          `${about}${formatClock(time, departure)} ${nameOf(stops[0])}　上車`,
        ),
        create(
          "div",
          "",
          `約 ${formatClock(time, arrival)} ${nameOf(stops.at(-1))}　` +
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
      const button = createButton(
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
        item.append(create("ol", "legs", ...steps));
      }
      return item;
    }

    return (state) => {
      const { from, to, status, journeys } = state;
      box.hidden = from === null && to === null;
      if (box.hidden) return;
      const close = createButton("close", "×");
      close.ariaLabel = "關閉路線規劃";
      const swap = createButton("swap", "⇅");
      swap.ariaLabel = "交換起點和終點";
      const ends = create(
        "dl",
        "",
        ...createEnd("起點", from, HINTS.from),
        ...createEnd("終點", to, HINTS.to),
      );
      // The list stays where the user has scrolled it to.
      const top = box.querySelector(".journeys")?.scrollTop ?? 0;
      const list = create(
        "ol",
        "journeys",
        ...journeys.map((journey, i) => createJourney(journey, i, state)),
      );
      const content = [
        create("h2", "", "路線規劃"),
        close,
        create("div", "ends", ends, swap),
      ];
      if (status) content.push(create("p", "status", status));
      if (journeys.length > 0) content.push(list);
      box.replaceChildren(...content);
      list.scrollTop = top;
    };
  }

  window.createPlanBox = createPlanBox;
})();
