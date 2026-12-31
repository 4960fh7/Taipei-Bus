/**
 * Live arrival times of the buses. They are downloaded by the browser of the
 * user, straight from the open data of the cities, and only kept in memory.
 */
(() => {
  "use strict";

  // One table for the routes of Taipei and one for those of New Taipei.
  const SOURCES = ["blobbus", "ntpcbus"].map(
    (city) =>
      `https://tcgbusfs.blob.core.windows.net/${city}/GetEstimateTime.gz`,
  );
  const INTERVAL = 30_000; // Between two downloads; all times in milliseconds.
  const TIMEOUT = 20_000; // Shorter than the interval, so they never overlap.
  const MAX_AGE = 120_000; // Older arrival times are no longer shown.
  const MAX_LAG = 900_000; // Same, by the clock of the source. Has to allow
  // for users with a wrong clock.
  const STORAGE_KEY = "live"; // Remembers the mode when the page is reloaded.

  /** Download one table: stop ID -> seconds, or a negative status code. */
  async function fetchTable(url) {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) throw new Error(`Status ${response.status}: ${url}`);
    const unzipped = response.body.pipeThrough(new DecompressionStream("gzip"));
    const { EssentialInfo, BusInfo } = await new Response(unzipped).json();
    // Taiwan time, such as "2026/12/31 08:05:00".
    const [date, time] = EssentialInfo.UpdateTime.split(" ");
    const updated = Date.parse(`${date.replaceAll("/", "-")}T${time}+08:00`);
    if (Date.now() - updated > MAX_LAG) throw new Error(`Outdated: ${url}`);
    return new Map(
      BusInfo.filter(({ EstimateTime }) => /^-?\d+$/.test(EstimateTime)).map(
        ({ StopID, EstimateTime }) => [StopID, Number(EstimateTime)],
      ),
    );
  }

  /** Load the stop IDs that belong to this version of the bus data. */
  function loadStopIds(version) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `data/stop-ids.js?${version}`;
      script.addEventListener("load", () => {
        const loaded = window.BUS_STOP_IDS;
        if (loaded?.version === version) resolve(loaded.ids);
        else reject(new Error("The stop IDs belong to other bus data."));
      });
      script.addEventListener("error", () => {
        reject(new Error("The stop IDs could not be loaded."));
      });
      document.head.append(script);
      script.remove(); // Still loads and runs.
    });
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
    let state = "off"; // Or "loading", "on", "error".
    let stopIds = null; // Promise.
    let timer = 0;
    let started = 0; // Time of the latest download.

    const isFresh = ({ time }) => Date.now() - time < MAX_AGE;

    function loadIdsOnce() {
      stopIds ??= loadStopIds(version).then(onStopIds, (error) => {
        stopIds = null; // Try again next time.
        throw error;
      });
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
        ...SOURCES.map(async (url, i) => {
          const arrivals = await fetchTable(url);
          tables[i] = { arrivals, time: Date.now() };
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
        const values = ids
          .map((id) =>
            tables
              .filter(isFresh)
              .map(({ arrivals }) => arrivals.get(id))
              .find((value) => value !== undefined),
          )
          .filter((value) => value !== undefined);
        if (values.length === 0) return null;
        const coming = values.filter((value) => value >= 0);
        return coming.length > 0 ? Math.min(...coming) : Math.max(...values);
      },
    };
  }

  window.createLive = createLive;
})();
