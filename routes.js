/** Page with the line diagrams of all routes. */
(() => {
  "use strict";

  const { routes, termini, version } = window.BUS_DATA;
  const { diagrams } = window.BUS_DIAGRAMS;
  const { LINE_COLORS, routeClass, createRoute, describeArrival } =
    window.busPage;
  const { layOut, draw } = window.lineDiagram;

  // Unlike on the map, ordinary routes are grey here. See also routes.css.
  const COLORS = { ...LINE_COLORS, "": "#8b9099", red: "#c8102e" };
  const BOTH_DIRECTIONS = 3;
  const REACH = "1200px"; // Diagrams this close to the window are drawn.
  const FLASH = 2000; // Duration of the animation, in milliseconds.
  const FOUND_MARGIN = 0.35; // Where a searched place is put in its diagram.

  const page = document.getElementById("diagrams");
  const list = document.getElementById("list");
  const filterBox = document.getElementById("filter");
  // The same devices for which the fonts are made.
  const phone = window.matchMedia(document.getElementById("phone-fonts").media);

  // Names in the diagrams of the stop or road that has been searched for.
  let found = new Set();
  let stopIds = null; // Source IDs of the stops, only in live mode.

  /** Text on a button for a route or variant. */
  function describeService([route, label], services) {
    const isSingle = services.every(([other]) => other === route);
    // The ordinary variant of some routes is only called like the route.
    return isSingle || label === routes[route]
      ? label
      : `${routes[route]} ${label}`.trim();
  }

  function describeEnds(route) {
    const [departure, destination] = termini[route];
    return departure === destination
      ? departure
      : `${departure} ↔ ${destination}`;
  }

  /** Whether all routes run between the same places, in either direction. */
  function haveSameEnds(shown) {
    const ends = shown.map((route) => termini[route].toSorted().join("\n"));
    return new Set(ends).size === 1;
  }

  /** One diagram with its heading. It is drawn when it gets into view. */
  class Section {
    constructor(entry, index) {
      this.entry = entry;
      this.index = index;
      this.selected = null; // Index of a service.
      this.isDrawn = false;
      this.times = [];
      const services = entry[4];
      this.routes = [...new Set(services.map(([route]) => route))];
      this.element = document.createElement("section");
      this.element.className = "diagram";
      const header = document.createElement("header");
      const heading = document.createElement("h2");
      const badges = this.routes.map((route) => createRoute("span", route));
      if (haveSameEnds(this.routes)) {
        heading.append(...badges, describeEnds(this.routes[0]));
      } else {
        // One line for each route.
        heading.className = "several";
        this.routes.forEach((route, i) => {
          const ends = document.createElement("span");
          ends.textContent = describeEnds(route);
          heading.append(badges[i], ends);
        });
      }
      this.detailsButton = document.createElement("button");
      this.detailsButton.type = "button";
      this.detailsButton.className = "details-button";
      this.detailsButton.addEventListener("click", async () => {
        const info = await loadInfo();
        const isUnfolded = this.detailsButton.ariaExpanded === "true";
        if (info !== null) this.setDetails(!isUnfolded, info);
      });
      const top = document.createElement("div");
      top.className = "top";
      top.append(heading, this.detailsButton);
      header.append(top);
      this.details = null; // Created when it is unfolded.
      this.labelButton(false);
      this.buttons = [];
      if (services.length > 1) {
        // The names of the routes are enough, unless there are variants.
        const areRoutes = services.length === this.routes.length;
        this.buttons = services.map((service, i) => {
          const button = areRoutes
            ? createRoute("button", service[0])
            : document.createElement("button");
          button.type = "button";
          button.textContent = describeService(service, services);
          button.ariaPressed = "false";
          button.addEventListener("click", () => this.toggle(i));
          return button;
        });
        if (areRoutes) {
          badges.forEach((badge, i) => badge.replaceWith(this.buttons[i]));
        } else {
          const choices = document.createElement("ul");
          choices.className = "services";
          for (const button of this.buttons) {
            const item = document.createElement("li");
            item.append(button);
            choices.append(item);
          }
          header.append(choices);
        }
      }
      this.scroller = document.createElement("div");
      this.scroller.className = "scroller";
      this.scroller.tabIndex = 0; // Lets the arrow keys scroll it.
      this.scroller.role = "group";
      this.scroller.ariaLabel = `${entry[0]} 路線圖`;
      this.drawing = document.createElement("div");
      this.scroller.append(this.drawing);
      this.element.append(header, this.scroller);
    }

    /** Compute the size, so that the page does not jump while scrolling. */
    resize() {
      this.layout = layOut(this.entry, routes, phone.matches, live.isOn);
      const { width, height, isVertical } = this.layout;
      this.drawing.className = `drawing ${isVertical ? "vertical" : "horizontal"}`;
      this.drawing.style.width = `${width}px`;
      this.drawing.style.height = `${height}px`;
      if (this.isDrawn) this.draw();
    }

    draw() {
      this.isDrawn = true;
      const { nodes, times } = draw(this.layout, {
        color: COLORS[routeClass(this.routes[0])],
        selected: this.selected,
        isMarked: (name) => found.has(name),
      });
      this.drawing.replaceChildren(...nodes);
      this.times = times.map((time) => ({ ...time, ids: this.findIds(time) }));
      this.updateTimes();
    }

    clear() {
      this.isDrawn = false;
      this.times = [];
      this.drawing.replaceChildren();
    }

    toggle(service) {
      this.selected = this.selected === service ? null : service;
      this.buttons.forEach((button, i) => {
        button.ariaPressed = String(i === this.selected);
      });
      this.details?.select(this.selected);
      if (this.isDrawn) this.draw();
    }

    /**
     * Unfold or fold the information about the routes.
     *
     * @param {Array[]} info See details.js.
     */
    setDetails(isUnfolded, info) {
      if (isUnfolded && this.details === null) {
        const services = this.entry[4];
        this.details = window.createDetails(services, info, (service) =>
          describeService(service, services),
        );
        this.details.select(this.selected);
        this.scroller.before(this.details.element);
      }
      if (this.details !== null) this.details.element.hidden = !isUnfolded;
      this.labelButton(isUnfolded);
    }

    labelButton(isUnfolded) {
      const text = `${isUnfolded ? "收合" : "展開"}路線資訊`;
      this.detailsButton.ariaExpanded = String(isUnfolded);
      this.detailsButton.ariaLabel = `${this.entry[0]} ${text}`;
      this.detailsButton.title = text;
    }

    /** Source IDs of a stop in one direction, for the shown services. */
    findIds({ node, forward }) {
      if (stopIds === null) return [];
      const ids = new Set();
      this.entry[4].forEach(([, , , trips], service) => {
        if (this.selected !== null && this.selected !== service) return;
        trips.forEach(([direction, ...codes], trip) => {
          if (direction !== forward) return;
          const served = codes.filter((code) => code & 1);
          served.forEach((code, i) => {
            if (code >> 1 === node) {
              ids.add(stopIds[this.index][service][trip][i]);
            }
          });
        });
      });
      return [...ids];
    }

    updateTimes() {
      for (const { element, forward, ids } of this.times) {
        const seconds = live.getArrival(ids);
        const { text, urgency } = describeArrival(seconds, live.state);
        element.textContent =
          arrow(forward, this.layout.isVertical) + shorten(seconds);
        element.className = `time ${urgency}`;
        element.title = text;
      }
    }

    /** Index of the first place that has been searched for, or -1. */
    get foundNode() {
      return this.entry[1].findIndex((name) => found.has(name));
    }

    /** Scroll the diagram to that place. */
    showFound() {
      const node = this.foundNode;
      if (node === -1) return;
      const { isVertical, along, chains, chainOf } = this.layout;
      const at = isVertical ? chains[chainOf[node]].across : along[node];
      this.scroller.scrollLeft = at - FOUND_MARGIN * this.scroller.clientWidth;
    }

    /** Where the page has to be to show that place, on phones. */
    get foundTop() {
      const node = this.foundNode;
      const top = this.element.offsetTop + this.scroller.offsetTop;
      return top + this.layout.along[node] - FOUND_MARGIN * page.clientHeight;
    }
  }

  function arrow(forward, isVertical) {
    if (isVertical) return forward ? "↓" : "↑";
    return forward ? "→" : "←";
  }

  /** Arrival time in as few characters as possible. */
  function shorten(seconds) {
    if (seconds === null || seconds < 0) return "–";
    if (seconds < 60) return "0";
    const minutes = Math.floor(seconds / 60);
    return minutes < 100 ? `${minutes}` : "99+";
  }

  let isLive = false; // Whether the diagrams have room for arrival times.
  const live = window.createLive({
    version,
    onStopIds: () => {},
    onChange: showLive,
  });
  const liveButton = document.getElementById("live");
  let loadingIds = null; // Promise.

  function loadIds() {
    loadingIds ??= window
      .loadBusData("diagram-ids.js", "BUS_DIAGRAM_IDS", version)
      .then(
        ({ ids }) => {
          stopIds = ids;
          for (const section of sections) if (section.isDrawn) section.draw();
        },
        (error) => {
          console.warn(error);
          loadingIds = null; // Try again next time.
        },
      );
  }

  let loadingInfo = null; // Promise.

  /** Load the information about all routes; null if that fails. */
  function loadInfo() {
    loadingInfo ??= window.loadBusData("info.js", "BUS_INFO", version).then(
      (loaded) => loaded.routes,
      (error) => {
        console.warn(error);
        loadingInfo = null; // Try again next time.
        return null;
      },
    );
    return loadingInfo;
  }

  function showLive() {
    liveButton.ariaPressed = String(live.isOn);
    liveButton.dataset.state = live.state;
    if (live.isOn) loadIds();
    if (live.isOn !== isLive) {
      isLive = live.isOn;
      resizeAll();
      return;
    }
    for (const section of sections) section.updateTimes();
  }

  const sections = diagrams.map((entry, index) => new Section(entry, index));

  /** Change the sections, but keep what is at the top of the window. */
  function keepPlace(change) {
    const top = page.scrollTop;
    const first = sections.find(
      ({ element }) =>
        !element.hidden && element.offsetTop + element.offsetHeight > top,
    );
    const offset = first ? first.element.offsetTop - top : 0;
    change();
    if (first) page.scrollTop = first.element.offsetTop - offset;
  }

  function resizeAll() {
    keepPlace(() => {
      for (const section of sections) section.resize();
    });
  }

  const allButton = document.getElementById("all-details");

  /** Unfold or fold the information in all sections. */
  async function toggleAllDetails() {
    const info = await loadInfo();
    if (info === null) return;
    const isUnfolded = allButton.ariaExpanded !== "true";
    allButton.ariaExpanded = String(isUnfolded);
    allButton.title = `${isUnfolded ? "收合" : "展開"}所有路線資訊`;
    allButton.ariaLabel = allButton.title;
    keepPlace(() => {
      for (const section of sections) section.setDetails(isUnfolded, info);
    });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const section = sections[Number(target.dataset.index)];
        if (isIntersecting && !section.isDrawn) section.draw();
        else if (!isIntersecting && section.isDrawn) section.clear();
      }
    },
    { root: page, rootMargin: `${REACH} 0px` },
  );
  sections.forEach((section, i) => {
    section.element.dataset.index = i;
    section.resize();
    observer.observe(section.element);
  });
  list.append(...sections.map(({ element }) => element));

  /** Only show the diagrams with a stop or road, or all of them again. */
  function filterBy(option) {
    const isRoad = option?.type === "road";
    if (isRoad) found = option.texts;
    else found = new Set(option === null ? [] : [option.name]);
    const served = new Set(option?.served.map(({ route }) => route));
    let count = 0;
    for (const section of sections) {
      const isShown =
        option === null ||
        (section.routes.some((route) => served.has(route)) &&
          section.foundNode !== -1);
      section.element.hidden = !isShown;
      if (isShown) count += 1;
      if (section.isDrawn) section.draw();
    }
    filterBox.hidden = option === null;
    if (option === null) return;
    const text = document.createElement("span");
    const verb = isRoad ? "行經" : "停靠";
    text.textContent = `${verb}「${option.label}」的路線圖，共 ${count} 張`;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "顯示全部";
    button.addEventListener("click", () => {
      filterBy(null);
      page.scrollTop = 0;
      page.focus(); // The button is gone.
    });
    filterBox.replaceChildren(text, button);
    const shown = sections.filter(({ element }) => !element.hidden);
    for (const section of shown) section.showFound();
    // All diagrams with a road are of interest, not a place in the first one.
    const isPlace = phone.matches && !isRoad && count > 0;
    page.scrollTop = isPlace ? shown[0].foundTop : 0;
  }

  function showRoute(route) {
    if (found.size > 0) filterBy(null);
    const { element } = sections.find((section) =>
      section.routes.includes(route),
    );
    page.scrollTop = element.offsetTop - 10;
    element.classList.remove("chosen");
    void element.offsetWidth; // Restarts the animation.
    element.classList.add("chosen");
    setTimeout(() => element.classList.remove("chosen"), FLASH);
  }

  const stops = window.BUS_DATA.stops.map(([, , stations]) => ({
    stations: stations.map(([name, bearings, served]) => ({
      name,
      bearings: bearings ? bearings.split(",") : [],
      served: served.map((code) => ({ route: code >> 2 })),
    })),
  }));
  const options = window.busPage.createOptions(stops, BOTH_DIRECTIONS);
  window.createSearch({
    input: document.querySelector("#search input"),
    list: document.getElementById("options"),
    options: [...options, ...window.listRoads(diagrams)],
    render: window.busPage.renderOption,
    onPreview() {},
    onSelect(option) {
      if (option.type === "route") showRoute(option.route.route);
      else filterBy(option);
    },
  });

  liveButton.addEventListener("click", live.toggle);
  allButton.addEventListener("click", toggleAllDetails);
  if (live.wasOn()) live.toggle(); // Coming from the map, or reloaded.

  phone.addEventListener("change", () => {
    resizeAll();
    for (const section of sections) {
      section.scroller.scrollLeft = 0; // It was for the other orientation.
      section.showFound();
    }
  });
  // The names have other widths in the fonts for phones.
  if (phone.matches) {
    Promise.allSettled([...document.fonts].map((font) => font.load())).then(
      resizeAll,
    );
  }
})();
