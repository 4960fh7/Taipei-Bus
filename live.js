/**
 * Live arrival times of the buses. They are downloaded by the browser of the
 * user, straight from the open data of the cities, and only kept in memory.
 *
 * The arrival times do not tell which bus will come. On routes with several
 * variants, it is taken to be the nearest one on its way to the stop.
 */
(() => {
  "use strict";

  // One source for the routes of Taipei and one for those of New Taipei.
  const SOURCES = ["blobbus", "ntpcbus"].map(
    (city) => `https://tcgbusfs.blob.core.windows.net/${city}`,
  );
  const INTERVAL = 30_000; // Between two downloads; all times in milliseconds.
  const TIMEOUT = 20_000; // Shorter than the interval, so they never overlap.
  const MAX_AGE = 120_000; // Older arrival times are no longer shown.
  const MAX_LAG = 900_000; // Same, by the clock of the source. Has to allow
  // for users with a wrong clock.
  const MAX_SILENCE = 1_200_000; // Buses without news for longer are ignored.
  const IN_SERVICE = "1"; // Duty status; the others are before and after.
  const NORMAL = "0"; // Bus status; the others are defects and the like.
  const AT_STOP = "1";
  // With at least this many seconds left, the arrival at a stop where a bus is
  // standing already refers to the one after it.
  const NEXT_BUS = 180;
  const STORAGE_KEY = "live"; // Remembers the mode when the page is reloaded.

  /** Read Taiwan time, such as "2026/12/31 08:05:00". */
  function parseTime(text) {
    const [date, time] = text.split(" ");
    return Date.parse(`${date.replaceAll("/", "-")}T${time}+08:00`);
  }

  /** Download one table. */
  async function fetchTable(url) {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) throw new Error(`Status ${response.status}: ${url}`);
    const unzipped = response.body.pipeThrough(new DecompressionStream("gzip"));
    const { EssentialInfo, BusInfo } = await new Response(unzipped).json();
    const updated = parseTime(EssentialInfo.UpdateTime);
    if (Date.now() - updated > MAX_LAG) throw new Error(`Outdated: ${url}`);
    return { updated, rows: BusInfo };
  }

  /** Arrivals by stop ID: seconds, or a negative status code. */
  async function fetchArrivals(source) {
    const { rows } = await fetchTable(`${source}/GetEstimateTime.gz`);
    return new Map(
      rows
        .filter(({ EstimateTime }) => /^-?\d+$/.test(EstimateTime))
        .map(({ StopID, EstimateTime }) => [StopID, Number(EstimateTime)]),
    );
  }

  /** Buses in service: variant of the route and latest stop. */
  async function fetchBuses(source) {
    const { updated, rows } = await fetchTable(`${source}/GetBusEvent.gz`);
    return rows
      .filter(
        ({ DutyStatus, BusStatus, DataTime }) =>
          DutyStatus === IN_SERVICE &&
          BusStatus === NORMAL &&
          updated - parseTime(DataTime) < MAX_SILENCE,
      )
      .map((row) => ({
        variant: Number(row.RouteID), // Not the ID of the route itself.
        stop: Number(row.StopID),
        isAtStop: row.CarOnStop === AT_STOP,
      }));
  }

  /**
   * Prepare the variants of the routes, see build_variants in build_stops.py.
   *
   * @returns {Map<number, object>} Stop ID -> its position on the route and
   *   the variants of that route in that direction, by ID.
   */
  function indexVariants(entries) {
    const index = new Map();
    for (const [order, labels, variants] of entries) {
      const known = new Map(
        Object.entries(variants).map(([id, [label, ...skipped]]) => [
          Number(id),
          { label: labels[label], skipped: new Set(skipped) },
        ]),
      );
      order.forEach((stop, position) => {
        index.set(stop, { position, variants: known });
      });
    }
    return index;
  }

  /** The storage may be blocked, which only makes a reload forget the mode. */
  function store(isOn) {
    try {
      if (isOn) sessionStorage.setItem(STORAGE_KEY, "on");
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {}
  }

  function wasOn() {
    try {
      return sessionStorage.getItem(STORAGE_KEY) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Create the live mode, which is off until `toggle` is called.
   *
   * @param {object} input
   * @param {string} input.version Version of the bus data on the page.
   * @param {(ids: (number|number[])[]) => void} input.onStopIds Called once,
   *   before the first arrival times.
   * @param {() => void} input.onChange Called after every change of the mode
   *   or of the arrival times.
   */
  function createLive({ version, onStopIds, onChange }) {
    const tables = SOURCES.map(() => ({ arrivals: new Map(), time: 0 }));
    const fleets = SOURCES.map(() => ({ buses: [], time: 0 }));
    let places = new Map(); // See indexVariants.
    // Variant ID -> route, for the variants that are shown as another route
    // than the one that they belong to in the source.
    let owners = new Map();
    let state = "off"; // Or "loading", "on", "error".
    let stopIds = null; // Promise.
    let timer = 0;
    let started = 0; // Time of the latest download.

    const isFresh = ({ time }) => Date.now() - time < MAX_AGE;

    function loadIdsOnce() {
      stopIds ??= window.loadBusData("stop-ids.js", "BUS_STOP_IDS", version).then(
        ({ ids, variants, owners: others }) => {
          places = indexVariants(variants);
          owners = new Map(
            Object.entries(others).map(([id, route]) => [Number(id), route]),
          );
          onStopIds(ids);
        },
        (error) => {
          stopIds = null; // Try again next time.
          throw error;
        },
      );
      return stopIds;
    }

    async function update() {
      const run = Date.now();
      started = run;
      clearTimeout(timer);
      timer = setTimeout(update, INTERVAL);
      const hasTimes = tables.some(isFresh);
      if (state === "off" || !hasTimes) {
        state = hasTimes ? "on" : "loading";
        onChange();
      }
      const results = await Promise.allSettled([
        loadIdsOnce(),
        ...SOURCES.map(async (source, i) => {
          const arrivals = await fetchArrivals(source);
          tables[i] = { arrivals, time: Date.now() };
        }),
        ...SOURCES.map(async (source, i) => {
          const buses = await fetchBuses(source);
          fleets[i] = { buses, time: Date.now() };
        }),
      ]);
      // Switched off, or on again, in the meantime.
      if (state === "off" || run !== started) return;
      const failed = results.filter(({ status }) => status === "rejected");
      for (const { reason } of failed) console.warn(reason);
      state = failed.length > 0 ? "error" : "on";
      onChange();
    }

    function toggle() {
      clearTimeout(timer);
      if (state === "off") {
        store(true);
        update();
      } else {
        store(false);
        state = "off";
        onChange();
      }
    }

    /** Arrival at a single stop ID, or undefined without data. */
    function lookUp(id) {
      return tables
        .filter(isFresh)
        .map(({ arrivals }) => arrivals.get(id))
        .find((value) => value !== undefined);
    }

    // Nobody sees the times of a page in the background.
    document.addEventListener("visibilitychange", () => {
      if (state === "off") return;
      clearTimeout(timer);
      if (document.hidden) return;
      const wait = started + INTERVAL - Date.now();
      if (wait > 0) timer = setTimeout(update, wait);
      else update();
    });

    return {
      toggle,
      wasOn,
      get state() {
        return state;
      },
      get isOn() {
        return state !== "off";
      },
      /**
       * Seconds until the next bus at any of these stop IDs, a negative
       * status code if there is none, or null without data.
       */
      getArrival(ids) {
        const values = ids.map(lookUp).filter((value) => value !== undefined);
        if (values.length === 0) return null;
        const coming = values.filter((value) => value >= 0);
        return coming.length > 0 ? Math.min(...coming) : Math.max(...values);
      },
      /**
       * Variant that the next bus at any of these stop IDs belongs to, as
       * { id, label }. Null if the route has no variants, or if the bus is
       * not on its way yet. Takes O(b) time for b buses.
       */
      getVariant(ids) {
        const [next] = ids
          .map((id) => ({ place: places.get(id), seconds: lookUp(id) }))
          .filter(({ seconds }) => seconds >= 0)
          .sort((a, b) => a.seconds - b.seconds);
        if (!next?.place) return null;
        const { position, variants } = next.place;
        const mayBeHere = next.seconds < NEXT_BUS;
        let nearest = -1;
        let found = null;
        for (const { variant, stop, isAtStop } of fleets
          .filter(isFresh)
          .flatMap(({ buses }) => buses)) {
          const place = places.get(stop);
          if (place?.variants !== variants) continue; // Another route.
          const known = variants.get(variant);
          if (!known || known.skipped.has(position)) continue;
          const isComing =
            place.position < position ||
            (place.position === position && isAtStop && mayBeHere);
          if (isComing && place.position > nearest) {
            nearest = place.position;
            found = { id: variant, label: known.label };
          }
        }
        return found;
      },
      /**
       * Whether the next bus at any of these stop IDs does not belong to the
       * given route but to another one that uses the same IDs. If nobody knows,
       * it is taken to belong to the route that it has in the source.
       */
      isOther(route, ids) {
        const arrival = this.getArrival(ids);
        if (owners.size === 0 || arrival === null || arrival < 0) return false;
        const owner = owners.get(this.getVariant(ids)?.id);
        if (owner !== undefined) return owner !== route;
        return [...owners.values()].includes(route);
      },
    };
  }

  window.createLive = createLive;
})();
