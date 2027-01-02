(async () => {
  "use strict";

  const { routes, termini, notes, version } = window.BUS_DATA;
  const {
    LINE_COLORS,
    routeClass,
    createRoute,
    createRouteList,
    createZones,
    createOptions,
    createPlaceOptions,
    renderOption,
  } = window.busPage;
  const shapes = window.BUS_SHAPES;

  // Bits telling in which directions a route serves a stop.
  const DIRECTION_BITS = [1, 2]; // Outbound, inbound.
  const BOTH_DIRECTIONS = 3;
  const stops = window.BUS_DATA.stops.map(([lon, lat, stations]) => ({
    position: [lon, lat],
    stations: stations.map(([name, bearings, served, partial = []]) => ({
      name,
      bearings: bearings ? bearings.split(",") : [],
      served: served.map((code) => ({
        route: code >> 2,
        directions: code & 3,
        // By direction: which buses stop here, if not all of the route do.
        notes: DIRECTION_BITS.map((bit) => {
          const at = partial.findIndex(
            (value, i) => i % 2 === 0 && value === ((code & ~3) | bit),
          );
          return at === -1 ? "" : notes[partial[at + 1]];
        }),
        ids: [[], []], // By direction; only known in live mode.
      })),
    })),
  }));

  /** For every route: stop index -> directions in which it is served. */
  const routeStops = routes.map(() => new Map());
  stops.forEach(({ stations }, index) => {
    for (const { served } of stations) {
      for (const { route, directions } of served) {
        const known = routeStops[route].get(index) ?? 0;
        routeStops[route].set(index, known | directions);
      }
    }
  });

  // Routes whose buses go different ways. Their variants are only loaded when
  // needed: route -> [{ label, ids, ways }, ...], where `ids` are the variants
  // in the source and `ways` holds { lines, skipped } or null by direction.
  const variedRoutes = new Set(window.BUS_DATA.varied);
  let variants = new Map();

  /** Directions in which a selection (see selectedRoute) serves a stop. */
  function directionsAt(selection, stop) {
    const { route, directions = BOTH_DIRECTIONS, variant = null } = selection;
    const served = (routeStops[route].get(stop) ?? 0) & directions;
    if (variant === null) return served;
    return DIRECTION_BITS.filter((bit, direction) => {
      const way = variants.get(route)[variant].ways[direction];
      return served & bit && way !== null && !way.skipped.has(stop);
    }).reduce((a, b) => a | b, 0);
  }

  /** Stops of a selection. */
  function stopsOf(selection) {
    return [...routeStops[selection.route].keys()].filter(
      (stop) => directionsAt(selection, stop) !== 0,
    );
  }

  // OSM Bright, hosted by OpenFreeMap (no API key needed).
  const STYLE_URL = "https://tiles.openfreemap.org/styles/bright";
  const DOT_COLOR = "#173f8a";
  const MARK_COLOR = "#e3001b";
  const LINES_BELOW_DOTS = 13; // Zoom level from which dots cover the lines.
  const LABEL_ZOOM = 14; // Zoom level from which the stops show their names.
  const ALL_LABELS_ZOOM = 16; // Same, including names without a free place.
  const LABEL_SIZE = 11;
  const TIME_FONT = "Noto Sans Bold"; // Arrival times on the labels.
  const LABEL_INTERVAL = 150; // Milliseconds between updates while moving.
  const HIT_RADIUS = 6; // Extra pixels around the cursor, for small dots.
  const EDGE = 8; // Minimum gap between a box and the window edge.
  const CORNER_GAP = 14; // Between the route box and the edges of the map.
  const DRAG_THRESHOLD = 4;
  const HIDDEN_KEY = "hidden-layers"; // In the storage of the browser.
  const MAX_ARRIVALS = 6; // Buses in the box of a stop without scrolling.
  const ROUTE_PADDING = 40; // Between a selected route and the map edges.
  // The map stays if nothing on it would move by more pixels than this. Less
  // than the padding, so that the whole route is visible anyway.
  const MIN_SHIFT = 30;
  const MIN_FLIGHT = 600; // Shortest movement of the map, in milliseconds.
  // Routes whose buses go on right away at the end of the outbound trip. Found
  // by following single buses in the live data on 2027-01-01; they took at most
  // five minutes to the next stop, others stay there for a break.
  const THROUGH_ROUTES = [
    "41", "221", "253", "254", "670", "671", "672", "棕15",
  ];
  const WALK_COLOR = "#4b566d"; // Of the walks in a connection.
  const REST_OPACITY = 0.5; // Of a route after its terminus, see findRest.
  const SAME_PLACE = 400; // Metres between stops of one name, for the planner.
  const JOINED_ENDS = 700; // Metres between the ends of both directions there.
  const MIN_REST = 2; // A single stop is just a turn around some blocks.
  const OTHER_ROAD = 150; // Metres from a stop to the way there.
  const METRES_PER_LON = 100_900; // Around latitude 25 N.
  const METRES_PER_LAT = 110_800;
  const ANCHOR_GAP = 14; // Gap between a box and its cursor or stop.
  const LABEL_FONT = "Noto Sans Regular"; // Font of the base map.
  const FONT_TIMEOUT = 5000; // Longest wait for the fonts, in milliseconds.
  // Radius of the dots by zoom level.
  const DOT_SIZES = [[9, 1.1], [11, 1.9], [13, 3.4], [15, 5.5], [18, 9]];
  const ROUTE_DOT_EXTRA = 1.8; // The stops of a selected route are larger.
  // Arrival times: a status code of the source, and colours by urgency.
  const NOT_STOPPING = -2;
  const TIME_COLORS = { soon: "#c8102e", later: "#0b5cad", none: "#66718a" };
  // Phones use the fonts of this style sheet; other screens load none.
  const phoneFonts = window.matchMedia(
    document.getElementById("phone-fonts").media,
  );

  function loadFonts() {
    return Promise.allSettled([...document.fonts].map((font) => font.load()));
  }

  // The map draws every character once and keeps the picture, so the fonts
  // should be ready before.
  let fontsAreLate = false;
  const firstFonts = loadFonts();
  await Promise.race([
    firstFonts,
    new Promise((resolve) => {
      setTimeout(() => {
        fontsAreLate = true;
        resolve();
      }, FONT_TIMEOUT);
    }),
  ]);

  const mapElement = document.getElementById("map");
  const suggestions = document.getElementById("options");
  const tooltip = document.getElementById("tooltip"); // Follows the cursor.
  const pinnedBox = document.getElementById("pinned"); // Stays on a click.
  const routeBox = document.getElementById("selected-route");
  const planBox = document.getElementById("planner");
  const planButton = document.getElementById("plan-button");
  const layerMenu = document.getElementById("layers");
  const spotBox = document.getElementById("spot"); // At no stop in particular.

  const bounds = stops.reduce(
    (box, { position }) => box.extend(position),
    new maplibregl.LngLatBounds(),
  );
  const [west, south, east, north] = bounds.toArray().flat();

  const map = new maplibregl.Map({
    container: mapElement,
    style: STYLE_URL,
    bounds,
    fitBoundsOptions: { padding: 24 },
    maxBounds: [west - 0.6, south - 0.45, east + 0.6, north + 0.45],
    maxZoom: 19,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    localIdeographFontFamily: getComputedStyle(
      document.documentElement,
    ).getPropertyValue("--font"),
    attributionControl: {
      compact: true,
      customAttribution: [
        "臺北市政府、新北市政府",
        // Required by the licence of the icons.
        'Uicons by <a href="https://www.flaticon.com/uicons">Flaticon</a>',
      ],
    },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  /** Collapse the attribution to its icon; a click still expands it. */
  function collapseAttribution() {
    const control = mapElement.querySelector(".maplibregl-ctrl-attrib");
    control.classList.remove("maplibregl-compact-show");
    control.removeAttribute("open");
    // The native title would appear as an extra text box on hover.
    control.querySelector("summary").removeAttribute("title");
    mapElement.classList.add("ready");
  }

  /** Position of a stop, or of any other place, given as { position }. */
  function positionOf(place) {
    return typeof place === "number" ? stops[place].position : place.position;
  }

  function toPoint(place) {
    return {
      type: "Feature",
      id: typeof place === "number" ? place : undefined,
      properties: {},
      geometry: { type: "Point", coordinates: positionOf(place) },
    };
  }

  function toCollection(features) {
    return { type: "FeatureCollection", features };
  }

  function byZoom(...pairs) {
    return ["interpolate", ["linear"], ["zoom"], ...pairs.flat()];
  }

  /** Circle paint that grows with the zoom level, plus `extra` pixels. */
  function dotPaint(color, extra) {
    return {
      "circle-color": color,
      "circle-radius": byZoom(
        ...DOT_SIZES.map(([zoom, radius]) => [zoom, radius + extra]),
      ),
      "circle-stroke-color": "#fff",
      "circle-stroke-width": byZoom([10, 0], [12, 0.6], [15, 1.5]),
    };
  }

  let servedGlyphs = null; // Address of the characters of the base map.

  /**
   * Choose where the text on the map comes from, and draw it again. Without an
   * address, the map draws all characters with the local fonts.
   */
  function updateMapFonts() {
    map.setGlyphs(phoneFonts.matches ? null : servedGlyphs);
  }

  /** Hide the bus stops of the base map, which the dots already show. */
  function hideBaseStops() {
    for (const layer of map.getStyle().layers) {
      if (layer["source-layer"] !== "poi") continue;
      const isOther = ["!=", ["get", "class"], "bus"];
      const { filter } = layer;
      map.setFilter(layer.id, filter ? ["all", filter, isOther] : isOther);
    }
  }

  /** Show the names on the base map only in Chinese, without the English. */
  function useChineseNames() {
    const areas = new Set(["place", "water_name", "waterway"]);
    const chinese = [
      ["get", "name:zh-Hant"],
      ["get", "name:zh"],
    ];
    for (const layer of map.getStyle().layers) {
      const text = JSON.stringify(layer.layout?.["text-field"] ?? "");
      if (!text.includes("name:latin")) continue; // Such as road numbers.
      // "name:nonlatin" is `name` without any Latin letters. That removes the
      // second language of places, but would also shorten names like "OK超商".
      const local = areas.has(layer["source-layer"])
        ? ["coalesce", ["get", "name:zh-Hant"], ["get", "name:nonlatin"]]
        : ["get", "name"];
      map.setLayoutProperty(layer.id, "text-field", [
        "case",
        ["has", "name:nonlatin"],
        local,
        // Some brands only have an English name.
        ["coalesce", ...chinese, ["get", "name"]],
      ]);
    }
  }

  /** Make the road numbers light blue, unlike the labels of the stops. */
  function colorRoadNumbers() {
    const id = "highway-shield-non-us";
    if (!map.getLayer(id)) return;
    addBoxImage("road-number", "#d3ebfb", "#6daedb");
    map.setLayoutProperty(id, "icon-image", "road-number");
    map.setLayoutProperty(id, "icon-text-fit", "both");
    map.setLayoutProperty(id, "icon-text-fit-padding", [1, 4, 1, 4]);
    map.setPaintProperty(id, "text-color", "#14567f");
  }

  map.once("style.load", () => {
    hideBaseStops();
    useChineseNames();
    colorRoadNumbers();
    servedGlyphs = map.getGlyphs();
    if (phoneFonts.matches) updateMapFonts();
  });

  map.on("load", () => {
    collapseAttribution();
    // Place names stay readable above the dots.
    const firstLabel = map
      .getStyle()
      .layers.find(({ id }) => id.startsWith("label_"))?.id;
    map.addSource("stops", {
      type: "geojson",
      data: toCollection(stops.map((_, index) => toPoint(index))),
    });
    for (const id of [
      "shapes",
      "labels",
      "route-stops",
      "active",
      "marked-stops",
      "preview-route",
      "circles",
    ]) {
      map.addSource(id, { type: "geojson", data: toCollection([]) });
    }
    map.addLayer(
      {
        id: "circles",
        type: "fill",
        source: "circles",
        paint: { "fill-color": MARK_COLOR, "fill-opacity": 0.08 },
      },
      firstLabel,
    );
    map.addLayer(
      {
        id: "circle-edges",
        type: "line",
        source: "circles",
        paint: {
          "line-color": MARK_COLOR,
          "line-width": 1.5,
          "line-dasharray": [3, 2],
        },
      },
      firstLabel,
    );
    // Lines pass under the dots, except in the overview, where the dense dots
    // would hide them.
    addLines("shapes-near", { minzoom: LINES_BELOW_DOTS }, firstLabel);
    map.addLayer(
      {
        id: "stops",
        type: "circle",
        source: "stops",
        paint: dotPaint(DOT_COLOR, 0),
      },
      firstLabel,
    );
    addLines("shapes-far", { maxzoom: LINES_BELOW_DOTS }, firstLabel);
    addLabels();
    map.addLayer({
      id: "route-stops",
      type: "circle",
      source: "route-stops",
      paint: dotPaint("#ff7a00", ROUTE_DOT_EXTRA),
    });
    map.addLayer({
      id: "active",
      type: "circle",
      source: "active",
      paint: dotPaint("#e4572e", 2.5),
    });
    addPreviewLine("preview-glow", {
      "line-color": MARK_COLOR,
      // The animation sets these on every frame.
      "line-width-transition": { duration: 0 },
      "line-opacity-transition": { duration: 0 },
    });
    addPreviewLine("preview-outline", {
      "line-color": "#fff",
      "line-width": byZoom([10, 6], [14, 8], [18, 11]),
    });
    addPreviewLine("preview-line", {
      "line-color": MARK_COLOR,
      "line-width": byZoom([10, 3.5], [14, 5], [18, 7]),
    });
    map.addLayer({
      id: "marked-stops",
      type: "circle",
      source: "marked-stops",
      paint: dotPaint(MARK_COLOR, 2.5),
    });
    updateStopLayer();
    updateCircles();
    drawSelection(); // Something may have been selected while loading.
  });

  /** Add a rounded rectangle that stretches around the text on it. */
  function addBoxImage(id, fill, border) {
    const size = 24;
    const corner = 8;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    context.beginPath();
    context.roundRect(1, 1, size - 2, size - 2, corner - 1);
    context.fillStyle = fill;
    context.fill();
    context.strokeStyle = border;
    context.lineWidth = 1.5;
    context.stroke();
    const middle = [[corner, size - corner]]; // Without the rounded corners.
    map.addImage(id, context.getImageData(0, 0, size, size), {
      pixelRatio: 2,
      stretchX: middle,
      stretchY: middle,
    });
  }

  /** Add the names of the stops. Their places come from updateLabels. */
  function addLabels() {
    addBoxImage("label", "#fff", "#9aa7bf");
    map.addLayer({
      id: "labels",
      type: "symbol",
      source: "labels",
      layout: {
        "text-field": [
          "format",
          ["get", "name"],
          {},
          ...[0, 1].flatMap((i) => [
            ["coalesce", ["get", `time${i}`], ""],
            {
              "text-font": ["literal", [TIME_FONT]],
              "text-color": [
                "to-color",
                ["coalesce", ["get", `color${i}`], TIME_COLORS.none],
              ],
            },
          ]),
        ],
        "text-font": [LABEL_FONT],
        "text-size": LABEL_SIZE,
        "text-max-width": 100, // The names contain their line breaks.
        "text-offset": ["array", "number", 2, ["get", "offset"]],
        // Still hides the names of the base map that are in the way.
        "text-overlap": "always",
        "icon-image": "label",
        "icon-text-fit": "both",
        "icon-text-fit-padding": [2, 4, 2, 4],
        "icon-overlap": "always",
      },
      paint: {
        "text-color": "#17233b",
        "text-opacity": 0.85,
        "icon-opacity": 0.75,
      },
    });
  }

  function addPreviewLine(id, paint) {
    map.addLayer({
      id,
      type: "line",
      source: "preview-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint,
    });
  }

  /** Add the route lines on top of a white outline. */
  function addLines(id, zoomRange, before) {
    const layout = { "line-cap": "round", "line-join": "round" };
    // Keep right, so that both directions of a road stay visible.
    const offset = byZoom([10, 1], [14, 2], [18, 3]);
    const layer = { type: "line", source: "shapes", layout, ...zoomRange };
    map.addLayer(
      {
        ...layer,
        id: `${id}-outline`,
        paint: {
          "line-color": "#fff",
          "line-offset": offset,
          "line-width": byZoom([10, 4], [14, 6.5], [18, 9]),
        },
      },
      before,
    );
    map.addLayer(
      {
        ...layer,
        id,
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": ["get", "opacity"],
          "line-offset": offset,
          "line-width": byZoom([10, 2.2], [14, 3.8], [18, 5.5]),
        },
      },
      before,
    );
  }

  // What the user has switched off: "stops", "names". The stops and names of a
  // selected route or connection do not count as "stops".
  const hiddenLayers = new Set(readHiddenLayers());

  function readHiddenLayers() {
    try {
      return localStorage.getItem(HIDDEN_KEY)?.split(",").filter(Boolean) ?? [];
    } catch {
      return []; // The browser may not allow any storage.
    }
  }

  function updateStopLayer() {
    if (!map.getLayer("stops")) return;
    const visibility = hiddenLayers.has("stops") ? "none" : "visible";
    map.setLayoutProperty("stops", "visibility", visibility);
  }

  /** Return the index of the stop nearest to a map pixel, or null. */
  function findStop({ x, y }) {
    if (!map.getLayer("route-stops")) return null;
    const hits = map.queryRenderedFeatures(
      [
        [x - HIT_RADIUS, y - HIT_RADIUS],
        [x + HIT_RADIUS, y + HIT_RADIUS],
      ],
      { layers: ["stops", "route-stops"] },
    );
    let nearest = null;
    let shortest = Infinity;
    for (const { id } of hits) {
      const position = map.project(stops[id].position);
      const distance = Math.hypot(position.x - x, position.y - y);
      if (distance < shortest) {
        shortest = distance;
        nearest = id;
      }
    }
    return nearest;
  }

  /** Text on the buses that stop at a place, in all directions served. */
  function describeBuses({ route, directions, notes: [outbound, inbound] }) {
    if (directions !== BOTH_DIRECTIONS) return outbound || inbound;
    if (outbound === inbound) return outbound;
    return [outbound, inbound]
      .map((note, i) => note && `${toward(route, DIRECTION_BITS[i])}：${note}`)
      .filter(Boolean)
      .join("，");
  }

  /**
   * Like createRouteList, with buttons that select a route. If only some buses
   * of a route stop here, a text tells which ones.
   */
  function createRouteButtons(served) {
    const list = document.createElement("ul");
    list.className = "routes";
    for (const entry of served) {
      const { route, directions } = entry;
      const button = createRoute("button", route);
      button.type = "button";
      button.dataset.route = route;
      button.dataset.directions = directions;
      const item = document.createElement("li");
      item.append(button);
      const buses = describeBuses(entry);
      if (buses) {
        const variant = document.createElement("span");
        variant.className = "variant";
        variant.textContent = buses;
        item.classList.add("partial");
        item.append(variant);
      }
      list.append(item);
    }
    return list;
  }

  /** Where the buses of a route go in one direction. */
  function toward(route, bit) {
    const [departure, destination] = termini[route];
    return `往${bit === DIRECTION_BITS[0] ? destination : departure}`;
  }

  function describeArrival(seconds) {
    return window.busPage.describeArrival(seconds, live.state);
  }

  let timeCells = []; // Elements for the arrivals and their stop IDs.

  /**
   * Like createRouteButtons, with one bus and its arrival time per row. If the
   * buses of a route go different ways, the row also tells which one it takes.
   */
  function createArrivals(served) {
    const list = document.createElement("ul");
    for (const entry of served) {
      const { route, directions } = entry;
      DIRECTION_BITS.forEach((bit, direction) => {
        if (!(directions & bit)) return;
        const button = createRoute("button", route);
        button.type = "button";
        button.dataset.route = route;
        button.dataset.directions = bit;
        const time = document.createElement("span");
        const details = document.createElement("div");
        details.className = "details";
        if (directions === BOTH_DIRECTIONS) {
          // Tells the two rows of the route apart.
          const end = document.createElement("span");
          end.textContent = toward(route, bit);
          details.append(end);
        }
        const variant = document.createElement("span");
        variant.className = "variant";
        details.append(variant);
        // The IDs may only arrive later, so they are not read yet.
        timeCells.push({
          time,
          variant,
          note: entry.notes[direction],
          // None if only a bus of another route with the same IDs is coming.
          getIds: () => {
            const ids = entry.ids[direction];
            return live.isOther(route, ids) ? [] : ids;
          },
        });
        const item = document.createElement("li");
        item.append(button, details, time);
        list.append(item);
      });
    }
    return list;
  }

  function updateArrivals() {
    for (const { time, variant, note, getIds } of timeCells) {
      const { text, urgency } = describeArrival(live.getArrival(getIds()));
      // The variant of the next bus, or else all that stop here.
      variant.textContent = live.getVariant(getIds())?.label ?? note;
      time.textContent = text;
      time.className = `time ${urgency}`;
    }
  }

  /** Fill the pinned box with the next bus of every route at a stop. */
  function renderArrivals(index) {
    timeCells = [];
    const [first, ...others] = stops[index].stations.flatMap(
      ({ name, served }) => {
        const heading = document.createElement("h2");
        heading.textContent = name;
        return [heading, createArrivals(served)];
      },
    );
    const area = document.createElement("div");
    area.className = "arrivals";
    area.ariaLive = "off"; // Screen readers need not repeat every update.
    area.append(...others);
    updateArrivals();
    const foldButton = createFoldButton("路線清單", true);
    pinnedBox.replaceChildren(foldButton, first, area, createPlanButtons());
    pinnedBox.hidden = false;
    pinnedBox.classList.remove("wide", "folded");
    const rows = area.querySelectorAll("li");
    if (rows.length > MAX_ARRIVALS) {
      const { offsetTop, offsetHeight } = rows[MAX_ARRIVALS - 1];
      area.style.maxHeight = `${offsetTop + offsetHeight}px`;
      area.classList.add("scrolls");
    }
  }

  /** Buttons that make the pinned stop an end of a connection. */
  function createPlanButtons() {
    const area = document.createElement("div");
    area.className = "plan-buttons";
    for (const [end, text] of [["from", "從這裡出發"], ["to", "到這裡"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.end = end;
      button.textContent = text;
      area.append(button);
    }
    return area;
  }

  /** Button that folds and unfolds a part of a box. */
  function createFoldButton(label, isExpanded) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fold";
    button.ariaLabel = label;
    button.ariaExpanded = String(isExpanded);
    return button;
  }

  function toggleRoutes(button) {
    const folded = pinnedBox.classList.toggle("folded");
    button.ariaExpanded = String(!folded);
    placePinned(); // The size of the box has changed.
  }

  /** Fill a box with the station name(s) and routes of a stop. */
  function renderBox(box, index) {
    if (box === pinnedBox && live.isOn) {
      renderArrivals(index);
      return;
    }
    const createList = box === pinnedBox ? createRouteButtons : createRouteList;
    const content = stops[index].stations.flatMap(({ name, served }) => {
      const heading = document.createElement("h2");
      heading.textContent = name;
      return [heading, createList(served)];
    });
    if (box === pinnedBox) {
      content.unshift(createFoldButton("路線清單", true));
      content.push(createPlanButtons());
    }
    box.replaceChildren(...content);
    box.hidden = false;
    box.classList.remove("wide", "folded");
    if (box.offsetHeight > window.innerHeight - 2 * EDGE) {
      box.classList.add("wide");
    }
  }

  /** Put a box beside a map pixel, flipped or shifted to fit the window. */
  function placeBox(box, { x, y }) {
    const origin = mapElement.getBoundingClientRect();
    const fit = (anchor, size, limit) => {
      const after = anchor + ANCHOR_GAP;
      const before = anchor - ANCHOR_GAP - size;
      if (after + size <= limit - EDGE) return after;
      if (before >= EDGE) return before;
      return Math.max(EDGE, limit - EDGE - size);
    };
    const left = fit(origin.left + x, box.offsetWidth, window.innerWidth);
    const top = fit(origin.top + y, box.offsetHeight, window.innerHeight);
    moveBox(box, left, top);
  }

  let hovered = null;
  let pinned = null; // Selected stop.
  // Selected route as { route, directions, variant }. The variant is an index,
  // or null for all of them. Together with a pinned stop, the route was picked
  // from the box of that stop.
  let selectedRoute = null;
  let suggested = null; // Stop pointed at in the suggestions.
  let spot = null; // Place that is not a stop, as { position, name }.

  // Boxes moved by the user -> their position in the window.
  const draggedTo = new Map();

  function updateHighlight() {
    const isPlain = hovered !== null && hovered !== pinned;
    map
      .getSource("active")
      ?.setData(toCollection(isPlain ? [toPoint(hovered)] : []));
  }

  function createRing() {
    const element = document.createElement("div");
    element.className = "ring";
    element.ariaHidden = "true";
    return new maplibregl.Marker({ element });
  }

  const pinnedRing = createRing();
  const suggestedRing = createRing();

  /** Mark the selected and the suggested stop with a red dot and a ring. */
  function updateMarks() {
    const marks = [[pinnedRing, pinned]];
    // One ring is enough if both are the same stop.
    marks.push([suggestedRing, suggested === pinned ? null : suggested]);
    for (const [ring, index] of marks) {
      if (index === null) ring.remove();
      else ring.setLngLat(stops[index].position).addTo(map);
    }
    const places = marks.map(([, index]) => index);
    const marked = [...places, planned.from, planned.to, spot].filter(
      (place) => place !== null,
    );
    map
      .getSource("marked-stops")
      ?.setData(toCollection(marked.map(toPoint)));
  }

  function setHovered(index, point) {
    if (index !== hovered) {
      hovered = index;
      mapElement.classList.toggle("on-stop", index !== null);
      // The pinned stop already shows its own box.
      if (index === null || index === pinned) tooltip.hidden = true;
      else renderBox(tooltip, index);
      updateHighlight();
    }
    if (!tooltip.hidden) placeBox(tooltip, point);
  }

  function moveBox(box, x, y) {
    box.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** Put a box where the user dropped it, but inside the window. */
  function placeDragged(box) {
    const { x, y } = draggedTo.get(box);
    const right = window.innerWidth - EDGE - box.offsetWidth;
    const bottom = window.innerHeight - EDGE - box.offsetHeight;
    const top = Math.min(mapElement.offsetTop + EDGE, bottom);
    moveBox(
      box,
      Math.max(EDGE, Math.min(x, right)),
      Math.max(top, Math.min(y, bottom)),
    );
  }

  /** Put a box in the first corner that the other boxes leave free. */
  function placeInCorner(box, others) {
    if (box.hidden) return;
    if (draggedTo.has(box)) {
      placeDragged(box);
      return;
    }
    const { offsetWidth: width, offsetHeight: height } = box;
    const right = window.innerWidth - CORNER_GAP - width;
    const top = mapElement.offsetTop + CORNER_GAP;
    const bottom = window.innerHeight - CORNER_GAP - height;
    const corners = [
      [CORNER_GAP, top],
      [right, top],
      [CORNER_GAP, bottom],
    ];
    const areas = others
      .filter(({ hidden }) => !hidden)
      .map((other) => other.getBoundingClientRect());
    const isFree = ([x, y]) =>
      areas.every(
        (area) =>
          x + width < area.left || x > area.right ||
          y + height < area.top || y > area.bottom,
      );
    moveBox(box, ...(corners.find(isFree) ?? corners[0]));
  }

  function placeRouteBox() {
    placeInCorner(routeBox, [pinnedBox, planBox]);
  }

  /** It stays in its corner, or the results would jump around. */
  function placePlanBox() {
    placeInCorner(planBox, []);
  }

  // Arrival times of the selected route in live mode: what (nearly) all stops
  // of a direction have in common, and the rest by stop.
  let routeTimes = { common: new Map(), byStop: new Map() };

  function updateRouteTimes() {
    routeTimes = { common: new Map(), byStop: new Map() };
    if (!live.isOn || selectedRoute === null) return;
    const { route, directions, variant } = selectedRoute;
    const own = variant === null ? null : variants.get(route)[variant].ids;
    DIRECTION_BITS.forEach((bit, direction) => {
      if (!(directions & bit)) return;
      const served = stopsOf({ route, directions: bit, variant });
      const all = served.map((stop) => {
        const ids = stops[stop].stations
          .flatMap(({ served }) => served)
          .filter((entry) => entry.route === route)
          .flatMap((entry) => entry.ids[direction]);
        const seconds = live.getArrival(ids);
        const next = own === null ? null : live.getVariant(ids);
        const isOther =
          live.isOther(route, ids) || (next !== null && !own.has(next.id));
        return { stop, bit, seconds, isOther, ...describeArrival(seconds) };
      });
      // Buses of other variants say nothing about the selected one.
      const times = all.filter(({ isOther }) => !isOther);
      if (times.length === 0) return;
      // Single stops that are left out do not matter for the whole route.
      const regular = times.filter(
        ({ seconds }) => seconds !== null && seconds !== NOT_STOPPING,
      );
      const [{ text, isStatus }] = regular.length > 0 ? regular : times;
      const isCommon =
        isStatus &&
        times.length === all.length &&
        regular.every((time) => time.text === text);
      if (isCommon) routeTimes.common.set(bit, text);
      for (const time of times) {
        if (isCommon && time.text === text) continue;
        const known = routeTimes.byStop.get(time.stop);
        if (known) known.push(time);
        else routeTimes.byStop.set(time.stop, [time]);
      }
    });
  }

  /** Arrival times to append to the label of a stop, at most two. */
  function labelTimes({ route }, stop) {
    const times = routeTimes.byStop.get(stop) ?? [];
    const served = directionsAt(selectedRoute, stop);
    return times.map(({ bit, text, urgency }) => ({
      // At a stop for both directions, the times need an explanation.
      text:
        served === BOTH_DIRECTIONS
          ? `\n${toward(route, bit)} ${text}`
          : `  ${text}`,
      color: TIME_COLORS[urgency],
    }));
  }

  /** Lines about a whole direction of the selected route, in live mode. */
  function describeCommon(available) {
    const { route, directions } = selectedRoute;
    const { common } = routeTimes;
    const shown = DIRECTION_BITS.filter((bit) => directions & available & bit);
    const texts = new Set(shown.map((bit) => common.get(bit)));
    if (texts.size === 1) return [...texts].filter(Boolean);
    return [...common].map(([bit, text]) => `${toward(route, bit)}：${text}`);
  }

  // Fares and departures of all routes (see scripts/route_info.py). They are
  // only loaded once the user unfolds them.
  let routeInfo = null;
  let isUnfolded = false; // Stays the same for the next route.

  const infoButton = createFoldButton("路線資訊", false);
  const routeBody = document.createElement("div"); // Scrolls if necessary.
  routeBody.className = "body";
  let bodyKey = ""; // Tells what the body shows.

  /**
   * Show first to last departure and the headways by day.
   *
   * @param {Array} rows [directions, days, first to last, further lines].
   */
  function createSchedule(rows) {
    const { route, directions } = selectedRoute;
    const [departure, destination] = termini[route];
    const shown = rows.filter(([bits]) => bits & directions);
    const list = document.createElement("div");
    list.className = "schedule";
    if (shown.length === 0) list.textContent = "未提供";
    for (const [bits, days, span, lines] of shown) {
      const row = document.createElement("p");
      const day = document.createElement("strong");
      day.textContent = days;
      row.append(day, ` ${span}`);
      if (directions === BOTH_DIRECTIONS && bits !== BOTH_DIRECTIONS) {
        const end = bits === DIRECTION_BITS[0] ? destination : departure;
        day.after(` 往${end}`);
      }
      list.append(row);
      for (const line of lines) list.append(createLine("line", line));
    }
    return list;
  }

  function createLine(className, text) {
    const line = document.createElement("p");
    line.className = className;
    line.textContent = text;
    return line;
  }

  /** List fare, buffer zone, first and last buses and headways of the route. */
  function createInfo(info, headways) {
    const [fare, buffer, ends, endRemarks, , headwayRemarks] = info;
    const toRemarks = (texts) =>
      texts.map((text) => createLine("remark", text));
    const list = document.createElement("dl");
    for (const [title, ...content] of [
      ["收費方式", fare],
      ["分段緩衝", createZones(buffer)],
      ["頭末班車", createSchedule(ends), ...toRemarks(endRemarks)],
      ["發車間隔", headways, ...toRemarks(headwayRemarks)],
    ]) {
      const term = document.createElement("dt");
      term.textContent = title;
      const description = document.createElement("dd");
      description.append(...content);
      list.append(term, description);
    }
    return list;
  }

  /**
   * Show the information about the selected route if it is unfolded, and the
   * variants in its directions as buttons, if there are several.
   */
  function renderRouteBody() {
    const { route, directions, variant } = selectedRoute;
    const info = isUnfolded && routeInfo !== null ? routeInfo[route] : null;
    const known = variants.get(route);
    const key = [route, directions, known !== undefined, info !== null].join();
    // Keeping the elements also keeps the focus and the scroll position.
    if (bodyKey !== key) {
      bodyKey = key;
      const shown = (known ?? [])
        .map(({ label, ways }, index) => ({ label, ways, index }))
        .filter(({ ways }) =>
          ways.some((way, i) => way !== null && directions & DIRECTION_BITS[i]),
        );
      const isSingle = shown.length < 2;
      // Some variants have no timetable, as the source does not tell their
      // departures from those of the others.
      const timed = shown.filter(({ index }) => info?.[4][index]);
      const timetables = timed.map(({ index }) =>
        JSON.stringify(info[4][index]),
      );
      const isCommon = new Set(timetables).size < 2;
      routeBody.replaceChildren();
      if (info !== null) {
        const only = timed[0]?.index ?? 0;
        const isReady = !variedRoutes.has(route) || known !== undefined;
        const headways =
          isCommon && isReady ? createSchedule(info[4][only]) : "各支線如下";
        routeBody.append(createInfo(info, headways));
      }
      if (!isSingle) {
        const element = document.createElement("ul");
        element.className = "variants";
        for (const { label, index } of shown) {
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.variant = index;
          button.textContent = label;
          const item = document.createElement("li");
          item.append(button);
          if (!isCommon && info[4][index] !== null) {
            item.append(createSchedule(info[4][index]));
          }
          element.append(item);
        }
        routeBody.append(element);
      }
      routeBody.scrollTop = 0;
    }
    for (const button of routeBody.querySelectorAll("button")) {
      button.ariaPressed = String(Number(button.dataset.variant) === variant);
    }
    routeBody.hidden = routeBody.childElementCount === 0;
    routeBox.classList.toggle("unfolded", info !== null);
  }

  let loadingInfo = null; // Promise.

  /** Load the information about all routes and show that of the selected one. */
  function loadInfo() {
    loadingInfo ??= window.loadBusData("info.js", "BUS_INFO", version).then(
      (loaded) => {
        routeInfo = loaded.routes;
        renderRouteBox();
      },
      (error) => {
        console.warn(error);
        loadingInfo = null; // Try again next time.
        isUnfolded = false;
        renderRouteBox();
      },
    );
  }

  function toggleInfo() {
    isUnfolded = !isUnfolded;
    renderRouteBox();
  }

  let loadingVariants = null; // Promise.

  /** Load the variants of all routes and list those of the selected one. */
  function loadVariants() {
    loadingVariants ??= window
      .loadBusData("variants.js", "BUS_VARIANTS", version)
      .then(
        (loaded) => {
          const toWay = (way) =>
            way && { lines: way[0], skipped: new Set(way[1]) };
          variants = new Map(
            Object.entries(loaded.routes).map(([route, list]) => [
              Number(route),
              list.map(([label, ids, ...ways]) => ({
                label,
                // Negative IDs are not in the source, which has the same buses
                // as another variant there (see BYPASSES in corrections.py).
                ids: new Set(ids.map(Math.abs)),
                ways: ways.map(toWay),
              })),
            ]),
          );
          renderRouteBox();
        },
        (error) => {
          console.warn(error);
          loadingVariants = null; // Try again next time.
        },
      );
  }

  /** Show name, termini, variants and information of the selected route. */
  function renderRouteBox() {
    if (selectedRoute === null) {
      routeBox.hidden = true;
      draggedTo.delete(routeBox);
      return;
    }
    const { route, directions } = selectedRoute;
    if (variedRoutes.has(route)) loadVariants();
    if (isUnfolded) loadInfo();
    infoButton.ariaExpanded = String(isUnfolded);
    const heading = document.createElement("h2");
    heading.append(createRoute("span", route));
    const ends = document.createElement("p");
    const [departure, destination] = termini[route];
    // Some routes or variants have no inbound buses at all.
    const available = stopsOf(selectedRoute)
      .map((stop) => directionsAt(selectedRoute, stop))
      .reduce((a, b) => a | b, 0);
    const [outbound, inbound] = DIRECTION_BITS;
    ends.textContent = {
      [outbound]: `${departure} → ${destination}`,
      [inbound]: `${destination} → ${departure}`,
      [BOTH_DIRECTIONS]: `${departure} ↔ ${destination}`,
    }[directions & available];
    const notes = describeCommon(available).map((text) => {
      const note = document.createElement("p");
      note.className = "note";
      note.textContent = text;
      return note;
    });
    renderRouteBody();
    if (routeBody.parentElement !== routeBox) {
      routeBox.replaceChildren(infoButton, routeBody);
    }
    // Moving the button or the body would lose the focus.
    for (const child of [...routeBox.children]) {
      if (child !== infoButton && child !== routeBody) child.remove();
    }
    infoButton.after(heading, ends, ...notes);
    routeBox.hidden = false;
    const isTooLong = routeBody.scrollHeight > routeBody.clientHeight;
    routeBody.classList.toggle("scrolls", isTooLong);
    placeRouteBox();
  }

  /** Keep the pinned box next to its stop until the user drags it away. */
  function placePinned() {
    if (pinned === null) return;
    if (draggedTo.has(pinnedBox)) {
      placeDragged(pinnedBox);
      return;
    }
    const point = map.project(stops[pinned].position);
    const { clientWidth, clientHeight } = mapElement;
    const visible =
      point.x >= 0 && point.x <= clientWidth &&
      point.y >= 0 && point.y <= clientHeight;
    pinnedBox.hidden = !visible;
    if (visible) placeBox(pinnedBox, point);
  }

  /** Decode a line in the Encoded Polyline Algorithm Format (Google). */
  function decodeLine(text) {
    const line = [];
    let i = 0;
    const next = () => {
      let value = 0;
      let shift = 0;
      let chunk;
      do {
        chunk = text.charCodeAt(i) - 63;
        i += 1;
        value |= (chunk & 0x1f) << shift;
        shift += 5;
      } while (chunk >= 0x20);
      return value & 1 ? ~(value >> 1) : value >> 1;
    };
    let lat = 0;
    let lon = 0;
    while (i < text.length) {
      lat += next();
      lon += next();
      line.push([lon / 1e5, lat / 1e5]);
    }
    return line;
  }

  /** Lines of a selection (see selectedRoute). */
  function linesOf({ route, directions = BOTH_DIRECTIONS, variant = null }) {
    const lines = DIRECTION_BITS.flatMap((bit, direction) => {
      if (!(directions & bit)) return [];
      if (variant === null) return shapes[route][direction];
      const way = variants.get(route)[variant].ways[direction];
      if (way === null) return [];
      // In some directions, all variants go the same way.
      return way.lines || shapes[route][direction];
    });
    return lines.map(decodeLine);
  }

  function toFeature(route, coordinates, opacity) {
    return {
      type: "Feature",
      properties: { color: LINE_COLORS[routeClass(route)], opacity },
      geometry: { type: "MultiLineString", coordinates },
    };
  }

  /** Shape of a selection (see selectedRoute). */
  function toShape(selection) {
    return toFeature(selection.route, linesOf(selection), 1);
  }

  /** Distance in metres, accurate enough within the region. */
  function distanceBetween(a, b) {
    return Math.hypot(
      (a[0] - b[0]) * METRES_PER_LON,
      (a[1] - b[1]) * METRES_PER_LAT,
    );
  }

  /** Nearest place on a line: { index of the segment, point, distance }. */
  function findOnLine(line, [lon, lat]) {
    let nearest = { index: 0, point: line[0], distance: Infinity };
    for (let index = 0; index < line.length - 1; index += 1) {
      const [a, b] = [line[index], line[index + 1]];
      const dx = (b[0] - a[0]) * METRES_PER_LON;
      const dy = (b[1] - a[1]) * METRES_PER_LAT;
      const along =
        (lon - a[0]) * METRES_PER_LON * dx + (lat - a[1]) * METRES_PER_LAT * dy;
      const part = Math.max(0, Math.min(1, along / (dx * dx + dy * dy || 1)));
      const point = [
        a[0] + (b[0] - a[0]) * part,
        a[1] + (b[1] - a[1]) * part,
      ];
      const distance = distanceBetween(point, [lon, lat]);
      if (distance < nearest.distance) {
        nearest = { index, part, point, distance };
      }
    }
    return nearest;
  }

  /** Stops of a selection with their names, in the order along its line. */
  function stopsAlong(line, selection) {
    return stopsOf(selection)
      .map((stop) => ({
        stop,
        names: stops[stop].stations
          .filter(({ served }) =>
            served.some(
              ({ route, directions }) =>
                route === selection.route && directions & selection.directions,
            ),
          )
          .map(({ name }) => name),
        place: findOnLine(line, stops[stop].position),
      }))
      .sort(
        ({ place: a }, { place: b }) => a.index - b.index || a.part - b.part,
      );
  }

  const NO_REST = { lines: [], stops: [] };
  const rests = new Map(); // Results of findRest.

  /**
   * Where the buses go on after the terminus, if a single direction is
   * selected and they return another way, as on routes 254 and 672. It ends at
   * the first stop that the selected direction also has.
   *
   * The stops have no order in the data, so it is taken from the line. With n
   * points on the line and k stops, this takes O(n k + k log k) time.
   */
  function findRest({ route, directions = BOTH_DIRECTIONS, variant = null }) {
    if (directions === BOTH_DIRECTIONS) return NO_REST;
    const key = `${route},${directions},${variant}`;
    if (!rests.has(key)) {
      rests.set(
        key,
        computeRest(
          { route, directions, variant },
          { route, directions: BOTH_DIRECTIONS - directions, variant },
        ),
      );
    }
    return rests.get(key);
  }

  function computeRest(own, other) {
    const ownLines = linesOf(own);
    const otherLines = linesOf(other);
    // The parts of a divided shape have no order.
    if (ownLines.length !== 1 || otherLines.length !== 1) return NO_REST;
    const [[ownLine], [line]] = [ownLines, otherLines];
    if (distanceBetween(ownLine.at(-1), line[0]) > JOINED_ENDS) return NO_REST;
    const ownStops = stopsAlong(ownLine, own);
    if (ownStops.length === 0) return NO_REST;
    const terminus = new Set(ownStops.at(-1).names);
    const known = new Set(ownStops.flatMap(({ names }) => names));
    const following = stopsAlong(line, other);
    const isRepeated = ({ names }, i) =>
      names.some((name) => known.has(name) && !(i === 0 && terminus.has(name)));
    const end = following.findIndex(isRepeated);
    const passed = end === -1 ? following : following.slice(0, end);
    // Stops across the road may have other names, but the buses just return the
    // way they came.
    const isElsewhere = ({ stop }) =>
      findOnLine(ownLine, stops[stop].position).distance > OTHER_ROAD;
    if (passed.length < MIN_REST || !passed.some(isElsewhere)) return NO_REST;
    if (end === -1) return { lines: [line], stops: passed.map((s) => s.stop) };
    const { index, point } = following[end].place;
    return {
      lines: [[...line.slice(0, index + 1), point]],
      stops: passed.map(({ stop }) => stop),
    };
  }

  /** Stops to show for a selection, including those after the terminus. */
  function shownStops(selection) {
    return [...new Set([...stopsOf(selection), ...findRest(selection).stops])];
  }

  /** What to draw for a selection; the way after the terminus is paler. */
  function toShapes(selection) {
    const { lines } = findRest(selection);
    const own = toShape(selection);
    if (lines.length === 0) return [own];
    return [toFeature(selection.route, lines, REST_OPACITY), own];
  }

  // Connection between two stops, see planner.js. It is drawn while neither a
  // stop nor a route is selected.
  const planned = {
    isOpen: false,
    from: null,
    to: null,
    status: "",
    journeys: [],
    selected: 0,
    time: 0,
    mode: "fastest", // Or "direct": all routes between two circles.
    radius: 500, // Of these circles, in metres.
  };
  let network = null;
  let loadingNetwork = null; // Promise.
  let places = null; // Stop ID in the source -> stop and direction.

  function shownJourney() {
    if (selectedRoute !== null || pinned !== null) return null;
    return planned.journeys[planned.selected] ?? null;
  }

  function endsOfLegs({ legs }) {
    return legs.flatMap(({ stops }) => [stops[0], stops.at(-1)]);
  }

  /**
   * Part of the shape of a route between two stops in one direction. At the
   * terminus, it reaches to the end of the shape if the bus goes on there.
   */
  function cutShape(route, ids, way, { goesOn = false, hasCome = false } = {}) {
    const positions = way.map((stop) => stops[stop].position);
    for (const text of shapes[route][places.get(ids[0]).direction]) {
      const line = decodeLine(text);
      const start = hasCome
        ? { index: 0, part: 0, point: line[0] }
        : findOnLine(line, positions[0]);
      const end = goesOn
        ? { index: line.length - 2, part: 1, point: line.at(-1) }
        : findOnLine(line, positions.at(-1));
      if (start.index > end.index) continue;
      if (start.index === end.index && start.part > end.part) continue;
      const part = [
        start.point,
        ...line.slice(start.index + 1, end.index + 1),
        end.point,
      ];
      const isNear = (position) =>
        findOnLine(part, position).distance < OTHER_ROAD;
      if (positions.every(isNear)) return part;
    }
    return positions; // Straight lines between the stops.
  }

  function toLegShape(leg) {
    if (leg.type === "bus") {
      const { route, ids, terminus } = leg;
      if (terminus === null) {
        return toFeature(route, [cutShape(route, ids, leg.stops)], 1);
      }
      const back = terminus + 1; // First stop on the way back.
      const parts = [
        cutShape(route, ids.slice(0, back), leg.stops.slice(0, back), {
          goesOn: true,
        }),
        cutShape(route, ids.slice(back), leg.stops.slice(back), {
          hasCome: true,
        }),
      ];
      return toFeature(route, [parts.flat()], 1);
    }
    const line = leg.stops.map(positionOf);
    return {
      type: "Feature",
      properties: { color: WALK_COLOR, opacity: 1 },
      geometry: { type: "MultiLineString", coordinates: [line] },
    };
  }

  /** Show how far the user wants to walk for a direct bus. */
  function updateCircles() {
    const { from, to, mode, radius } = planned;
    const centres = mode === "direct" ? [from, to] : [];
    const features = centres
      .filter((stop) => stop !== null)
      .map((stop) => {
        const [lon, lat] = positionOf(stop);
        const ring = Array.from({ length: 65 }, (_, i) => {
          const angle = (i / 32) * Math.PI;
          return [
            lon + (radius * Math.cos(angle)) / METRES_PER_LON,
            lat + (radius * Math.sin(angle)) / METRES_PER_LAT,
          ];
        });
        return {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
        };
      });
    map.getSource("circles")?.setData(toCollection(features));
  }

  /** Name of a stop, or of the stop next to another place. */
  function namePlace(place) {
    if (typeof place !== "number") return place.name;
    return stops[place].stations.map(({ name }) => name).join("／");
  }

  let radiusFrame = 0;
  const { render: renderPlan, fields: planFields } = window.createPlanBox({
    box: planBox,
    // A bus may come, but too early to walk there or not as far as needed.
    describeStatus: (code) =>
      code >= 0 && code !== null ? "暫無可搭班次" : describeArrival(code).text,
    nameOf: namePlace,
    walkingTime: window.busPlanner.walkingTime,
    onClear(end) {
      Object.assign(planned, { [end]: null, journeys: [], status: "" });
      showPlan();
      updateMarks();
    },
    onRadius(metres) {
      planned.radius = metres;
      updateCircles();
      cancelAnimationFrame(radiusFrame);
      radiusFrame = requestAnimationFrame(() => {
        if (pinned !== null || selectedRoute !== null) select({});
        updatePlan({ isSteady: true });
      });
    },
    createRoute,
  });

  /** Load the order of the stops on all trips. Needs the stop IDs as well. */
  function loadNetwork() {
    loadingNetwork ??= Promise.all([
      window.loadBusData("diagrams.js", "BUS_DIAGRAMS", version),
      window.loadBusData("diagram-ids.js", "BUS_DIAGRAM_IDS", version),
    ]).then(
      ([{ diagrams }, { ids }]) => {
        loadedTrips = { diagrams, ids };
        updatePlan();
      },
      (error) => {
        console.warn(error);
        loadingNetwork = null; // Try again next time.
      },
    );
  }

  let loadedTrips = null;

  /** Search again, with the latest arrival times. */
  function findJourneys() {
    const { from, to } = planned;
    planned.journeys = [];
    if (from === null || to === null) return "";
    if (from === to) return "起點和終點是同一個站牌";
    if (!live.isOn) return "請開啟 LIVE，才能依即時到站時間規劃";
    loadNetwork();
    if (network === null && loadedTrips !== null && places !== null) {
      const positions = stops.map(({ position }) => position);
      network = window.busPlanner.createNetwork({
        positions,
        places,
        through: new Set(THROUGH_ROUTES.map((name) => routes.indexOf(name))),
        ...loadedTrips,
      });
    }
    if (network === null || live.state === "loading") {
      return live.state === "error" ? "無法載入資料，稍後會再試" : "搜尋中⋯";
    }
    planned.time = Date.now();
    const { mode, radius } = planned;
    planned.journeys =
      mode === "direct"
        ? window.busPlanner.findDirect(network, from, to, radius, live)
        : window.busPlanner.plan(network, from, to, live);
    if (planned.journeys.length > 0) return "";
    return mode === "direct"
      ? "沒有一班車可以直達，可以試試更大的半徑"
      : "找不到現在出發、轉乘兩次以內的路線";
  }

  /** With `isSteady`, the map does not move to the results. */
  function updatePlan({ isSteady = false } = {}) {
    if (planned.from === null && planned.to === null) return;
    const hadJourneys = planned.journeys.length > 0;
    const key = planned.journeys[planned.selected]?.key;
    planned.status = findJourneys();
    const index = planned.journeys.findIndex((journey) => journey.key === key);
    planned.selected = Math.max(0, index); // The bus may have left.
    showPlan();
    if (!hadJourneys && !isSteady) showJourney();
  }

  function showPlan() {
    renderPlan(planned);
    planButton.hidden = planned.isOpen;
    placePlanBox();
    updateCircles();
    if (selectedRoute === null && pinned === null) drawSelection();
  }

  /** Bring the selected connection into view. */
  function showJourney() {
    const journey = shownJourney();
    if (journey === null) return;
    const area = new maplibregl.LngLatBounds();
    for (const { geometry } of journey.legs.map(toLegShape)) {
      for (const position of geometry.coordinates.flat()) area.extend(position);
    }
    // Leave room for the box: beside it, or below it on phones.
    const { offsetWidth: width, offsetHeight: height } = planBox;
    const isWide = mapElement.clientWidth > 2 * width;
    const left = isWide ? width + CORNER_GAP : 0;
    const top = isWide
      ? 0
      : Math.min(height + CORNER_GAP, 0.65 * mapElement.clientHeight);
    const camera = map.cameraForBounds(area, {
      padding: {
        top: top + ROUTE_PADDING,
        bottom: ROUTE_PADDING,
        left: left + ROUTE_PADDING,
        right: ROUTE_PADDING,
      },
      maxZoom: 16,
    });
    if (camera) flyTo(camera);
  }

  function choosePlanEnd(end, stop) {
    planned.isOpen = true;
    planned[end] = stop;
    planned.journeys = [];
    if (!live.isOn) live.toggle(); // Needs the arrival times.
    select({});
    updatePlan();
  }

  /** Offer to use any place on the map as an end, or stop doing so. */
  function setSpot(position) {
    if (spot === null && position === null) return;
    spot = null;
    spotBox.hidden = position === null;
    if (position !== null) {
      const distances = stops.map((stop) =>
        distanceBetween(stop.position, position),
      );
      const metres = Math.min(...distances);
      const nearest = namePlace(distances.indexOf(metres));
      spot = { position, name: `${nearest}附近` };
      const heading = document.createElement("h2");
      heading.textContent = "這個位置";
      const note = document.createElement("p");
      note.textContent = `最近的站牌：${nearest}（${Math.round(metres)} 公尺）`;
      spotBox.replaceChildren(heading, note, createPlanButtons());
      placeSpot();
    }
    updateMarks();
  }

  function placeSpot() {
    if (spot === null) return;
    const point = map.project(spot.position);
    const { clientWidth, clientHeight } = mapElement;
    spotBox.hidden =
      point.x < 0 || point.x > clientWidth ||
      point.y < 0 || point.y > clientHeight;
    if (!spotBox.hidden) placeBox(spotBox, point);
  }

  spotBox.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button) choosePlanEnd(button.dataset.end, spot);
  });

  planBox.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    setSpot(null);
    const { action, index, value } = button.dataset;
    if (action === "journey") {
      planned.selected = Number(index);
      if (selectedRoute !== null || pinned !== null) select({});
      showPlan();
      showJourney();
      return;
    }
    planned.journeys = [];
    if (action === "mode") {
      planned.mode = value;
      if (selectedRoute !== null || pinned !== null) select({});
      updatePlan();
      return;
    }
    if (action === "swap") {
      [planned.from, planned.to] = [planned.to, planned.from];
      showPlan(); // Also with a single end.
      updatePlan();
      return;
    }
    Object.assign(planned, {
      isOpen: false,
      from: null,
      to: null,
      status: "",
      selected: 0,
    });
    draggedTo.delete(planBox);
    showPlan();
    updateMarks();
  });

  /** Routes to draw for the current selection. */
  function selectedShapes() {
    if (selectedRoute !== null) return toShapes(selectedRoute);
    if (pinned === null) return shownJourney()?.legs.map(toLegShape) ?? [];
    // A pole usually serves one direction; the other one uses the pole across
    // the road and is left out, unless the buses return another way.
    const served = stops[pinned].stations.flatMap((station) => station.served);
    // Uncategorised routes go first, below the coloured ones.
    const plainFirst = ({ route }) => (routeClass(route) ? 1 : 0);
    // The pale ways after a terminus must not cover the others.
    const isPale = ({ properties }) => (properties.opacity < 1 ? 1 : 0);
    return served
      .toSorted((a, b) => plainFirst(a) - plainFirst(b))
      .flatMap(toShapes)
      .sort((a, b) => isPale(b) - isPale(a));
  }

  const measure = document.createElement("canvas").getContext("2d");

  function measureText(text, font = LABEL_FONT) {
    const weight = font === TIME_FONT ? "bold " : "";
    // Setting the font every time makes the canvas notice a new font.
    measure.font = `${weight}${LABEL_SIZE}px "${font}", sans-serif`;
    return measure.measureText(text).width;
  }

  /** Break long names, before the bracket if there is one. */
  function wrapName(name) {
    if (name.length <= 12) return [name];
    const bracket = name.search(/[(（]/);
    const at = bracket > 3 ? bracket : Math.ceil(name.length / 2);
    return [name.slice(0, at), name.slice(at)];
  }

  // Name, size and position of the labels, in descending number of routes.
  const createLabels = () => stops
    .map(({ position, stations }, id) => {
      const names = [...new Set(stations.map(({ name }) => name))];
      const lines = names.flatMap(wrapName);
      const widths = lines.map((line) => measureText(line));
      const { x, y } = maplibregl.MercatorCoordinate.fromLngLat(position);
      const served = stations.flatMap((station) => station.served);
      return {
        id,
        name: lines.join("\n"),
        widths,
        mercator: [x, y],
        routeCount: new Set(served.map(({ route }) => route)).size,
      };
    })
    .sort((a, b) => b.routeCount - a.routeCount || a.id - b.id);
  let labels = createLabels();

  /** Size of a label with its arrival times, padding and border. */
  function labelSize({ widths }, times) {
    const lines = [...widths];
    for (const { text } of times) {
      const width = measureText(text.trimStart(), TIME_FONT);
      if (text.startsWith("\n")) lines.push(width);
      else lines.push(lines.pop() + measureText("  ", TIME_FONT) + width);
    }
    return {
      width: Math.max(...lines) + 9,
      height: 1.2 * LABEL_SIZE * lines.length + 5,
    };
  }

  function dotRadius(zoom) {
    const next = DOT_SIZES.findIndex(([level]) => level > zoom);
    if (next === 0) return DOT_SIZES[0][1];
    if (next === -1) return DOT_SIZES.at(-1)[1];
    const [fromZoom, from] = DOT_SIZES[next - 1];
    const [toZoom, to] = DOT_SIZES[next];
    return from + ((to - from) * (zoom - fromZoom)) / (toZoom - fromZoom);
  }

  let drawnLines = []; // Lines of the selection in Mercator coordinates.
  let placed = { zoom: null, area: null, places: new Map() };

  /** Area of the map in Mercator coordinates, enlarged on every side. */
  function visibleArea(worldSize, margin) {
    const { x, y } = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
    const reachX = ((0.5 + margin) * mapElement.clientWidth) / worldSize;
    const reachY = ((0.5 + margin) * mapElement.clientHeight) / worldSize;
    return [x - reachX, y - reachY, x + reachX, y + reachY];
  }

  /**
   * Choose which labels to show and where. Moving the map at the same zoom
   * level changes nothing until the prepared surroundings are used up.
   */
  function updateLabels(selectionChanged = false) {
    const source = map.getSource("labels");
    if (!source) return;
    const zoom = map.getZoom();
    const journey = shownJourney();
    const isPlain = selectedRoute === null && journey === null;
    const hasNoLabels =
      hiddenLayers.has("names") ||
      (isPlain && (zoom < LABEL_ZOOM || hiddenLayers.has("stops")));
    if (hasNoLabels) {
      if (placed.places.size > 0) source.setData(toCollection([]));
      placed = { zoom: null, area: null, places: new Map() };
      return;
    }
    const worldSize = 512 * 2 ** zoom;
    const sameZoom = zoom === placed.zoom;
    if (sameZoom && !selectionChanged) {
      const [left, top, right, bottom] = visibleArea(worldSize, 0);
      const { area } = placed;
      if (
        left >= area[0] && top >= area[1] &&
        right <= area[2] && bottom <= area[3]
      ) {
        return;
      }
    }

    const area = visibleArea(worldSize, 0.25);
    const [left, top, right, bottom] = area;
    const toPixels = ([x, y]) => [
      (x - left) * worldSize,
      (y - top) * worldSize,
    ];
    let onRoute = null;
    if (selectedRoute !== null) onRoute = new Set(shownStops(selectedRoute));
    else if (journey !== null) onRoute = new Set(endsOfLegs(journey));
    const radius = dotRadius(zoom);
    const candidates = [];
    const dots = [];
    const timesOf = new Map(); // Label -> arrival times.
    for (const label of labels) {
      const [mercatorX, mercatorY] = label.mercator;
      if (
        mercatorX < left || mercatorX > right ||
        mercatorY < top || mercatorY > bottom
      ) {
        continue;
      }
      const [x, y] = toPixels(label.mercator);
      const important = onRoute === null || onRoute.has(label.id);
      const extra = onRoute !== null && important ? ROUTE_DOT_EXTRA : 0;
      const full = radius + extra + 1.5; // With the white outline.
      if (important || !hiddenLayers.has("stops")) {
        dots.push({ x, y, radius: full, important });
      }
      // The box of the pinned stop already shows its name.
      if (important && label.id !== pinned) {
        const { id } = label;
        const times =
          selectedRoute === null ? [] : labelTimes(selectedRoute, id);
        timesOf.set(id, times);
        const size = labelSize(label, times);
        candidates.push({ id, x, y, ...size, gap: full + 3 });
      }
    }
    const lines = [];
    for (const line of drawnLines) {
      for (let i = 1; i < line.length; i += 1) {
        const [a, b] = [line[i - 1], line[i]];
        const isOutside =
          Math.max(a[0], b[0]) < left || Math.min(a[0], b[0]) > right ||
          Math.max(a[1], b[1]) < top || Math.min(a[1], b[1]) > bottom;
        if (!isOutside) lines.push([...toPixels(a), ...toPixels(b)]);
      }
    }
    const places = window.placeLabels({
      labels: candidates,
      dots,
      lines,
      showAll: zoom >= ALL_LABELS_ZOOM,
      previous: placed.places,
    });
    placed = { zoom, area, places };
    const features = labels
      .filter(({ id }) => places.has(id))
      .map(({ id, name }) => {
        const { offsetX, offsetY } = places.get(id);
        const offset = [offsetX / LABEL_SIZE, offsetY / LABEL_SIZE];
        const properties = { name, offset };
        timesOf.get(id).forEach(({ text, color }, i) => {
          properties[`time${i}`] = text;
          properties[`color${i}`] = color;
        });
        return { ...toPoint(id), properties };
      });
    source.setData(toCollection(features));
  }

  /** Use the fonts that have become available or that apply from now on. */
  async function changeFonts() {
    await loadFonts();
    labels = createLabels();
    if (servedGlyphs !== null) {
      updateMapFonts();
      // Lay out the names of the base map again.
      for (const [id, { type }] of Object.entries(map.getStyle().sources)) {
        if (type === "vector") map.refreshTiles(id);
      }
    }
    updateLabels(true);
  }

  phoneFonts.addEventListener("change", changeFonts);
  if (fontsAreLate) firstFonts.then(changeFonts);

  let labelTimer = null;

  /** Update the labels at regular intervals while the map moves. */
  function scheduleLabels() {
    labelTimer ??= setTimeout(() => {
      labelTimer = null;
      updateLabels();
    }, LABEL_INTERVAL);
  }

  function drawSelection() {
    const drawn = selectedShapes();
    map.getSource("shapes")?.setData(toCollection(drawn));
    drawnLines = drawn.flatMap(({ geometry }) =>
      geometry.coordinates.map((line) =>
        line.map((position) => {
          const { x, y } = maplibregl.MercatorCoordinate.fromLngLat(position);
          return [x, y];
        }),
      ),
    );
    const marked =
      selectedRoute === null
        ? (shownJourney()?.legs.flatMap((leg) => leg.stops) ?? []).filter(
            (place) => typeof place === "number",
          )
        : shownStops(selectedRoute);
    map.getSource("route-stops")?.setData(toCollection(marked.map(toPoint)));
    updateLabels(true);
    updateHighlight();
    updateMarks();
  }

  function isSelectedRoute({ route, directions }) {
    return (
      selectedRoute?.route === route && selectedRoute.directions === directions
    );
  }

  /** Highlight the selected route in the box of the pinned stop. */
  function updatePressed() {
    for (const button of pinnedBox.querySelectorAll("button.route")) {
      const { route, directions } = toRoute(button);
      // Live mode has a button for every direction, the normal mode has not.
      button.ariaPressed = String(
        selectedRoute?.route === route &&
          (selectedRoute.directions & directions) !== 0,
      );
    }
  }

  /** Replace the selection: a stop, a route, or a route at a stop. */
  function select({ stop = null, route = null }) {
    setSpot(null);
    selectedRoute = route === null ? null : { ...route, variant: null };
    if (stop !== pinned) {
      pinned = stop;
      draggedTo.delete(pinnedBox);
      if (stop === null) {
        pinnedBox.hidden = true;
      } else {
        tooltip.hidden = true;
        renderBox(pinnedBox, stop);
        pinnedBox.scrollTop = 0;
        placePinned();
      }
    }
    updatePressed();
    updateRouteTimes();
    renderRouteBox();
    drawSelection();
  }

  /** Show a single variant of the selected route, or all of them again. */
  function toggleVariant(variant) {
    const isShown = selectedRoute.variant === variant;
    selectedRoute = { ...selectedRoute, variant: isShown ? null : variant };
    updateRouteTimes();
    renderRouteBox();
    drawSelection();
  }

  /** Give every stop the IDs by which the source of the arrivals knows it. */
  function assignStopIds(ids) {
    let next = 0;
    places = new Map();
    for (const [stop, { stations }] of stops.entries()) {
      for (const entry of stations.flatMap(({ served }) => served)) {
        entry.ids = DIRECTION_BITS.map((bit, direction) => {
          if (!(entry.directions & bit)) return [];
          next += 1;
          const own = [ids[next - 1]].flat();
          for (const id of own) places.set(id, { stop, direction });
          return own;
        });
      }
    }
  }

  const liveButton = document.getElementById("live");
  let boxIsLive = false; // Whether the pinned box shows arrival times.

  /** Show the new arrival times, or that the live mode has been switched. */
  function showLive() {
    liveButton.ariaPressed = String(live.isOn);
    liveButton.dataset.state = live.state;
    if (live.isOn !== boxIsLive) {
      boxIsLive = live.isOn;
      if (pinned !== null) {
        renderBox(pinnedBox, pinned);
        updatePressed();
        placePinned();
      }
    } else if (live.isOn) {
      updateArrivals();
      placePinned(); // The size of the box may have changed.
    }
    if (selectedRoute !== null) {
      updateRouteTimes();
      renderRouteBox();
      updateLabels(true);
    }
    updatePlan();
  }

  const live = window.createLive({
    version,
    onStopIds: assignStopIds,
    onChange: showLive,
  });
  liveButton.addEventListener("click", live.toggle);
  if (live.wasOn()) live.toggle(); // The page has been reloaded.

  function toRoute({ dataset }) {
    return {
      route: Number(dataset.route),
      directions: Number(dataset.directions),
    };
  }

  function routeBounds(route) {
    const area = new maplibregl.LngLatBounds();
    const lines = toShapes(route).flatMap(
      ({ geometry }) => geometry.coordinates,
    );
    for (const position of lines.flat()) area.extend(position);
    for (const index of shownStops(route)) area.extend(stops[index].position);
    return area;
  }

  /**
   * Fly to a place: gently if it is near, and not at all if the picture would
   * hardly change.
   */
  function flyTo({ center, zoom }) {
    const { clientWidth: width, clientHeight: height } = mapElement;
    const scale = 2 ** (zoom - map.getZoom());
    const distance = map.project(center).dist(map.project(map.getCenter()));
    // The corners of the map move the most.
    const corner = Math.hypot(width, height) / 2;
    const shift = distance + Math.abs(scale - 1) * corner;
    if (shift < MIN_SHIFT) {
      map.stop(); // An earlier flight may still be on its way elsewhere.
      return;
    }
    // Usual duration in MapLibre, from the length of the optimal path by van
    // Wijk and Nuij, "Smooth and efficient zooming and panning" (IEEE InfoVis
    // 2003). It gets close to zero for short distances.
    const curve = 1.42;
    const speed = 1.2;
    const start = Math.max(width, height);
    const end = start / scale;
    const squares = (end - start) ** 2 + (curve ** 2 * distance) ** 2;
    const length = Math.acosh(1 + squares / (2 * start * end)) / curve;
    const duration = Math.max(MIN_FLIGHT, (1000 * length) / speed);
    map.flyTo({ center, zoom, curve, duration });
  }

  /** Bring a stop or a whole route into view. */
  function show({ stop, route }) {
    if (stop === undefined) {
      const camera = map.cameraForBounds(routeBounds(route), {
        padding: ROUTE_PADDING,
        maxZoom: 15,
      });
      if (camera) flyTo(camera);
    } else {
      flyTo({
        center: stops[stop].position,
        zoom: Math.max(map.getZoom(), 15),
      });
    }
  }

  /** Move the map if the suggested stop or route cannot be seen on it. */
  function reveal({ stop, route }, coveredBy = suggestions) {
    const area = mapElement.getBoundingClientRect();
    const cover = coveredBy.getBoundingClientRect();
    const isVisible = (position) => {
      const point = map.project(position);
      const x = area.left + point.x;
      const y = area.top + point.y;
      const covered =
        x > cover.left && x < cover.right && y > cover.top && y < cover.bottom;
      return (
        !covered &&
        x > area.left && x < area.right && y > area.top && y < area.bottom
      );
    };
    const indices = stop === undefined ? stopsOf(route) : [stop];
    const positions = indices.map((index) => stops[index].position);
    if (stop === undefined) {
      positions.push(...toShape(route).geometry.coordinates.flat());
    }
    if (positions.some(isVisible)) return;
    // Use the space beside the suggestions, or below them on narrow screens.
    const beside = cover.left - area.left > area.width / 2;
    const right = beside ? area.right - cover.left : 0;
    const top = beside ? 0 : Math.max(0, cover.bottom - area.top);
    if (stop === undefined) {
      const margin = Math.min(30, (area.height - top) / 4);
      map.fitBounds(routeBounds(route), {
        padding: {
          top: top + margin,
          bottom: margin,
          left: margin,
          right: right + margin,
        },
        maxZoom: 15,
        duration: 500,
      });
    } else {
      map.easeTo({
        center: stops[stop].position,
        offset: [-right / 2, top / 2],
        duration: 500,
      });
    }
  }

  let animation = 0;

  /**
   * Mark a suggested stop, or a suggested route with a red line that glows.
   * Without either, remove the mark.
   */
  function setPreview({ stop = null, route = null } = {}) {
    cancelAnimationFrame(animation);
    suggested = stop;
    updateMarks();
    const source = map.getSource("preview-route");
    if (!source) return;
    source.setData(toCollection(route === null ? [] : [toShape(route)]));
    if (route === null) return;

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (time) => {
      const phase = still ? 0.5 : (time % 1100) / 1100;
      map.setPaintProperty("preview-glow", "line-width", 6 + 26 * phase);
      map.setPaintProperty("preview-glow", "line-opacity", 0.6 * (1 - phase));
      if (!still) animation = requestAnimationFrame(draw);
    };
    draw(performance.now());
  }

  // Handle at most one pointer position per frame.
  let frame = 0;
  map.on("mousemove", ({ point }) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!map.isMoving()) setHovered(findStop(point), point);
    });
  });
  map.on("click", ({ point, lngLat }) => {
    cancelAnimationFrame(frame);
    // The first click on an empty place only closes what is open.
    const isIdle = pinned === null && selectedRoute === null && spot === null;
    const index = findStop(point);
    // Marking the stop as hovered first keeps its hover box from reopening
    // under a resting cursor when the second click unpins it.
    setHovered(index, point);
    select({ stop: index === pinned ? null : index });
    if (index === null && isIdle) setSpot(lngLat.toArray());
  });
  map.on("movestart", () => setHovered(null));
  map.on("move", placePinned);
  map.on("move", placeSpot);
  map.on("resize", placeSpot);
  map.on("resize", placePinned);
  map.on("move", scheduleLabels);
  map.on("moveend", () => updateLabels());
  map.on("resize", () => updateLabels());
  map.on("moveend", placeRouteBox);
  map.on("resize", placeRouteBox);
  map.on("resize", placePlanBox);

  /** Let the user drag a box by any part of it, including its buttons. */
  function makeDraggable(box) {
    let grab = null; // Pointer and box positions when the button went down.
    let dragging = false;

    box.addEventListener("pointerdown", (event) => {
      const area = box.getBoundingClientRect();
      const list = event.target.closest(".scrolls");
      const onScrollbar = [box, list].some(
        (element) =>
          element !== null &&
          event.clientX - element.getBoundingClientRect().left >
            element.clientWidth,
      );
      const isControl = event.target.closest("input, .options") !== null;
      if (event.button !== 0 || onScrollbar || isControl) return;
      document.querySelector(".front")?.classList.remove("front");
      box.classList.add("front");
      // Fingers scroll the arrivals; the rest of the box still moves it.
      if (list !== null && event.pointerType !== "mouse") return;
      grab = {
        x: event.clientX,
        y: event.clientY,
        left: area.left,
        top: area.top,
      };
    });
    // On the window, as a fast pointer leaves the box before the first event.
    window.addEventListener("pointermove", (event) => {
      if (grab === null) return;
      const dx = event.clientX - grab.x;
      const dy = event.clientY - grab.y;
      if (!dragging) {
        // A click may shake a little without being meant as a drag.
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        dragging = true;
        box.setPointerCapture(event.pointerId);
        box.classList.add("dragging");
      }
      draggedTo.set(box, { x: grab.left + dx, y: grab.top + dy });
      placeDragged(box);
    });
    const drop = () => {
      grab = null;
      box.classList.remove("dragging");
      // Wait for the click that may follow; it still belongs to the drag.
      setTimeout(() => {
        dragging = false;
      });
    };
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
    box.addEventListener(
      "click",
      (event) => {
        if (dragging) event.stopImmediatePropagation();
      },
      { capture: true },
    );
  }

  makeDraggable(pinnedBox);
  makeDraggable(routeBox);
  makeDraggable(planBox);

  pinnedBox.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.classList.contains("fold")) {
      toggleRoutes(button);
      return;
    }
    if (button.dataset.end) {
      choosePlanEnd(button.dataset.end, pinned);
      return;
    }
    const route = toRoute(button);
    if (isSelectedRoute(route)) {
      select({ stop: pinned }); // Back to all routes of the stop.
    } else {
      select({ stop: pinned, route });
      show({ route });
    }
  });
  routeBox.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button === infoButton) toggleInfo();
    else if (button) toggleVariant(Number(button.dataset.variant));
  });
  map.getCanvasContainer().addEventListener("mouseleave", () => {
    cancelAnimationFrame(frame);
    setHovered(null);
  });

  // Above the map, in the corner that the boxes take last.
  map.addControl(
    { onAdd: () => planButton, onRemove: () => planButton.remove() },
    "top-right",
  );
  // In the corner that stays free next to the planner on phones.
  map.addControl(
    { onAdd: () => layerMenu, onRemove: () => layerMenu.remove() },
    "bottom-left",
  );
  for (const input of layerMenu.querySelectorAll("input")) {
    input.checked = !hiddenLayers.has(input.value);
  }
  layerMenu.addEventListener("change", ({ target }) => {
    if (target.checked) hiddenLayers.delete(target.value);
    else hiddenLayers.add(target.value);
    try {
      localStorage.setItem(HIDDEN_KEY, [...hiddenLayers].join());
    } catch {
      // It still applies until the page is closed.
    }
    updateStopLayer();
    updateLabels(true);
  });

  planButton.addEventListener("click", () => {
    planned.isOpen = true;
    showPlan();
    planFields.from.input.focus();
  });

  let revealTimer = 0;
  /** Point at a suggestion on the map, which `coveredBy` hides in part. */
  function preview(option, coveredBy) {
    clearTimeout(revealTimer);
    if (option === null) {
      setPreview();
      return;
    }
    setPreview(option);
    // Do not move the map while the mouse just passes over the list.
    revealTimer = setTimeout(() => reveal(option, coveredBy), 150);
  }

  const placeOptions = createPlaceOptions(stops, distanceBetween, SAME_PLACE);
  for (const [end, other] of [["from", "to"], ["to", "from"]]) {
    window.createSearch({
      input: planFields[end].input,
      list: planFields[end].list,
      options: placeOptions,
      render: renderOption,
      onPreview: (option) => preview(option, planBox),
      onSelect({ stop }) {
        choosePlanEnd(end, stop);
        if (planned[other] !== null) return;
        show({ stop });
        planFields[other].input.focus();
      },
    });
  }

  window.createSearch({
    input: document.querySelector("#search input"),
    list: suggestions,
    options: createOptions(stops, BOTH_DIRECTIONS),
    render: renderOption,
    onPreview: (option) => preview(option, suggestions),
    onSelect({ stop, route }) {
      select({ stop, route });
      show({ stop, route });
    },
  });
})();
