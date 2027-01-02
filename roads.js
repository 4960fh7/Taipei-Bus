/**
 * Motorways, expressways and elevated roads that the line diagrams show.
 *
 * They are the virtual stops of the diagrams (see diagram.js), whose names are
 * such as "（國道一號、建國高架）". Bridges are left out: the diagrams only
 * name them where a fare section ends, not wherever a bus crosses them.
 */
(() => {
  "use strict";

  const VIRTUAL = -1; // Instead of the road of a stop.
  const DIGITS = { 一: "1", 二: "2", 三: "3", 五: "5" };
  // Other names that people may search for.
  const ALIASES = {
    國道一號: ["中山高速公路"],
    國道三號: ["北二高", "福爾摩沙高速公路"],
    國道三甲: ["國道三號甲線", "臺北聯絡道"],
    國道五號: ["北宜高速公路", "蔣渭水高速公路", "雪山隧道"],
    台61線: ["西濱快速道路", "西部濱海公路"],
    市民高架: ["市民大道高架道路"],
    建國高架: ["建國高架道路", "建國快速道路"],
    新生高架: ["新生高架道路"],
    中山高架: ["中山高架道路"],
    基隆路高架: ["基隆路高架道路"],
    環東大道: ["環東高架道路"],
    新北環快: ["新北環河快速道路"],
  };

  /** Motorways come first, then numbered expressways, then the others. */
  function rank(name) {
    if (name.startsWith("國道")) return 0;
    return name.startsWith("台") ? 1 : 2;
  }

  /** The name with digits, such as "國道1號". */
  function toDigits(name) {
    return name.replace(/[一二三五]/g, (numeral) => DIGITS[numeral]);
  }

  function listAliases(name) {
    const own = ALIASES[name] ?? [];
    if (rank(name) === 0) {
      const number = toDigits(name);
      const short = number.replace("道", "").replace("號", "");
      return [number, short, `${number}高速公路`, ...own];
    }
    if (rank(name) === 1) {
      const short = name.replace("線", "");
      return [`${short}快速道路`, `${short}快速公路`, `${name}快速道路`, ...own];
    }
    return own;
  }

  /**
   * List all of these roads as options of the search.
   *
   * @param {Array[]} diagrams See diagram.js.
   * @returns {{ type: "road", name: string, label: string,
   *   aliases: string[], served: { route: number }[], texts: Set<string> }[]}
   *   With the routes that take the road, and the virtual stops for it.
   */
  function listRoads(diagrams) {
    const roads = new Map(); // Name -> routes and texts.
    for (const [, names, , roadOf, services] of diagrams) {
      for (const [route, , , trips] of services) {
        for (const code of new Set(trips.flatMap(([, ...codes]) => codes))) {
          const node = code >> 1;
          if (roadOf[node] !== VIRTUAL) continue;
          for (const name of names[node].replace(/[（）]/g, "").split("、")) {
            if (name.endsWith("橋")) continue;
            if (!roads.has(name)) {
              roads.set(name, { routes: new Set(), texts: new Set() });
            }
            roads.get(name).routes.add(route);
            roads.get(name).texts.add(names[node]);
          }
        }
      }
    }
    const { compare } = new Intl.Collator("zh-Hant-TW", { numeric: true });
    return [...roads]
      .map(([name, { routes, texts }]) => ({
        type: "road",
        name,
        label: name,
        aliases: listAliases(name),
        served: [...routes]
          .sort((a, b) => a - b)
          .map((route) => ({ route })),
        texts,
      }))
      .sort(
        (a, b) =>
          rank(a.name) - rank(b.name) ||
          compare(toDigits(a.name), toDigits(b.name)),
      );
  }

  window.listRoads = listRoads;
})();
