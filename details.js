/**
 * Fares, first and last buses and headways below the heading of a diagram.
 *
 * The data comes from scripts/route_info.py: for every route [fare, buffer
 * zone, first and last buses, remarks on them, timetables, remarks on them],
 * with one timetable for every variant, or null if the source does not tell its
 * departures from those of the others. The rows of a timetable are
 * [directions, days, first to last departure, further lines].
 *
 * Fare and buffer zone have a line each, with the names of the routes if they
 * differ. Below is a table with the buses: a row for every route, and for its
 * variants if their timetables differ, or a single one without a name if all
 * are the same. On narrow screens, every route has its own fare instead.
 */
(() => {
  "use strict";

  const { routes, termini } = window.BUS_DATA;
  const { createRoute, createZones } = window.busPage;

  const OUTBOUND = 1; // Bits for the directions of a row.
  const BOTH_DIRECTIONS = 3;
  const UNKNOWN = "未提供";
  const FARE = "收費方式";
  const BUFFER = "分段緩衝";
  const ENDS = "頭末班車";
  const HEADWAYS = "發車間隔";
  const TITLES = [FARE, BUFFER, ENDS, HEADWAYS];
  const BUSES = new Set([ENDS, HEADWAYS]);

  function createElement(tag, className, ...content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...content);
    return element;
  }

  /**
   * Turn the rows of a timetable into texts.
   *
   * @param {(row: Array) => string[]} toLines What to write for a row.
   * @returns {{ days: string, way: string, lines: string[] }[]}
   */
  function describeRows(route, rows, toLines) {
    const [departure, destination] = termini[route];
    const isSplit = new Set(rows.map(([bits]) => bits)).size > 1;
    const nameWay = (bits) => {
      if (bits === BOTH_DIRECTIONS) return "";
      if (departure !== destination) {
        return `往${bits === OUTBOUND ? destination : departure}`;
      }
      // The buses come back to where they started.
      if (!isSplit) return "";
      return bits === OUTBOUND ? "去程" : "返程";
    };
    return rows.map((row) => ({
      days: row[1], way: nameWay(row[0]), lines: toLines(row),
    }));
  }

  /** Put services with the same content together, as [services, content]. */
  function groupServices(own, contentOf) {
    const groups = new Map();
    for (const service of own) {
      const content = contentOf(service);
      const key = JSON.stringify(content);
      if (groups.has(key)) groups.get(key)[0].push(service);
      else groups.set(key, [[service], content]);
    }
    return [...groups.values()];
  }

  /**
   * List what there is to show about a route.
   *
   * @param {number} route
   * @param {number[]} own Indices of its services.
   * @param {Array} services See diagram.js: [route, label, variant, ...].
   * @param {Array} info Information about the route, see above.
   * @returns {object} The cells by title, and with isVaried, those of its
   *   variants as [services, cells]. Services without a timetable of their own
   *   are in unknown.
   */
  function describeRoute(route, own, services, info) {
    const [fare, buffer, total, endRemarks, timetables, remarks] = info;
    const spansOf = (rows) => describeRows(route, rows, ([, , span]) => [span]);
    const headwaysOf = (rows) =>
      describeRows(route, rows, ([, , span, lines]) =>
        lines.length > 0 ? lines : [span],
      );
    // The source only has the first and last buses of whole routes. Those of
    // the variants come from their timetables.
    const timetableOf = (i) => timetables[services[i][2] ?? 0];
    const unknown = own.filter((i) => timetableOf(i) === null);
    const known = own.filter((i) => !unknown.includes(i));
    const variants = groupServices(known, (i) => {
      const rows = timetableOf(i) ?? [];
      return {
        [ENDS]: { rows: spansOf(rows) },
        [HEADWAYS]: { rows: headwaysOf(rows) },
      };
    });
    const isVaried = variants.length > 1;
    return {
      cells: {
        [FARE]: { text: fare },
        [BUFFER]: { zones: buffer },
        [ENDS]: { rows: spansOf(total), remarks: endRemarks },
        [HEADWAYS]: isVaried
          ? { text: "各支線如下", remarks }
          : { ...variants[0][1][HEADWAYS], remarks },
      },
      isVaried,
      variants,
      unknown,
    };
  }

  function createContent({ text, zones, rows, remarks = [] }) {
    const content = document.createDocumentFragment();
    if (text !== undefined) content.append(createElement("p", "", text));
    if (zones !== undefined) {
      content.append(createElement("p", "", createZones(zones)));
    }
    if (rows?.length === 0) content.append(createElement("p", "", UNKNOWN));
    for (const { days, way, lines } of rows ?? []) {
      const title = createElement("span", "days", days);
      if (way) title.append(createElement("span", "way", way));
      const texts = lines.map((line) => createElement("span", "", line));
      content.append(
        createElement("p", "row", title, createElement("span", "lines", ...texts)),
      );
    }
    for (const remark of remarks) {
      content.append(createElement("p", "remark", remark));
    }
    return content;
  }

  /**
   * Create the information about the routes of a diagram.
   *
   * @param {Array} services See diagram.js.
   * @param {Array[]} info Information about all routes.
   * @param {(service: Array) => string} describe Names a service.
   * @returns {{ element: HTMLElement, select: (service: number|null) => void }}
   *   The function fades what is not about a service, unless it is null.
   */
  function createDetails(services, info, describe) {
    const byRoute = new Map();
    services.forEach(([route], i) => {
      if (byRoute.has(route)) byRoute.get(route).push(i);
      else byRoute.set(route, [i]);
    });
    const described = new Map(
      [...byRoute].map(([route, own]) => [
        route, describeRoute(route, own, services, info[route]),
      ]),
    );
    const element = createElement("div", "details");
    const parts = []; // With the services that they are about.
    const addPart = (part, routesHere) => {
      const own = routesHere.flatMap((route) => byRoute.get(route));
      parts.push({ part, services: new Set(own) });
    };
    const nameRoutes = (some) => some.map((route) => createRoute("span", route));

    const list = createElement("dl", "");
    const different = new Set(); // Of fare and buffer zone.
    for (const title of [FARE, BUFFER]) {
      const groups = groupServices(
        byRoute.keys(), (route) => described.get(route).cells[title],
      );
      const description = createElement("dd", "");
      for (const [some, content] of groups) {
        const item = createElement("div", "", createContent(content));
        if (groups.length > 1) {
          item.prepend(...nameRoutes(some));
          addPart(item, some);
        }
        description.append(item);
      }
      const line = createElement("div", "", createElement("dt", "", title));
      line.append(description);
      if (groups.length > 1) {
        different.add(title);
        line.className = "wide"; // See routes.css.
      }
      list.append(line);
    }
    element.append(list);

    const titles = TITLES.filter(
      (title) => BUSES.has(title) || different.has(title),
    );
    const groups = groupServices(byRoute.keys(), (route) => {
      const { cells, ...others } = described.get(route);
      const own = titles.map((title) => [title, cells[title]]);
      return { ...others, cells: Object.fromEntries(own) };
    });
    const hasNames = groups.length > 1 || groups[0][1].isVaried;
    const body = createElement("tbody", "");
    const addRow = (labels, cells) => {
      const row = createElement("tr", "");
      if (hasNames) {
        const name = createElement("th", "", ...labels);
        name.scope = "row";
        row.append(name);
      }
      for (const title of titles) {
        if (cells[title] === undefined) continue;
        const cell = createElement("td", "", createContent(cells[title]));
        cell.dataset.title = title; // For narrow screens, see routes.css.
        if (different.has(title)) cell.className = "narrow";
        row.append(cell);
      }
      body.append(row);
      return row;
    };
    for (const [some, { cells, isVaried, variants, unknown }] of groups) {
      // The name of the only route is clear.
      const labels = byRoute.size > 1
        ? nameRoutes(some)
        : [createElement("span", "label total", "全部班次")];
      addPart(addRow(labels, cells), some);
      if (!isVaried) continue;
      for (const [own, content] of variants) {
        const names = own.map((i) =>
          createElement("span", "label", describe(services[i])),
        );
        const row = addRow(names, content);
        row.className = "variant";
        // Any of these buses may be one without a timetable of its own.
        parts.push({ part: row, services: new Set([...own, ...unknown]) });
      }
    }
    const head = createElement("tr", "");
    if (hasNames) head.append(createElement("td", ""));
    for (const title of BUSES) head.append(createElement("th", "", title));
    element.append(
      createElement("table", "", createElement("thead", "", head), body),
    );
    const select = (service) => {
      for (const { part, services: own } of parts) {
        part.classList.toggle("faded", service !== null && !own.has(service));
      }
    };
    return { element, select };
  }

  window.createDetails = createDetails;
})();
