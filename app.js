(() => {
  "use strict";

  const { routes, stops, commuter } = window.BUS_DATA;
  const commuterRoutes = new Set(commuter); // Based on official categories.

  // OSM Bright, hosted by OpenFreeMap (no API key needed).
  const STYLE_URL = "https://tiles.openfreemap.org/styles/bright";
  const DOT_COLOR = "#173f8a";
  const HIT_RADIUS = 6; // Extra pixels around the cursor, for small dots.
  const EDGE = 8; // Minimum gap between a box and the window edge.
  const ANCHOR_GAP = 14; // Gap between a box and its cursor or stop.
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

  const mapElement = document.getElementById("map");
  const tooltip = document.getElementById("tooltip"); // Follows the cursor.
  const pinnedBox = document.getElementById("pinned"); // Stays on a click.

  const bounds = stops.reduce(
    (box, [lon, lat]) => box.extend([lon, lat]),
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
    localIdeographFontFamily:
      '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif',
    attributionControl: {
      compact: true,
      customAttribution: "臺北市政府、新北市政府",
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

  function toPoint(index) {
    const [lon, lat] = stops[index];
    return {
      type: "Feature",
      id: index,
      properties: {},
      geometry: { type: "Point", coordinates: [lon, lat] },
    };
  }

  function toCollection(features) {
    return { type: "FeatureCollection", features };
  }

  /** Circle paint that grows with the zoom level, plus `extra` pixels. */
  function dotPaint(color, extra) {
    const byZoom = (...pairs) => [
      "interpolate", ["linear"], ["zoom"],
      ...pairs.flatMap(([zoom, size]) => [zoom, size]),
    ];
    return {
      "circle-color": color,
      "circle-radius": byZoom(
        [9, 1.1 + extra], [11, 1.9 + extra], [13, 3.4 + extra],
        [15, 5.5 + extra], [18, 9 + extra],
      ),
      "circle-stroke-color": "#fff",
      "circle-stroke-width": byZoom([10, 0], [12, 0.6], [15, 1.5]),
    };
  }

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
    map.addSource("active", { type: "geojson", data: toCollection([]) });
    map.addLayer(
      {
        id: "stops",
        type: "circle",
        source: "stops",
        paint: dotPaint(DOT_COLOR, 0),
      },
      firstLabel,
    );
    map.addLayer({
      id: "active",
      type: "circle",
      source: "active",
      paint: dotPaint("#e4572e", 2.5),
    });
  });

  /** Return the index of the stop nearest to a map pixel, or null. */
  function findStop({ x, y }) {
    if (!map.getLayer("stops")) return null;
    const hits = map.queryRenderedFeatures(
      [
        [x - HIT_RADIUS, y - HIT_RADIUS],
        [x + HIT_RADIUS, y + HIT_RADIUS],
      ],
      { layers: ["stops"] },
    );
    let nearest = null;
    let shortest = Infinity;
    for (const { id } of hits) {
      const position = map.project(stops[id].slice(0, 2));
      const distance = Math.hypot(position.x - x, position.y - y);
      if (distance < shortest) {
        shortest = distance;
        nearest = id;
      }
    }
    return nearest;
  }

  function routeClass(index) {
    if (commuterRoutes.has(index)) return "commuter";
    return (
      CATEGORIES.find(([pattern]) => pattern.test(routes[index]))?.[1] ?? ""
    );
  }

  /** Fill a box with the station name(s) and routes of a stop. */
  function renderBox(box, index) {
    const content = stops[index][2].flatMap(([name, served]) => {
      const heading = document.createElement("h2");
      heading.textContent = name;
      const list = document.createElement("ul");
      for (const routeIndex of served) {
        const item = document.createElement("li");
        item.textContent = routes[routeIndex];
        item.className = routeClass(routeIndex);
        list.append(item);
      }
      return [heading, list];
    });
    box.replaceChildren(...content);
    box.hidden = false;
    box.classList.remove("wide");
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
    box.style.transform = `translate(${left}px, ${top}px)`;
  }

  let hovered = null;
  let pinned = null;

  function updateHighlight() {
    const highlighted = [pinned, hovered].filter((index) => index !== null);
    map.getSource("active")?.setData(toCollection(highlighted.map(toPoint)));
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

  /** Keep the pinned box next to its stop while the map moves. */
  function placePinned() {
    if (pinned === null) return;
    const point = map.project(stops[pinned].slice(0, 2));
    const { clientWidth, clientHeight } = mapElement;
    const visible =
      point.x >= 0 && point.x <= clientWidth &&
      point.y >= 0 && point.y <= clientHeight;
    pinnedBox.hidden = !visible;
    if (visible) placeBox(pinnedBox, point);
  }

  /** Pin a stop, replacing the previous one; null removes the pinned box. */
  function setPinned(index) {
    if (index === pinned) return;
    pinned = index;
    if (index === null) {
      pinnedBox.hidden = true;
    } else {
      tooltip.hidden = true;
      renderBox(pinnedBox, index);
      pinnedBox.scrollTop = 0;
      placePinned();
    }
    updateHighlight();
  }

  // Handle at most one pointer position per frame.
  let frame = 0;
  map.on("mousemove", ({ point }) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!map.isMoving()) setHovered(findStop(point), point);
    });
  });
  map.on("click", ({ point }) => {
    cancelAnimationFrame(frame);
    const index = findStop(point);
    // Marking the stop as hovered first keeps its hover box from reopening
    // under a resting cursor when the second click unpins it.
    setHovered(index, point);
    setPinned(index === pinned ? null : index);
  });
  map.on("movestart", () => setHovered(null));
  map.on("move", placePinned);
  map.on("resize", placePinned);
  map.getCanvasContainer().addEventListener("mouseleave", () => {
    cancelAnimationFrame(frame);
    setHovered(null);
  });
})();
