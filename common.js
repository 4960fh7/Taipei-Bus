/** What both pages do with the bus data. */
(() => {
  "use strict";

  // CSS class by route name, for routes that are not commuter buses.
  const CATEGORIES = [
    [/幹線/, "trunk"],
    [/^市民小巴|^小\d/, "local"], // Citizen minibuses and mountain routes.
    [/^F\d|^幸福巴士/, "new-bus"],
    [/^紅/, "red"],
    [/^藍/, "blue"],
    [/^綠/, "green"],
    [/^棕/, "brown"],
    [/^橘/, "orange"],
    [/^黃/, "yellow"],
  ];

  // Lines need more contrast than the labels in the boxes.
  const LINE_COLORS = {
    "": "#6d1fb8",
    trunk: "#111",
    local: "#6abf4b",
    commuter: "#ee6fa4",
    "new-bus": "#3fb0ea",
    red: "#c24a56",
    blue: "#0066b3",
    green: "#00754a",
    brown: "#8f5f1f",
    orange: "#f7a823",
    yellow: "#e6b800",
  };

  // Arrival times: status codes of the source.
  const NO_BUS = {
    "-1": "未發車",
    "-2": "交管不停靠",
    "-3": "末班車已過",
    "-4": "今日未營運",
  };
  const SOON = 180; // Seconds.

  const BEARINGS = {
    N: "往北",
    NE: "往東北",
    E: "往東",
    SE: "往東南",
    S: "往南",
    SW: "往西南",
    W: "往西",
    NW: "往西北",
  };

  const { routes, commuter } = window.BUS_DATA;
  const commuterRoutes = new Set(commuter); // Based on official categories.

  function routeClass(index) {
    if (commuterRoutes.has(index)) return "commuter";
    return (
      CATEGORIES.find(([pattern]) => pattern.test(routes[index]))?.[1] ?? ""
    );
  }

  function createRoute(tag, index) {
    const element = document.createElement(tag);
    element.textContent = routes[index];
    element.className = `route ${routeClass(index)}`;
    return element;
  }

  function createRouteList(served) {
    const list = document.createElement("ul");
    list.className = "routes";
    list.append(...served.map(({ route }) => createRoute("li", route)));
    return list;
  }

  /**
   * Text and urgency of an arrival, see getArrival in live.js.
   *
   * @param {number|null} seconds
   * @param {string} state State of the live mode.
   */
  function describeArrival(seconds, state) {
    if (seconds === null) {
      const text = state === "loading" ? "⋯" : "無資料";
      return { text, urgency: "none", isStatus: true };
    }
    if (seconds < 0) {
      const text = NO_BUS[seconds] ?? "無資料";
      return { text, urgency: "none", isStatus: true };
    }
    const urgency = seconds < SOON ? "soon" : "later";
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    let text = `${minutes} 分`;
    if (seconds === 0) text = "進站中";
    else if (minutes === 0) text = "即將進站";
    else if (hours > 0) text = `${hours} 小時 ${minutes % 60} 分`;
    return { text, urgency, isStatus: false };
  }

  // Directions in the texts about buffer zones, such as "(往)" or "返程:".
  const WAY = /\(([去往返][^()]{0,4})\)|([去往返]程)[:：]?/y;
  const WAY_NAMES = { 去: "去程", 往: "去程", 往程: "去程", 返: "返程" };
  const NUMBER = /\d\.(?!\d)/y;
  // Some texts give the fares between places, which belong together.
  const FARE = /段票(?![^(]*\))/;

  /**
   * Split the text about the buffer zones of a route: one for every zone or
   * boundary, each with its direction. The source has no fixed format.
   *
   * @param {string} text Such as "(往)A－B、(返)C" or "1.A-B 2.C".
   * @returns {string[]} Such as ["去程：A－B", "返程：C"].
   */
  function splitZones(text) {
    const separator = FARE.test(text) ? /；/ : /[、，,；;\s]/;
    const source = text
      .replace(/[「」]/g, "")
      .replace(/\s*([-－─～→–—])\s*/g, "$1");
    const zones = [];
    let way = "";
    let zone = "";
    let depth = 0; // Of brackets.
    const finish = (own) => {
      // Such as "往程(A-B)", but not "A(B)-C(D)".
      const name = zone.replace(/^\(((?:[^()]|\([^()]*\))*)\)$/, "$1").trim();
      if (name !== "") zones.push(own === "" ? name : `${own}：${name}`);
      zone = "";
    };
    const match = (pattern, at) => {
      pattern.lastIndex = at;
      return pattern.exec(source);
    };
    let at = 0;
    while (at < source.length) {
      const found = depth === 0 ? match(WAY, at) : null;
      const number = depth === 0 && zone === "" ? match(NUMBER, at) : null;
      if (found !== null) {
        at += found[0].length;
        const name = found[1] ?? found[2];
        const next = WAY_NAMES[name] ?? name;
        const isLast = at === source.length || separator.test(source[at]);
        if (zone !== "" && isLast) {
          finish(next); // Written behind the zone, and only about this one.
        } else {
          finish(way);
          way = next;
        }
      } else if (number !== null) {
        at += number[0].length;
        way = "";
      } else {
        const char = source[at];
        at += 1;
        if (depth === 0 && separator.test(char)) {
          finish(way);
          continue;
        }
        if (char === "(") depth += 1;
        if (char === ")") depth -= 1;
        zone += char;
      }
    }
    finish(way);
    return zones;
  }

  /** Text about the buffer zones of a route, with a line for each on phones. */
  function createZones(text) {
    const zones = splitZones(text);
    if (zones.length < 2) return document.createTextNode(text);
    const whole = document.createElement("span");
    whole.className = "whole";
    whole.textContent = text;
    const lines = document.createElement("span");
    lines.className = "zones"; // style.css shows one of the two.
    for (const zone of zones) {
      const line = document.createElement("span");
      line.textContent = zone;
      lines.append(line);
    }
    const content = document.createDocumentFragment();
    content.append(whole, lines);
    return content;
  }

  /**
   * What the search offers: routes, then stops, both in alphabetical order.
   *
   * @param {{ stations: object[] }[]} stops
   * @param {number} directions Directions of the routes.
   */
  function createOptions(stops, directions) {
    // Numbers sort by value and Chinese by Zhuyin, where supported.
    const { compare } = new Intl.Collator("zh-Hant-TW-u-co-zhuyin", {
      numeric: true,
    });
    const byLabel = (a, b) => compare(a.label, b.label);
    const routeOptions = routes
      .map((name, index) => ({
        type: "route",
        name,
        label: name,
        route: { route: index, directions },
      }))
      .sort(byLabel);
    const stopOptions = stops
      .flatMap(({ stations }, stop) =>
        stations.map(({ name, bearings, served }) => {
          const direction = bearings.map((code) => BEARINGS[code]).join("、");
          const label = direction ? `${name}（${direction}）` : name;
          return { type: "stop", name, label, stop, served };
        }),
      )
      .sort(byLabel);
    return [...routeOptions, ...stopOptions];
  }

  /**
   * What the search for an end of a connection offers: stops, where those of
   * the same name next to each other count as one. The planner walks to the
   * others by itself.
   *
   * @param {{ position: number[], stations: object[] }[]} stops
   * @param {(a: number[], b: number[]) => number} distanceBetween In metres.
   * @param {number} reach Largest distance between two of these stops.
   */
  function createPlaceOptions(stops, distanceBetween, reach) {
    const byName = new Map(); // Name -> groups of options.
    for (const option of createOptions(stops, 0)) {
      if (option.type !== "stop") continue;
      const isNear = (other) =>
        distanceBetween(
          stops[option.stop].position,
          stops[other.stop].position,
        ) <= reach;
      const groups = byName.get(option.name) ?? [];
      const joined = groups.filter((group) => group.some(isNear));
      const rest = groups.filter((group) => !joined.includes(group));
      byName.set(option.name, [...rest, [...joined.flat(), option]]);
    }
    return [...byName.values()].flat().map((group) => {
      // The stop in the middle stands for all of them.
      const spread = ({ stop }) =>
        group.reduce(
          (sum, other) =>
            sum +
            distanceBetween(stops[stop].position, stops[other.stop].position),
          0,
        );
      const { name, stop } = group.reduce((best, option) =>
        spread(option) < spread(best) ? option : best,
      );
      const served = new Map(
        group.flatMap((option) => option.served).map((s) => [s.route, s]),
      );
      return { type: "stop", name, label: name, stop, served: [...served.values()] };
    });
  }

  /** Content of a suggestion. */
  function renderOption(option) {
    if (option.type === "route") {
      return createRoute("span", option.route.route);
    }
    const content = document.createDocumentFragment();
    const label = document.createElement("strong");
    label.textContent = option.label;
    // More routes would not fit on the line anyway.
    content.append(label, createRouteList(option.served.slice(0, 12)));
    return content;
  }

  window.busPage = {
    LINE_COLORS,
    routeClass,
    createRoute,
    createRouteList,
    describeArrival,
    createZones,
    createOptions,
    createPlaceOptions,
    renderOption,
  };
})();
