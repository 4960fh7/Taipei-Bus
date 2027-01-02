/**
 * Line diagrams: layout and drawing.
 *
 * A diagram comes from scripts/diagrams.py as [title, names, roads used, road
 * of every stop, services]. A service is [route, label, variant, trips, ends,
 * buffer]; the last two are the indices of the stops where it starts or ends,
 * and of those between two fare sections (see scripts/marks.py). A trip starts
 * with 1 if it runs forwards, or else 0, followed by its stops: twice the
 * index, plus 1 if the buses stop there. All trips have the stops in ascending
 * order, so they form a directed acyclic graph. A stop whose road is -1 is a
 * virtual one: it tells which expressways the buses take there. Where the road
 * is -2 or -3, there is no stop at all, but both sides of a loop meet at the
 * right or left end of the line.
 *
 * Some diagrams have corrections of the layout as another item, [rows, labels,
 * isOnly, isShort, straight]. The rows are lines from top to bottom, each given
 * by some stops that follow each other on it. -1 is the start or end of a line, and
 * -2 - i the line without any stops that leaves stop i. The labels are
 * [services, text]: what to write where only these services branch off. With
 * isOnly, other branches only get a label if they belong to whole routes. With
 * isShort, the branches on the left do not start at the edge but right before
 * the place that they lead to. The straight lines are pairs of a stop and a
 * turning point: they do not have a level of their own.
 *
 * The first service is the main line. Its outbound way is the topmost line, or
 * the leftmost one on phones, unless other lines cross less if some of them are
 * on its other side. All lines that only other services use are dashed, and only
 * these tell which services use them. Diagrams with many lines on top of each
 * other become a little wider if that makes them less high.
 *
 * Positions have two coordinates: `along` the line and `across` it. Wide
 * screens show the line from left to right with vertical names below; phones
 * show it from top to bottom with horizontal names on the right.
 */
(() => {
  "use strict";

  // All sizes in pixels.
  const NAME_SIZE = 14;
  const ROAD_SIZE = 12;
  const TAG_SIZE = 11;
  const HALF = 15; // Half of the distance between two stops.
  const HALF_LINE = 9; // Same, for every line of longer names.
  const NAME_GAP = 13; // Between the line and a name.
  const MAX_NAME = 11; // Longer names are broken, in characters.
  const MAX_ROAD_LINES = 3; // For the roads of a virtual stop.
  const TIMES_ACROSS = 27; // Room for the arrival times above a name.
  const TIMES_ASIDE = 96; // Same, beside a name on phones.
  const DOT = 6;
  const BRACKET = 16; // Between the line and the bracket of a road.
  const BRACKET_REACH = 11; // Beyond the first and the last stop.
  const TICK = 5;
  const OVERHANG = 12; // How far a long name of a road may be off the middle.
  const HEAD = 42; // Room above a line with roads.
  const BARE_HEAD = 22; // Same, for a line without any.
  const BARE_DEPTH = 14;
  const CHANNEL = 22; // Between a stop and the line that branches off.
  const JUNCTION = 28; // Half distance next to such a line.
  const CORNER = 10;
  const TURN = 2 * CORNER; // Length of the line that closes a loop.
  const MARGIN = 14;
  const MAX_TAG = 16; // In characters.
  const TAG_THICKNESS = 18;
  const TAG_GAP = 6;
  // Costs of an order of the lines, see orderChains.
  const CROSSING = 1e6;
  const COVERED = 1e5; // For a crossing right at a stop.
  const ABOVE_MAIN = 1e3; // For every line above the main one.
  // Diagrams with many levels become wider if that saves some of them.
  const MANY_LEVELS = 3;
  const MIN_SAVING = 10;
  const MAX_WIDENING = 1.4;
  const WIDTH_COST = 1 / 6; // Of a pixel along the line, in pixels across it.
  const LEVEL_GAP = 6; // Between two lines on the same level.
  const MAX_SHIFT = 150; // To prevent that two lines cross.
  const MAX_REORDERED = 12; // Chains for which many orders are computed.
  const MAX_ORDERED = 20; // More lines than that keep the usual order.
  const DASH = 8;
  const DASH_GAP = 5;
  const MAIN_LABEL = "主線";
  const NO_HOSPITAL = "不經三總"; // See scripts/variant_labels.py.
  const MARK_TITLES = { end: "起迄點", buffer: "分段點或緩衝區" };
  const SVG = "http://www.w3.org/2000/svg";

  /**
   * Break long names, before the bracket if there is one. With isNarrow, there
   * are branches right next to the name, so many roads have to share lines.
   */
  function wrapName(name, isNarrow) {
    if (name.length <= MAX_NAME) return [name];
    if (name.startsWith("（")) {
      // The roads of a virtual stop stay whole.
      const roads = name.split(/(?<=、)/);
      const size = isNarrow ? Math.ceil(roads.length / MAX_ROAD_LINES) : 1;
      return roads.flatMap((_, i) =>
        i % size === 0 ? [roads.slice(i, i + size).join("")] : [],
      );
    }
    const bracket = name.search(/[(（]/);
    const at = bracket > 3 ? bracket : Math.ceil(name.length / 2);
    return [name.slice(0, at), name.slice(at)];
  }

  // Numbers of up to three characters stay upright in vertical text.
  const LATIN = /[0-9A-Za-z]+/g;
  const isUpright = (text) => text.length <= 3;

  /** Length of vertical text. */
  function verticalLength(text, size) {
    let length = 0;
    const rest = text.replace(LATIN, (word) => {
      length += isUpright(word) ? size : 0.62 * size * word.length;
      return "";
    });
    for (const char of rest) {
      length += char < "\u2000" ? 0.45 * size : size;
    }
    return length;
  }

  const context = document.createElement("canvas").getContext("2d");

  function horizontalLength(text, size, weight = 400) {
    const font = getComputedStyle(document.documentElement);
    context.font = `${weight} ${size}px ${font.getPropertyValue("--font")}`;
    return context.measureText(text).width;
  }

  /**
   * Name of a set of services, such as "212直、212夜". A route whose main line
   * is among them is only called by its name. All buses that do not pass the
   * hospital have the same name, whatever their route.
   */
  function describeServices(chosen, services, routes) {
    const byRoute = new Map();
    services.forEach(([route], i) => {
      byRoute.set(route, [...(byRoute.get(route) ?? []), i]);
    });
    const names = [...byRoute].flatMap(([route, indices]) => {
      const own = indices.filter((i) => chosen.has(i));
      if (own.length === 0) return [];
      const name = routes[route];
      const hasMain = own.some((i) => services[i][1] === MAIN_LABEL);
      if (own.length === indices.length || hasMain) return [name];
      const prefix = byRoute.size > 1 ? `${name} ` : "";
      return own.map((i) =>
        // The ordinary variant of some routes is only called like the route.
        services[i][1] === name ? name : prefix + services[i][1],
      );
    });
    const all = names.join("、");
    if ([...chosen].every((i) => services[i][1] === NO_HOSPITAL)) {
      return { text: NO_HOSPITAL, title: all };
    }
    const text =
      names.length > 1 && all.length > MAX_TAG
        ? `${names[0]} 等 ${names.length} 種`
        : all;
    return { text, title: all };
  }

  /**
   * Collect the connections between the stops, in ascending order. They have
   * the stops where they close a loop, as `opens` or `closes`: turning points
   * at that end, unless some of the services continue there.
   */
  function collectEdges(services, turns) {
    const count = turns.length;
    const edges = new Map();
    services.forEach(([, , , trips], service) => {
      for (const [forward, ...codes] of trips) {
        for (let i = 1; i < codes.length; i += 1) {
          const from = codes[i - 1] >> 1;
          const to = codes[i] >> 1;
          const key = from * count + to;
          if (!edges.has(key)) {
            edges.set(key, {
              from, to, trips: [], services: new Set(),
              opens: turns[from] < 0, closes: turns[to] > 0,
            });
          }
          if (i > 1) edges.get(key).opens = false;
          if (i < codes.length - 1) edges.get(key).closes = false;
          edges.get(key).trips.push({ service, forward });
          edges.get(key).services.add(service);
        }
      }
    });
    return [...edges.values()].sort((a, b) => a.to - b.to || a.from - b.from);
  }

  /**
   * Divide the stops into chains: first the outbound way of the main line, with
   * whatever continues it beyond its ends, then the busiest way through what
   * remains, and so on. Each takes O(n + e) time for n stops and e edges.
   * Stops that follow each other in one of the given rows stay together.
   */
  function findChains(weights, edges, mainTrips, rows) {
    const count = weights.length;
    const chainOf = new Array(count).fill(-1);
    const incoming = weights.map(() => []);
    const next = new Map();
    const previous = new Map();
    for (const row of rows) {
      for (let i = 1; i < row.length; i += 1) {
        next.set(row[i - 1], row[i]); // No stop is next to the end, -1.
        previous.set(row[i], row[i - 1]);
      }
    }
    for (const { from, to } of edges) {
      const isAllowed = (next.get(from) ?? to) === to &&
        (previous.get(to) ?? from) === from;
      if (isAllowed) incoming[to].push(from);
    }
    // A bonus that no other way can reach makes the first chain take the edges
    // of the outbound trip, and at its ends rather those of the inbound one.
    const bonus = new Map();
    const total = weights.reduce((sum, weight) => sum + weight, 1);
    const lead = mainTrips.find(([forward]) => forward) ?? mainTrips[0];
    for (const trip of [...mainTrips.filter((t) => t !== lead), lead]) {
      const nodes = trip.slice(1).map((code) => code >> 1);
      for (let i = 1; i < nodes.length; i += 1) {
        bonus.set(
          nodes[i - 1] * count + nodes[i],
          trip === lead ? total * count * 2 : total,
        );
      }
    }
    const chains = [];
    for (let left = count; left > 0; ) {
      const best = [];
      const origins = [];
      let end = -1;
      for (let i = 0; i < count; i += 1) {
        if (chainOf[i] !== -1) continue;
        let origin = -1;
        let before = 0;
        for (const from of incoming[i]) {
          if (chainOf[from] !== -1) continue;
          const isFirst = chains.length === 0;
          const extra = isFirst ? (bonus.get(from * count + i) ?? 0) : 0;
          if (origin !== -1 && best[from] + extra <= before) continue;
          origin = from;
          before = best[from] + extra;
        }
        origins[i] = origin;
        best[i] = weights[i] + before;
        if (end === -1 || best[i] > best[end]) end = i;
      }
      const nodes = [];
      for (let i = end; i !== -1; i = origins[i]) {
        nodes.unshift(i);
        chainOf[i] = chains.length;
      }
      chains.push({ nodes, inner: [], entries: [], exits: [] });
      left -= nodes.length;
    }
    return { chains, chainOf };
  }

  /**
   * Find the straight lines to turning points, as { edge, stop, turn, isFlat,
   * shift }.
   *
   * They leave the level of the stop right at the turning point, or `shift`
   * beside it if other services continue from there. If nothing else is on the
   * level of a turning point, it moves to that of the other stop where the loop
   * ends. The line from there is flat.
   */
  function findStraightLines(chains, chainOf, edges, turns, pairs) {
    const lines = [];
    const add = (edge, isFlat) => {
      const [turn, stop] = turns[edge.from] !== 0
        ? [edge.from, edge.to]
        : [edge.to, edge.from];
      const { nodes } = chains[chainOf[turn]];
      const isLast = nodes.at(turns[turn] > 0 ? -1 : 0) === turn;
      const shift = isLast ? 0 : -turns[turn] * TURN;
      lines.push({ edge, stop, turn, isFlat, shift });
      return lines.at(-1);
    };
    for (const [from, to] of pairs) {
      const edge = edges.find((one) => one.from === from && one.to === to);
      const { turn } = add(edge, false);
      const level = chainOf[turn];
      if (chains[level].nodes.length > 1) continue;
      const { stop } = add(
        edges.find((e) => e !== edge && (e.from === turn || e.to === turn)),
        true,
      );
      chains.splice(level, 1);
      chainOf[turn] = chainOf[stop];
      chainOf.forEach((index, node) => {
        if (index > level) chainOf[node] = index - 1;
      });
    }
    return lines;
  }

  /** Assign every edge to the chain on whose line it runs. */
  function attachEdges(chains, chainOf, edges, straight) {
    const sides = { before: new Set(), after: new Set() };
    for (const edge of edges) {
      const line = straight.find((one) => one.edge === edge);
      if (line) {
        if (!line.isFlat) {
          sides[line.stop === edge.from ? "after" : "before"].add(line.stop);
        }
        continue;
      }
      const { from, to } = edge;
      const a = chains[chainOf[from]];
      const b = chains[chainOf[to]];
      const at = a.nodes.indexOf(from);
      if (a === b && a.nodes[at + 1] === to) {
        a.inner[at] = edge;
        continue;
      }
      sides.after.add(from);
      sides.before.add(to);
      const isEnd = a !== b && at === a.nodes.length - 1;
      const isStart = a !== b && b.nodes[0] === to;
      if (isStart && (chainOf[to] > chainOf[from] || !isEnd)) {
        b.entries.push(edge);
      } else if (isEnd) {
        a.exits.push(edge);
      } else {
        // Nothing but a line that passes other stops.
        chains.push({ nodes: [], inner: [], entries: [edge], exits: [edge] });
      }
    }
    return sides;
  }

  const union = (edges) =>
    new Set(edges.flatMap(({ services }) => [...services]));
  const isSame = (a, b) =>
    a.size === b.size && [...a].every((item) => b.has(item));

  /**
   * Choose where to write which services take a branch: at its beginning, and
   * wherever that changes. The solid line does not need any. A tag is { edge or node, text, title, length }.
   */
  function createTags(
    chains, services, routes, { labels, isOnly }, isVertical, straight,
  ) {
    if (services.length < 2) return [];
    const tags = [];
    const isWhole = (own) =>
      services.every(([route], i) =>
        services.every(
          ([other], k) => other !== route || own.has(i) === own.has(k),
        ),
      );
    for (const chain of chains) {
      const { nodes, inner, entries, exits } = chain;
      let previous = null;
      const add = (own, place) => {
        const isNew = previous === null || !isSame(own, previous);
        previous = own;
        if (!isNew || own.has(0)) return;
        const given = labels.find(({ services: others }) => isSame(own, others));
        if (!given && isOnly && !isWhole(own)) return;
        const { text, title } = given ?? describeServices(own, services, routes);
        const short =
          text.length > MAX_TAG ? `${text.slice(0, MAX_TAG - 1)}…` : text;
        const width = horizontalLength(short, TAG_SIZE, 700) + 12;
        const length = isVertical ? TAG_THICKNESS : width;
        tags.push({ ...place, chain, text: short, title, width, length, own });
      };
      if (entries.length > 0) add(union(entries), { edges: entries });
      else if (straight.some(({ turn }) => turn === nodes[0])) {
        // The line does not start here, so the tag comes behind the corner.
      } else if (nodes.length > 0) {
        const first = inner.length > 0 ? [inner[0]] : exits;
        if (first.length > 0) add(union(first), { node: nodes[0], edges: [] });
      }
      for (const edge of inner) add(edge.services, { edges: [edge] });
      if (nodes.length > 0 && exits.length > 0) {
        add(union(exits), { edges: exits });
      }
    }
    return tags;
  }

  /** Tell where the lines meet that close a loop: 1 at its right end, or -1. */
  const findTurn = (road) => ({ [-2]: 1, [-3]: -1 })[road] ?? 0;

  /**
   * Find the turning points that are alone on their level, because other
   * services continue on the line. Returns the chain, the turning point, and
   * the stops on the line where the loop starts and ends, outermost first.
   */
  function findDetachedTurns(chains, turns) {
    return chains.flatMap((chain) => {
      const { nodes: [node, ...others], entries, exits } = chain;
      if (node === undefined || others.length > 0) return [];
      let stops = [];
      if (turns[node] > 0 && exits.length === 0) {
        stops = entries.map(({ from }) => from).sort((a, b) => b - a);
      } else if (turns[node] < 0 && entries.length === 0) {
        stops = exits.map(({ to }) => to).sort((a, b) => a - b);
      }
      return stops.length > 1 ? [{ chain, node, stops }] : [];
    });
  }

  /** Group the neighbouring stops of a chain that are on the same road. */
  function findBrackets(chains, roads, turns) {
    return chains.flatMap((chain) => {
      const brackets = [];
      for (const node of chain.nodes) {
        if (turns[node] !== 0) continue;
        const last = brackets.at(-1);
        if (last?.road === roads[node]) last.nodes.push(node);
        else brackets.push({ chain, road: roads[node], nodes: [node] });
      }
      return brackets.filter(({ road }) => road !== "");
    });
  }

  /**
   * Compute the positions of the stops along the line.
   *
   * Every stop is as far to the left as possible. The stops of a branch that
   * is shorter than the others are then spread evenly. Loops at the left end
   * are no longer than necessary, and with isShort, neither are branches there.
   * The gaps are other distances to keep, as { from, to, length }. Returns null
   * if they contradict each other.
   */
  function placeAlong({
    chains, edges, sides, halves, brackets, tags, turns, isShort, straight, gaps,
  }) {
    const before = halves.map((half, i) =>
      sides.before.has(i) ? JUNCTION : half,
    );
    const after = halves.map((half, i) =>
      sides.after.has(i) ? JUNCTION : half,
    );
    // The names of the roads have to fit, too.
    for (const { road, nodes } of brackets) {
      const needed = verticalLength(road, ROAD_SIZE) + 8;
      const inner = nodes.slice(0, -1);
      const length = inner.reduce(
        (sum, node, i) => sum + after[node] + before[nodes[i + 1]],
        2 * BRACKET_REACH,
      );
      const missing = needed - length;
      if (missing <= 0) continue;
      if (inner.length === 0) {
        before[nodes[0]] += missing / 2;
        after[nodes[0]] += missing / 2;
      } else {
        for (const node of inner) after[node] += missing / inner.length;
      }
    }
    const extra = new Map();
    for (const { node, edges: tagged, length } of tags) {
      if (node !== undefined) before[node] += length + TAG_GAP;
      for (const edge of tagged) extra.set(edge, length + 2 * TAG_GAP);
    }
    for (const { edge, isFlat, shift } of straight) {
      const length = CHANNEL + Math.abs(shift) + (isFlat ? CORNER : 0);
      extra.set(edge, length - after[edge.from] - before[edge.to]);
    }
    const distance = (edge) =>
      after[edge.from] + before[edge.to] + (extra.get(edge) ?? 0);
    const along = before.map((size) => MARGIN + size);
    // There has to be room for a tag between both sides of such a loop.
    const detached = findDetachedTurns(chains, turns);
    const spans = detached.map(({ chain, stops: [outer, inner] }) => {
      const tag = tags.find((other) => other.chain === chain);
      return {
        from: Math.min(outer, inner),
        to: Math.max(outer, inner),
        length: (tag?.length ?? 0) + 2 * (TAG_GAP + CORNER),
      };
    });
    const steps = edges
      .map((edge) => ({
        from: edge.from, to: edge.to, length: distance(edge),
      }))
      .concat(spans, gaps)
      .sort((a, b) => a.to - b.to || a.from - b.from);
    // The stops are in an order in which one round is enough, except for gaps
    // that lead backwards. A longest path has each of them at most once.
    const rounds = 1 + gaps.filter(({ from, to }) => from > to).length;
    for (let round = 0, isStable = false; !isStable; round += 1) {
      if (round > rounds) return null;
      isStable = true;
      for (const { from, to, length } of steps) {
        if (along[from] + length <= along[to]) continue;
        along[to] = along[from] + length;
        isStable = false;
      }
    }

    // Move the turning points on the left towards the rest, with the stops that
    // only belong to the loop.
    const incoming = along.map(() => []);
    const outgoing = along.map(() => []);
    for (const edge of edges) {
      incoming[edge.to].push(edge);
      outgoing[edge.from].push(edge);
    }
    const isLoose = [];
    const main = new Set(chains[0].nodes);
    along.forEach((_, node) => {
      const isStart = incoming[node].length === 0 && !main.has(node);
      isLoose[node] = turns[node] < 0 || (isShort && isStart)
        ? incoming[node].length === 0
        : incoming[node].length === 1 && outgoing[node].length === 1 &&
          isLoose[incoming[node][0].from];
    });
    for (let node = along.length - 1; node >= 0; node -= 1) {
      if (!isLoose[node]) continue;
      along[node] = Math.min(
        ...outgoing[node].map((edge) => along[edge.to] - distance(edge)),
      );
    }

    const inChains = new Set(chains.flatMap(({ inner }) => inner));
    for (const { nodes, inner, entries, exits } of chains) {
      if (nodes.length === 0) continue;
      // Stops with the distance from the one before.
      const row = nodes.map((node, i) => ({
        node,
        gap: i > 0 ? distance(inner[i - 1]) : 0,
      }));
      const origin = entries.toSorted(
        (a, b) =>
          along[b.from] + distance(b) - along[a.from] - distance(a),
      )[0];
      const goal = exits.toSorted((a, b) => along[a.to] - along[b.to])[0];
      if (origin) {
        row[0].gap = distance(origin);
        row.unshift({ node: origin.from, gap: 0 });
      }
      if (goal) row.push({ node: goal.to, gap: distance(goal) });
      // Stops only have to stay where something else joins.
      const isFixed = ({ node }) =>
        node === origin?.from ||
        node === goal?.to ||
        hasOthers(node, origin, goal);
      let start = 0;
      for (let i = 1; i < row.length; i += 1) {
        if (i < row.length - 1 && !isFixed(row[i])) continue;
        spread(row.slice(start, i + 1), isFixed(row[start]), isFixed(row[i]));
        start = i;
      }
    }

    /** Whether more than the own ends of the branch join at a stop. */
    function hasOthers(node, origin, goal) {
      return edges.some(
        (edge) =>
          edge !== origin && edge !== goal &&
          (edge.from === node || edge.to === node) &&
          !inChains.has(edge),
      );
    }

    /** Spread stops between the first and the last one, if they are fixed. */
    function spread(row, startIsFixed, endIsFixed) {
      const total = row.slice(1).reduce((sum, { gap }) => sum + gap, 0);
      if (total === 0) return;
      const first = along[row[0].node];
      const last = along[row.at(-1).node];
      const scale =
        startIsFixed && endIsFixed ? Math.max(1, (last - first) / total) : 1;
      const from = !startIsFixed && endIsFixed ? last - total : first;
      let at = 0;
      row.forEach(({ node, gap }, i) => {
        if (i > 0) at += gap;
        const isEnd = (i === 0 && startIsFixed) ||
          (i === row.length - 1 && endIsFixed);
        if (!isEnd) along[node] = from + scale * at;
      });
    }

    // The line of these loops turns right below (or above) the outer stop.
    for (const { chain, node, stops: [outer, inner] } of detached) {
      const side = turns[node];
      const end = along[outer] + side * CHANNEL;
      const start = along[inner] + side * CHANNEL;
      along[node] = end - side * Math.min(TURN, Math.abs(end - start) / 2);
      chain.middle = (start + end) / 2;
    }

    return { along, before, after };
  }

  /** The lines between the levels: where they are and which chains they join. */
  function findConnectors(chains, chainOf, along, straight) {
    const lines = straight
      .filter(({ isFlat }) => !isFlat)
      .map(({ stop, turn, shift }) => ({
        node: stop,
        at: along[turn] + shift,
        ends: [chainOf[stop], chainOf[turn]],
      }));
    return lines.concat(chains.flatMap((chain, index) => [
      ...chain.entries.map(({ from, opens }) => ({
        node: from, at: along[from] + (opens ? 0 : CHANNEL),
        ends: [index, chainOf[from]],
      })),
      ...chain.exits.map(({ to, closes }) => ({
        node: to, at: along[to] - (closes ? 0 : CHANNEL),
        ends: [index, chainOf[to]],
      })),
    ]));
  }

  /**
   * Find the order of the chains from top to bottom with the fewest crossings.
   *
   * A connector crosses the chains between its two ends that are wide enough.
   * So what a chain adds to the crossings only depends on which others are
   * above it, not on their order. This allows dynamic programming over sets of
   * chains as by Held and Karp (1962). It takes O(2^n (n + c)) time for n
   * chains and c pairs of a connector and a chain that may cross, and O(2^n)
   * space. The result is the best one, not an approximation.
   *
   * Among equally good orders, few chains are above the main line, and the
   * connectors are short.
   *
   * @param {number[]} usual Order to keep if nothing is better.
   * @param {number[][]} rows Lines that have to be in this order.
   * @param {boolean} isFinal Whether to keep the usual order in any case.
   * @returns {{ order: number[], cost: number }}
   */
  function orderChains(
    chains, chainOf, along, usual, rows, straight, isFinal,
  ) {
    const connectors = findConnectors(
      chains, chainOf, along, straight,
    ).filter(({ ends: [a, b] }) => a !== b);
    // For every chain, the ends of the connectors that would cross it.
    const crossing = chains.map(({ nodes, left, right }, index) =>
      connectors.flatMap(({ at, ends }) => {
        const isPassing = at > left + 1 && at < right - 1;
        if (!isPassing || ends.includes(index)) return [];
        const isCovered = nodes.some(
          (node) => Math.abs(along[node] - at) < DOT + 3,
        );
        return [[...ends, isCovered ? CROSSING + COVERED : CROSSING]];
      }),
    );
    // Connectors of different stops at the same place would look like one.
    const merging = connectors.flatMap((one, i) =>
      connectors
        .slice(i + 1)
        .filter((two) => two.node !== one.node && Math.abs(two.at - one.at) < 6)
        .map((two) => [one.ends, two.ends]),
    );
    const isCut = (above, [a, b]) => ((above >> a) ^ (above >> b)) & 1;

    // For every chain, those that have to be above it.
    const required = new Array(chains.length).fill(0);
    const findRow = (row) => {
      const node = row.find((code) => code !== -1);
      if (node >= 0) return chainOf[node];
      return chains.findIndex(
        ({ nodes, entries }) =>
          nodes.length === 0 && entries[0].from === -2 - node,
      );
    };
    for (let i = 1; i < rows.length; i += 1) {
      const [above, below] = rows.slice(i - 1, i + 1).map(findRow);
      if (above !== below) required[below] |= 1 << above;
    }

    /** Cost of putting a chain below a set of others. */
    function costOf(above, chain) {
      if ((above & required[chain]) !== required[chain]) return Infinity;
      let cost = chain !== 0 && !(above & 1) ? ABOVE_MAIN : 0;
      for (const [a, b, weight] of crossing[chain]) {
        if (isCut(above, [a, b])) cost += weight;
      }
      return cost;
    }

    /** Cost of the connectors right below a set of chains. */
    function costBelow(above) {
      let cost = 0;
      for (const { ends } of connectors) cost += isCut(above, ends);
      for (const [one, two] of merging) {
        if (isCut(above, one) && isCut(above, two)) cost += CROSSING;
      }
      return cost;
    }

    let above = 0;
    let cost = 0;
    for (const chain of usual) {
      cost += costOf(above, chain);
      above |= 1 << chain;
      cost += costBelow(above);
    }
    if (isFinal || cost < CROSSING || chains.length > MAX_ORDERED) {
      return { order: usual, cost };
    }

    const best = new Float64Array(1 << chains.length).fill(Infinity);
    const last = new Uint8Array(best.length);
    best[0] = 0;
    for (above = 0; above < best.length; above += 1) {
      best[above] += costBelow(above);
      for (let chain = 0; chain < chains.length; chain += 1) {
        const next = above | (1 << chain);
        if (next === above) continue;
        const total = best[above] + costOf(above, chain);
        if (total < best[next]) {
          best[next] = total;
          last[next] = chain;
        }
      }
    }
    const order = [];
    for (above = best.length - 1; above > 0; above ^= 1 << order[0]) {
      order.unshift(last[above]);
    }
    return { order, cost: best.at(-1) };
  }

  /**
   * Put the chains above and below the main line, as close as their names
   * allow. Returns the size of the diagram in this direction, with the order of
   * the chains and its cost. If there is an order already, it stays the same.
   */
  function placeAcross({
    chains, chainOf, along, halves, depths, tags, rows, straight, known,
  }) {
    const tagged = new Map(
      tags.filter(({ node }) => node !== undefined).map((tag) => [tag.node, tag]),
    );
    for (const chain of chains) {
      const { nodes, entries, exits } = chain;
      const starts = entries.map(
        ({ from, opens }) => along[from] + (opens ? 0 : CHANNEL),
      );
      const ends = exits.map(
        ({ to, closes }) => along[to] - (closes ? 0 : CHANNEL),
      );
      for (const { stop, turn, shift } of straight) {
        if (chains[chainOf[stop]] !== chain) continue;
        starts.push(along[turn] + shift);
        ends.push(along[turn] + shift);
      }
      // The line itself, and with the names.
      const reach = [...starts, ...ends, ...nodes.map((node) => along[node])];
      chain.left = Math.min(...reach);
      chain.right = Math.max(...reach);
      if (nodes.length > 0) {
        const first = nodes[0];
        const room = (tagged.get(first)?.length ?? 0) + halves[first];
        starts.push(along[first] - room);
        ends.push(along[nodes.at(-1)] + halves[nodes.at(-1)]);
      }
      chain.start = Math.min(...starts, ...ends);
      chain.end = Math.max(...starts, ...ends);
      chain.parents = new Set([
        ...entries.map(({ from }) => chains[chainOf[from]]),
        ...exits.map(({ to }) => chains[chainOf[to]]),
        ...straight
          .filter(({ turn }) => chains[chainOf[turn]] === chain)
          .map(({ stop }) => chains[chainOf[stop]]),
      ]);
      chain.parents.delete(chain);
    }

    // Usually, all others are below the main line: short ones first, so that
    // long ones run around them, but after those where they branch off.
    const waiting = chains.slice(1).sort(
      (a, b) => a.end - a.start - (b.end - b.start),
    );
    const usual = [chains[0]];
    while (waiting.length > 0) {
      const next = waiting.findIndex(({ parents }) =>
        [...parents].every((parent) => usual.includes(parent)),
      );
      usual.push(...waiting.splice(Math.max(0, next), 1));
    }
    const { order: indices, cost } = orderChains(
      chains,
      chainOf,
      along,
      known ?? usual.map((chain) => chains.indexOf(chain)),
      rows,
      straight,
      known !== undefined,
    );
    const order = indices.map((index) => chains[index]);

    const depthIn = ({ nodes }, { start, end }) =>
      Math.max(
        BARE_DEPTH,
        ...nodes
          .filter(
            (node) =>
              along[node] + halves[node] > start &&
              along[node] - halves[node] < end,
          )
          .map((node) => depths[node]),
      );
    const headOf = ({ nodes }) => (nodes.length > 0 ? HEAD : BARE_HEAD);
    // Start at the main line. Chains next to its ends may be on its level.
    const main = order.indexOf(chains[0]);
    const placed = [];
    const place = (chain, isAbove) => {
      chain.across = 0;
      chain.support = null; // The one that it is right above or below.
      for (const other of placed) {
        if (other.end + 4 < chain.start || other.start - 4 > chain.end) {
          continue;
        }
        const across = isAbove
          ? other.across - headOf(other) - depthIn(chain, other)
          : other.across + depthIn(other, chain) + headOf(chain);
        if (isAbove ? across < chain.across : across > chain.across) {
          chain.across = across;
          chain.support = other;
        }
      }
      placed.push(chain);
    };
    for (const chain of order.slice(0, main + 1).reverse()) place(chain, true);
    for (const chain of order.slice(main + 1)) place(chain, false);

    const top = Math.min(
      ...chains.map((chain) => chain.across - headOf(chain)),
    );
    for (const chain of chains) chain.across -= top;
    const whole = { start: -Infinity, end: Infinity };
    const bottoms = chains.map(
      (chain) => chain.across + depthIn(chain, whole),
    );
    const depth = Math.max(...bottoms);
    // The chains on top of each other that make the diagram that high.
    const stacked = [];
    for (let chain of [
      chains.find((one) => one.across === headOf(one)),
      chains[bottoms.indexOf(depth)],
    ]) {
      for (; chain?.support; chain = chain.support) {
        stacked.push([chain, chain.support]);
      }
    }
    return { depth, order: indices, cost, stacked };
  }

  /** The places that a chain reaches, each relative to a stop. */
  function findReach(chain, { chains, chainOf, halves, tags, straight }) {
    const { nodes, entries, exits } = chain;
    const places = [
      ...entries.map(({ from, opens }) => [from, opens ? 0 : CHANNEL]),
      ...exits.map(({ to, closes }) => [to, closes ? 0 : -CHANNEL]),
      ...straight
        .filter(({ stop }) => chains[chainOf[stop]] === chain)
        .map(({ turn, shift }) => [turn, shift]),
    ].map(([node, at]) => ({ node, start: at, end: at }));
    if (nodes.length > 0) {
      const [first, last] = [nodes[0], nodes.at(-1)];
      const tag = tags.find(({ node }) => node === first);
      places.push(
        { node: first, start: -halves[first] - (tag?.length ?? 0), end: 0 },
        { node: last, start: 0, end: halves[last] },
      );
    }
    return places;
  }

  /**
   * Find the distances that are needed for the places of one line to be on the
   * left of those of another one. Returns null if both have a stop in common
   * that prevents that.
   */
  function separate(one, two) {
    const gaps = [];
    for (const { node: from, end } of one) {
      for (const { node: to, start } of two) {
        const length = end - start + LEVEL_GAP;
        if (from === to && length > 0) return null;
        if (from !== to) gaps.push({ from, to, length });
      }
    }
    return gaps;
  }

  /**
   * Find the distances that prevent crossings, one list for each of them: a
   * connector moves past the end of a chain, or away from another connector.
   * Only small changes are considered.
   */
  function findDetours(chains, along, place) {
    const connectors = findConnectors(
      chains, place.chainOf, along, place.straight,
    ).map(({ node, at, ends }) => {
      const shift = at - along[node];
      return { at, ends, reach: [{ node, start: shift, end: shift }] };
    });
    const pairs = connectors.flatMap(({ at, ends, reach }, i) => [
      ...chains
        .filter(
          ({ left, right }, index) =>
            at > left + 1 && at < right - 1 && !ends.includes(index),
        )
        .map((chain) => [reach, findReach(chain, place)]),
      ...connectors
        .slice(i + 1)
        .filter((other) => Math.abs(other.at - at) < LEVEL_GAP)
        .map((other) => [reach, other.reach]),
    ]);
    return pairs
      .flatMap(([one, two]) => [separate(one, two), separate(two, one)])
      .filter(
        (gaps) =>
          gaps !== null &&
          gaps.every(
            ({ from, to, length }) =>
              along[from] + length - along[to] < MAX_SHIFT,
          ),
      );
  }

  /**
   * Arrange the chains so that there are fewer levels, even if the diagram
   * becomes a little wider by that.
   *
   * The height is determined by a stack of chains on top of each other. Every
   * step tries three kinds of changes: moving apart two neighbors in the stack
   * so that they fit on the same level, putting one of them at another place in
   * the order, and moving lines past each other that would cross, which allows
   * other orders. This is a greedy search, so the result is not always the best
   * one. With n chains, each of the O(n) steps makes O(n^2) attempts. No attempt
   * may have more crossings or more chains above the main line.
   *
   * @param {(gaps: object[], known?: number[]) => object} arrange Places all
   *   chains and returns { along, width, depth, order, cost, stacked }, or null
   *   if that is not possible.
   */
  function saveLevels(chains, arrange, place) {
    const attempt = (gaps, known) => {
      const result = arrange(gaps, known);
      if (result === null) return null;
      const sum = chains.reduce((total, { across }) => total + across, 0);
      return { ...result, gaps, sum };
    };
    const first = attempt([]);
    const levels = new Set(chains.map(({ across }) => Math.round(across)));
    if (levels.size < MANY_LEVELS) return first;
    const rate = ({ depth, width }) => depth + WIDTH_COST * width;
    const isBetter = (one, two) =>
      rate(one) < rate(two) || (rate(one) === rate(two) && one.sum < two.sum);
    const countFaults = ({ cost }) => Math.floor(cost / ABOVE_MAIN);
    const isAllowed = (result) =>
      countFaults(result) <= countFaults(first) &&
      result.width <= MAX_WIDENING * first.width;

    /** Find the arguments of the next attempts. */
    function findChanges({ along, gaps, order, stacked }) {
      const changes = [];
      if (chains.length <= MAX_REORDERED) {
        for (const more of findDetours(chains, along, place)) {
          changes.push([gaps.concat(more)]);
        }
      }
      for (const [a, b] of stacked) {
        for (const pair of [[a, b], [b, a]]) {
          const more = separate(
            ...pair.map((chain) => findReach(chain, place)),
          );
          if (more !== null) changes.push([gaps.concat(more), order]);
        }
      }
      for (const index of new Set(
        stacked.flat().map((chain) => chains.indexOf(chain)),
      )) {
        const others = order.filter((other) => other !== index);
        for (let at = 0; at <= others.length; at += 1) {
          if (order[at] === index) continue;
          changes.push(
            [gaps, [...others.slice(0, at), index, ...others.slice(at)]],
          );
        }
      }
      return changes;
    }

    let best = first;
    let last = first;
    for (let step = 0; step < 2 * chains.length; step += 1) {
      // The chains still have the positions of the last attempt.
      if (step > 0) arrange(last.gaps, last.order);
      let next = null;
      for (const change of findChanges(last)) {
        const result = attempt(...change);
        if (result === null || !isAllowed(result)) continue;
        if (next === null || isBetter(result, next)) next = result;
      }
      if (
        next === null || next.depth > last.depth ||
        (next.depth === last.depth && next.sum >= last.sum)
      ) {
        break;
      }
      last = next;
      if (rate(last) < rate(best)) best = last;
    }
    if (first.depth - best.depth < MIN_SAVING) best = first;
    return arrange(best.gaps, best.order);
  }

  /**
   * Lay out a diagram.
   *
   * @param {Array} entry See above.
   * @param {string[]} routes Names of all routes.
   * @param {boolean} isVertical Whether the line runs from top to bottom.
   * @param {boolean} isLive Whether there are arrival times.
   */
  function layOut(entry, routes, isVertical, isLive) {
    const [, names, roadNames, roadIndices, services, layout] = entry;
    const [rows, labels, isOnly, isShort, pairs] =
      layout ?? [[], [], 0, 0, []];
    const turns = roadIndices.map(findTurn);
    const edges = collectEdges(services, turns);
    const weights = names.map(() => 0.1);
    for (const [, , , trips] of services) {
      for (const [, ...codes] of trips) {
        for (const code of codes) {
          weights[code >> 1] += roadIndices[code >> 1] === -1 ? 1 : code & 1;
        }
      }
    }
    const isBent = ({ from, to }) =>
      pairs.some(([one, other]) => one === from && other === to);
    const { chains, chainOf } = findChains(
      weights,
      edges.filter((edge) => !isBent(edge)), // They always change the level.
      services[0][3],
      rows,
    );
    const straight = findStraightLines(chains, chainOf, edges, turns, pairs);
    const sides = attachEdges(chains, chainOf, edges, straight);
    const tags = createTags(
      chains,
      services,
      routes,
      {
        labels: labels.map(([own, text]) => ({
          services: new Set(own), text, title: text,
        })),
        isOnly,
      },
      isVertical,
      straight,
    );
    const brackets = findBrackets(
      chains,
      roadIndices.map((i) => roadNames[i] ?? ""),
      turns,
    );
    const lines = names.map((name, node) =>
      wrapName(name, sides.before.has(node) || sides.after.has(node)),
    );
    const halves = lines.map(({ length }) =>
      Math.max(HALF, length * HALF_LINE),
    );
    const measure = isVertical ? horizontalLength : verticalLength;
    let room = 0;
    if (isLive) room = isVertical ? TIMES_ASIDE : TIMES_ACROSS;
    const depths = lines.map((parts, node) =>
      turns[node] !== 0
        ? BARE_DEPTH
        : NAME_GAP + room +
        Math.max(...parts.map((part) => measure(part, NAME_SIZE))),
    );
    const place = { chains, chainOf, halves, tags, straight };
    // Many attempts in a row only differ in the order of the chains.
    let lastGaps = null;
    let positions = null;
    const arrange = (gaps, known) => {
      if (gaps !== lastGaps) {
        positions = placeAlong({
          ...place, edges, sides, brackets, turns, isShort, gaps,
        });
        lastGaps = gaps;
      }
      if (positions === null) return null;
      const { along } = positions;
      const width = Math.max(...along.map((at, i) => at + halves[i])) + MARGIN;
      const result = placeAcross({ ...place, along, depths, rows, known });
      return { ...result, along, width };
    };
    const { along, width, depth } = saveLevels(chains, arrange, place);
    const size = [Math.ceil(width), Math.ceil(depth) + 6];
    return {
      entry, isVertical, isLive, chains, chainOf, sides, brackets, tags, lines,
      along, turns, straight,
      width: size[isVertical ? 1 : 0],
      height: size[isVertical ? 0 : 1],
    };
  }

  function createShape(tag, attributes) {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) {
      element.setAttribute(name, value);
    }
    return element;
  }

  /** Fill an element with vertical or horizontal text. */
  function writeText(element, text, isUprightText) {
    if (!isUprightText) {
      element.textContent = text;
      return;
    }
    let end = 0;
    for (const { 0: word, index } of text.matchAll(LATIN)) {
      if (!isUpright(word)) continue;
      const digits = document.createElement("span");
      digits.className = "digits";
      digits.textContent = word;
      element.append(text.slice(end, index), digits);
      end = index + word.length;
    }
    element.append(text.slice(end));
  }

  /**
   * Find the ends and the stops between two fare sections, which have their own
   * colours.
   *
   * If several services are shown, the first one that marks a stop decides, so
   * the main line comes first. A service that has buffer zones itself also
   * decides where there are none among its stops.
   *
   * @param {object[]} services
   * @param {number|null} selected Only service to show, if any.
   * @returns {Map<number, string>} "end" or "buffer" by stop.
   */
  function findMarks(services, selected) {
    const marks = new Map();
    const settled = new Set(); // Stops whose zones are known already.
    const shown = selected === null ? services : [services[selected]];
    for (const [, , , trips, ends, buffer] of shown) {
      for (const node of buffer) {
        if (!marks.has(node) && !settled.has(node)) marks.set(node, "buffer");
      }
      for (const node of ends) {
        if (!marks.has(node)) marks.set(node, "end");
      }
      if (buffer.length === 0) continue;
      for (const [, ...codes] of trips) {
        for (const code of codes) if (code & 1) settled.add(code >> 1);
      }
    }
    return marks;
  }

  /**
   * Draw a diagram.
   *
   * @param {object} layout Result of layOut.
   * @param {object} options
   * @param {string} options.color Colour of the line.
   * @param {number|null} options.selected Only service to show, if any.
   * @param {(name: string) => boolean} options.isMarked Stops to highlight.
   * @returns {{ nodes: Node[], times: object[] }} The elements, and those for
   *   the arrival times as { element, forward, stop }.
   */
  function draw(layout, { color, selected, isMarked }) {
    const { entry, isVertical, chains, chainOf, along, turns, straight } =
      layout;
    const services = entry[4];
    const position = (a, b) => (isVertical ? [b, a] : [a, b]);
    const isShown = (own) => selected === null || own.has(selected);
    const across = (node) => chains[chainOf[node]].across;
    const svg = createShape("svg", {
      width: layout.width,
      height: layout.height,
      "aria-hidden": "true",
    });
    const faded = createShape("g", { class: "faded" });
    const normal = createShape("g", {});
    svg.append(faded, normal);
    const layerFor = (own) => (isShown(own) ? normal : faded);

    function addLine(d, own, dashes = {}) {
      const line = createShape("path", { class: "line", d, stroke: color, ...dashes });
      layerFor(own).append(line);
    }

    /**
     * Same as drawLine, for branches. The dashes only depend on the position.
     * Otherwise, they would fill each other's gaps where two lines overlap.
     */
    function drawDashes(points, own) {
      const toward = (from, to, distance) => {
        const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
        const t = length === 0 ? 0 : distance / length;
        return [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])];
      };
      const corners = points.map((point, i) => {
        if (i === 0 || i === points.length - 1) return 0;
        const lengths = [points[i - 1], points[i + 1]].map((other) =>
          Math.hypot(other[0] - point[0], other[1] - point[1]),
        );
        return Math.min(CORNER, ...lengths.map((length) => length / 2));
      });
      for (let i = 1; i < points.length; i += 1) {
        const ends = [
          toward(points[i - 1], points[i], corners[i - 1]),
          toward(points[i], points[i - 1], corners[i]),
        ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const [[x, y], [x2, y2]] = ends;
        addLine(`M${position(x, y)}L${position(x2, y2)}`, own, {
          "stroke-dasharray": `${DASH} ${DASH_GAP}`,
          "stroke-dashoffset": x === x2 ? y : x,
        });
        if (corners[i] === 0) continue;
        const start = toward(points[i], points[i - 1], corners[i]);
        const end = toward(points[i], points[i + 1], corners[i]);
        // One dash in the middle of the corner.
        addLine(
          `M${position(...start)}Q${position(...points[i])} ${position(...end)}`,
          own,
          { pathLength: 16, "stroke-dasharray": "0 4 8 16" },
        );
      }
    }

    /** Draw a line through [along, across] points, with round corners. */
    function drawLine(points, own) {
      if (!own.has(0)) {
        drawDashes(points, own);
        return;
      }
      let path = `M${position(...points[0])}`;
      for (let i = 1; i < points.length - 1; i += 1) {
        const [a, b, c] = points.slice(i - 1, i + 2);
        const toward = ([x, y]) => {
          const length = Math.hypot(x - b[0], y - b[1]);
          const t = length === 0 ? 0 : Math.min(CORNER / length, 0.5);
          return [b[0] + t * (x - b[0]), b[1] + t * (y - b[1])];
        };
        path += `L${position(...toward(a))}Q${position(...b)} ${position(...toward(c))}`;
      }
      path += `L${position(...points.at(-1))}`;
      addLine(path, own);
    }

    /** The way from a stop to the level where a line branches off after it. */
    function leave({ from: node, opens }, level) {
      const channel = along[node] + (opens ? 0 : CHANNEL);
      return [
        [opens ? channel + TURN : along[node], across(node)],
        [channel, across(node)],
        [channel, level],
      ];
    }

    /** Same, back from there to a stop. */
    function join({ to: node, closes }, level) {
      const channel = along[node] - (closes ? 0 : CHANNEL);
      return [
        [channel, level],
        [channel, across(node)],
        [closes ? channel - TURN : along[node], across(node)],
      ];
    }

    // A line that closes a loop ends where the corner of the other one follows.
    const shorten = ({ from, to, opens, closes }) => [
      [along[from] + (opens ? TURN : 0), across(from)],
      [along[to] - (closes ? TURN : 0), across(to)],
    ];

    for (const chain of chains) {
      const { nodes, inner, entries, exits, across: level } = chain;
      for (const edge of inner) {
        drawLine(shorten(edge), edge.services);
      }
      if (nodes.length === 0) {
        const [edge] = entries;
        drawLine(
          [...leave(edge, level), ...join(edge, level)],
          edge.services,
        );
        const directions = new Set(edge.trips.map(({ forward }) => forward));
        if (directions.size === 1) {
          const middle = (chain.start + chain.end) / 2;
          drawArrow(middle, level, [...directions][0], edge);
        }
        continue;
      }
      for (const edge of entries) {
        drawLine(
          [...leave(edge, level), [along[edge.to], level]],
          edge.services,
        );
      }
      for (const edge of exits) {
        drawLine(
          [[along[edge.from], level], ...join(edge, level)],
          edge.services,
        );
      }
    }

    for (const { edge, stop, turn, isFlat, shift } of straight) {
      const at = along[turn] + shift;
      const end = [
        shift === 0 ? at - turns[turn] * TURN : along[turn], across(turn),
      ];
      const corner = [[at, across(stop)], [at, across(turn)]];
      drawLine(
        [[along[stop], across(stop)], ...(isFlat ? [] : corner), end],
        edge.services,
      );
    }

    function createArrow(at, level, forward) {
      const tip = forward ? 4 : -4;
      const points = [[at - tip, level - 5], [at + tip, level], [at - tip, level + 5]];
      const d = `M${points.map((point) => position(...point)).join("L")}`;
      return createShape("path", { class: "arrow", d, stroke: color });
    }

    /** Show the direction on a line without any stops. */
    function drawArrow(at, level, forward, edge) {
      // A tag in the middle of the line would cover the arrow.
      const tag = layout.tags.find(({ edges }) => edges.includes(edge));
      const shift = tag ? tag.length / 2 + 12 : 0;
      const arrow = createArrow(at, level, forward);
      arrow.setAttribute("transform", `translate(${position(shift, 0)})`);
      layerFor(edge.services).append(arrow);
    }

    const texts = [];

    /** Add text whose middle or start is at a position. */
    function addText(className, text, [x, y], isUprightText) {
      const element = document.createElement("div");
      element.className = className;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      if (text !== null) writeText(element, text, isUprightText);
      texts.push(element);
      return element;
    }

    const connectors = findConnectors(chains, chainOf, along, straight).map(
      ({ at, ends }) => ({
        at, levels: ends.map((index) => chains[index].across),
      }),
    );

    /**
     * Where to write the name of a road between the ends of its bracket: in the
     * middle, or as close to it as possible without another line behind it.
     */
    function findClearing({ across: level }, road, start, end) {
      const measure = isVertical ? verticalLength : horizontalLength;
      const room = measure(road, ROAD_SIZE) / 2 + 4;
      const lines = connectors
        .filter(({ levels }) =>
          Math.min(...levels) < level - BRACKET - 4 &&
          Math.max(...levels) > level - BRACKET - ROAD_SIZE,
        )
        .map(({ at }) => at);
      const middle = (start + end) / 2;
      // Names that are longer than their bracket may move a little, too.
      const reach = Math.max((end - start) / 2 - room, OVERHANG);
      const [clearing = middle] = [
        middle, ...lines.flatMap((at) => [at - room, at + room]),
      ]
        .filter(
          (at) =>
            Math.abs(at - middle) <= reach &&
            lines.every((other) => Math.abs(other - at) >= room - 0.01),
        )
        .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
      return clearing;
    }

    const isVirtual = (node) => entry[3][node] === -1;
    // Which directions stop where, for the shown services.
    const stops = along.map(() => new Set());
    services.forEach(([, , , trips], service) => {
      if (selected !== null && service !== selected) return;
      for (const [forward, ...codes] of trips) {
        for (const code of codes) {
          if (code & 1 || isVirtual(code >> 1)) stops[code >> 1].add(forward);
        }
      }
    });

    for (const { chain, road, nodes } of layout.brackets) {
      const level = chain.across - BRACKET;
      const start = along[nodes[0]] - BRACKET_REACH;
      const end = along[nodes.at(-1)] + BRACKET_REACH;
      const isUsed = nodes.some((node) => stops[node].size > 0);
      const points = [
        `M${position(start, level + TICK)}`,
        `L${position(start, level - TICK)}`,
        `M${position(end, level + TICK)}`,
        `L${position(end, level - TICK)}`,
        `M${position(start, level)}`,
        `L${position(end, level)}`,
      ];
      (isUsed ? normal : faded).append(
        createShape("path", { class: "bracket", d: points.join("") }),
      );
      const at = findClearing(chain, road, start, end);
      const label = addText("road", road, position(at, level - 5), isVertical);
      label.classList.toggle("faded", !isUsed);
    }

    const marks = findMarks(services, selected);
    const times = [];
    along.forEach((at, node) => {
      if (turns[node] !== 0) return;
      const level = across(node);
      const directions = stops[node];
      const [x, y] = position(at, level);
      const group = directions.size > 0 ? normal : faded;
      const name = entry[1][node];
      const isFound = isMarked(name);
      const mark = marks.get(node);
      const kind = mark === undefined ? "" : ` ${mark}`;
      if (isFound) {
        group.append(
          createShape("circle", { class: "found", cx: x, cy: y, r: DOT + 5 }),
        );
      }
      if (isVirtual(node)) {
        // No bus stops here, so there is only the direction, if it matters.
        if (directions.size === 1) {
          const arrow = createArrow(at, level, [...directions][0]);
          arrow.classList.toggle("buffer", mark === "buffer");
          group.append(arrow);
        }
      } else if (directions.size === 1) {
        const [forward] = directions;
        const tip = forward ? DOT + 2 : -DOT - 2;
        const points = [
          position(at + tip, level),
          position(at - 0.75 * tip, level - DOT - 1.5),
          position(at - 0.75 * tip, level + DOT + 1.5),
        ];
        group.append(
          createShape("polygon", {
            class: `stop${kind}`, points: points.join(" "),
          }),
        );
      } else {
        group.append(
          createShape("circle", { class: `stop${kind}`, cx: x, cy: y, r: DOT }),
        );
      }
      const room = layout.isLive && !isVertical ? TIMES_ACROSS : 0;
      const place = position(at, level + NAME_GAP + room);
      const label = addText(`name${kind}`, null, place);
      if (mark !== undefined) label.title = MARK_TITLES[mark];
      const lines = document.createElement("span");
      for (const part of layout.lines[node]) {
        const line = document.createElement("span");
        writeText(line, part, !isVertical);
        lines.append(line);
      }
      label.append(lines);
      label.classList.toggle("faded", directions.size === 0);
      label.classList.toggle("marked", isFound);
      label.classList.toggle("virtual", isVirtual(node));
      if (!layout.isLive || directions.size === 0 || isVirtual(node)) return;
      // On phones, the times follow the name on the same line.
      const clock = isVertical
        ? label.appendChild(document.createElement("div"))
        : addText("", null, position(at, level + NAME_GAP - 2));
      clock.className = "times";
      for (const forward of [...directions].sort((a, b) => b - a)) {
        const element = document.createElement("span");
        clock.append(element);
        times.push({ element, forward, node });
      }
    });

    for (const { node, edges, chain, text, title, width, length, own } of
      layout.tags) {
      let at;
      if (chain.middle !== undefined) {
        at = chain.middle;
      } else if (node !== undefined) {
        at = along[node] - DOT - TAG_GAP - length / 2 - 2;
      } else if (chain.nodes.length === 0) {
        at = (chain.start + chain.end) / 2;
      } else if (chain.exits.includes(edges[0])) {
        at = along[edges[0].from] + HALF + TAG_GAP + length / 2;
      } else {
        // Right before the first stop of the branch.
        const { to } = edges[0];
        const isJoined = !chain.entries.includes(edges[0]) &&
          layout.sides.before.has(to);
        const gap = isJoined ? JUNCTION : BRACKET_REACH;
        at = along[to] - gap - TAG_GAP - length / 2;
      }
      // On phones, the tag must not cover the names of the line beside it.
      const shift = isVertical ? Math.max(0, width / 2 - BRACKET - 8) : 0;
      const tag = addText("tag", text, position(at, chain.across + shift));
      tag.title = title;
      tag.style.borderColor = color;
      tag.classList.toggle("faded", !isShown(own));
    }
    return { nodes: [svg, ...texts], times };
  }

  window.lineDiagram = { layOut, draw };
})();
