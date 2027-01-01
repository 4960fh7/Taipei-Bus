/**
 * Finds connections between two stops from the live arrival times.
 *
 * There is no timetable by stop, only the seconds until the next bus at every
 * stop. Along a trip they rise until the place of another bus, where they drop
 * again, so every rising part belongs to one bus. Behind that part, the time of
 * the bus is estimated from the running times between the stops.
 *
 * The search goes by rounds, one for each bus taken (RAPTOR: Delling, Pajor and
 * Werneck, 2015, Transportation Science 49(3)). So it finds the best connection
 * for every number of changes. Further ones come from leaving out routes that
 * have been found. With n stops on all trips, a round takes O(n b) time for b
 * buses on a trip, plus the walks between nearby stops.
 *
 * All times are in seconds from now, and all distances in metres.
 */
(() => {
  "use strict";

  const METRES_PER_LON = 100_900; // Around latitude 25 N.
  const METRES_PER_LAT = 110_800;
  const CHANGE_REACH = 300; // Between two stops when changing.
  const END_REACH = 500; // From the chosen stops to others nearby.
  const ONLY_WALK = 1000; // Shorter ways are also offered without any bus.
  const WALK_PACE = 1.1; // Seconds per metre as the crow flies.
  const WALK_WEIGHT = 0.5; // Walking is that much worse than sitting.
  const MAX_BUSES = 3;
  const SLACK = 30; // To be at the stop before the bus.
  const CHANGE_COST = 120; // Another bus has to save at least that much.
  const HORIZON = 4 * 3600;
  const MAX_RESULTS = 5;
  const MAX_SEARCHES = 8;
  const MIN_GAIN = 300; // For a bus that is not needed.
  const MAX_LATER = 1800; // Compared to the best connection.

  const NOISE = 45; // Arrival times of one bus may fall by this much.
  const NOT_STOPPING = -2; // Status code of the source.
  // Running times where the arrival times do not tell them.
  const STREET_PACE = 0.22; // Seconds per metre as the crow flies.
  const ROAD_PACE = 0.08; // Same for long ways, usually on a motorway.
  const LONG_WAY = 2000;
  const STOPPING = 20;

  function distanceBetween([lonA, latA], [lonB, latB]) {
    return Math.hypot(
      (lonA - lonB) * METRES_PER_LON,
      (latA - latB) * METRES_PER_LAT,
    );
  }

  function estimateRun(metres) {
    const long = Math.max(0, metres - LONG_WAY);
    return STOPPING + (metres - long) * STREET_PACE + long * ROAD_PACE;
  }

  /** Spatial index: returns a function that lists the stops near a stop. */
  function createNeighbours(positions) {
    const cellOf = ([lon, lat]) => [
      Math.floor((lon * METRES_PER_LON) / END_REACH),
      Math.floor((lat * METRES_PER_LAT) / END_REACH),
    ];
    const cells = new Map();
    positions.forEach((position, stop) => {
      const key = cellOf(position).join();
      if (cells.has(key)) cells.get(key).push(stop);
      else cells.set(key, [stop]);
    });
    return (stop, reach) => {
      const [x, y] = cellOf(positions[stop]);
      const found = [];
      for (let i = x - 1; i <= x + 1; i += 1) {
        for (let j = y - 1; j <= y + 1; j += 1) {
          for (const other of cells.get(`${i},${j}`) ?? []) {
            const metres = distanceBetween(positions[stop], positions[other]);
            if (metres <= reach) found.push({ stop: other, metres });
          }
        }
      }
      return found;
    };
  }

  /**
   * Prepare the trips.
   *
   * @param {object} input
   * @param {[number, number][]} input.positions Of the stops.
   * @param {Map<number, { stop: number, direction: number }>} input.places
   *   Stop ID in the source -> stop.
   * @param {Array} input.diagrams See diagram.js.
   * @param {Array} input.ids Stop IDs by diagram, service and trip.
   * @param {Set<number>} input.through Routes whose buses go on without a
   *   break at the end of the outbound trip.
   */
  function createNetwork({ positions, places, diagrams, ids, through }) {
    const trips = [];
    const known = new Set();

    /** `terminus` is the position of the last outbound stop, if it goes on. */
    function addTrip(route, label, tripIds, terminus = null) {
      const own = tripIds.filter((id) => places.has(id));
      const key = `${route}:${own.join()}`;
      if (own.length < 2 || known.has(key)) return;
      known.add(key);
      const stops = own.map((id) => places.get(id).stop);
      const runs = stops.map((stop, i) =>
        i === 0
          ? 0
          : estimateRun(
              distanceBetween(positions[stops[i - 1]], positions[stop]),
            ),
      );
      trips.push({ route, label, ids: own, stops, runs, terminus });
    }

    diagrams.forEach(([, , , , services], diagram) => {
      services.forEach(([route, label, , entries], service) => {
        // The diagram lists all stops from left to right.
        const ways = entries.map(([isForward], trip) => {
          const own = ids[diagram][service][trip].flat();
          return { isForward, ids: isForward ? own : own.toReversed() };
        });
        const directions = new Set(
          ways.flatMap((way) =>
            way.ids.map((id) => places.get(id)?.direction),
          ),
        );
        if (
          ways.length === 2 &&
          directions.size === 1 &&
          ways[0].isForward !== ways[1].isForward
        ) {
          // A circular trip, which is folded in the diagram.
          const [there, back] = ways[0].isForward ? ways : ways.toReversed();
          addTrip(route, label, [...new Set([...there.ids, ...back.ids])]);
        } else if (
          through.has(route) &&
          ways.length === 2 &&
          directions.size === 2 &&
          directions.has(0) &&
          directions.has(1)
        ) {
          const isOutbound = (way) => places.get(way.ids[0])?.direction === 0;
          const [out, back] = isOutbound(ways[0]) ? ways : ways.toReversed();
          const all = [...out.ids, ...back.ids];
          addTrip(route, label, all, out.ids.length - 1);
        } else {
          for (const way of ways) addTrip(route, label, way.ids);
        }
      });
    });

    const serving = positions.map(() => []); // Stop -> [trip, position].
    trips.forEach(({ stops }, trip) => {
      stops.forEach((stop, i) => serving[stop].push([trip, i]));
    });
    const near = createNeighbours(positions);
    const walks = new Map(); // Only those that have been needed.
    return {
      positions,
      trips,
      serving,
      near,
      walksFrom(stop) {
        if (!walks.has(stop)) {
          const others = near(stop, CHANGE_REACH);
          walks.set(stop, others.filter((other) => other.stop !== stop));
        }
        return walks.get(stop);
      },
    };
  }

  /**
   * Divide the arrival times along a trip into buses.
   *
   * @param {(number|null)[]} seconds Arrival times, or status codes.
   * @param {number[]} runs Estimated running time to every stop.
   * @returns {{ times: number[], first: number, last: number }[]} `times` are
   *   infinite where the bus has already been or does not stop. They come from
   *   the source between `first` and `last`, and are estimated after that.
   */
  function findBuses(seconds, runs) {
    const isTime = (value) => value !== null && value >= 0;
    const buses = [];
    let i = 0;
    while (i < seconds.length) {
      if (!isTime(seconds[i])) {
        i += 1;
        continue;
      }
      const times = new Array(seconds.length).fill(Infinity);
      const first = i;
      let last = i;
      let time = seconds[i];
      times[i] = time;
      for (i += 1; i < seconds.length; i += 1) {
        if (seconds[i] === NOT_STOPPING) continue;
        if (!isTime(seconds[i]) || seconds[i] < time - NOISE) break;
        time = Math.max(time, seconds[i]);
        times[i] = time;
        last = i;
      }
      buses.push({ times, first, last });
    }
    // What the next bus needs between two stops is the best estimate.
    const observed = runs.map((run, i) => {
      if (i === 0 || !isTime(seconds[i]) || !isTime(seconds[i - 1])) return run;
      const difference = seconds[i] - seconds[i - 1];
      return difference >= 0 && difference < 3 * run + 120 ? difference : run;
    });
    for (const { times, last } of buses) {
      let time = times[last];
      for (let j = last + 1; j < times.length; j += 1) {
        time += observed[j];
        if (isTime(seconds[j])) times[j] = time;
      }
    }
    return buses;
  }

  /** Whether a route has already been taken on the way to a label. */
  function hasTaken(trips, label, route) {
    for (let at = label; at !== null; at = at.previous) {
      if (at.ride && trips[at.ride.trip].route === route) return true;
    }
    return false;
  }

  const costOf = ({ time, walked }) => time + WALK_WEIGHT * walked;

  /** Best connection for every number of buses, without some routes. */
  function search(network, busesOf, from, to, banned) {
    const { trips, serving, near } = network;
    const ends = new Map(
      near(to, END_REACH).map(({ stop, metres }) => [stop, metres * WALK_PACE]),
    );
    const costs = new Map(); // Lowest cost by stop, in all rounds.
    const found = [];
    let bestCost = Infinity;

    const improves = (stop, label) => {
      const cost = costOf(label);
      if (cost >= (costs.get(stop) ?? Infinity) || cost >= bestCost) {
        return false;
      }
      costs.set(stop, cost);
      return true;
    };

    let reached = new Map(); // Stop -> label of the round before.
    for (const { stop, metres } of near(from, END_REACH)) {
      const walk = metres * WALK_PACE;
      const label = { stop, time: walk, walked: walk, previous: null };
      costs.set(stop, costOf(label));
      reached.set(stop, label);
    }

    for (let round = 1; round <= MAX_BUSES && reached.size > 0; round += 1) {
      const starts = new Map(); // Trip -> first position to get on.
      for (const stop of reached.keys()) {
        for (const [trip, i] of serving[stop]) {
          if (i < (starts.get(trip) ?? Infinity)) starts.set(trip, i);
        }
      }
      const arrived = new Map();
      for (const [trip, start] of starts) {
        const { route, stops } = trips[trip];
        if (banned.has(route)) continue;
        const buses = busesOf(trip);
        if (buses.length === 0) continue;
        let bus = null;
        let origin = null; // Label of the stop to get on.
        let boarded = 0;
        for (let i = start; i < stops.length; i += 1) {
          const stop = stops[i];
          const time = bus?.times[i] ?? Infinity;
          if (time < HORIZON) {
            const label = {
              stop,
              time,
              walked: origin.walked,
              previous: origin,
              ride: { trip, bus, from: boarded, to: i },
            };
            if (improves(stop, label)) arrived.set(stop, label);
          }
          const label = reached.get(stop);
          if (!label || hasTaken(trips, label, route)) continue;
          const ready = label.time + SLACK;
          let next = null;
          for (const other of buses) {
            const at = other.times[i];
            if (at >= ready && at < (next?.times[i] ?? Infinity)) next = other;
          }
          if (next === null) continue;
          // Rather get on later than walk to an earlier stop of the same bus.
          const isBetter =
            next.times[i] < time ||
            (next === bus && label.walked < origin.walked);
          if (isBetter) {
            bus = next;
            origin = label;
            boarded = i;
          }
        }
      }

      let best = null;
      for (const [stop, label] of arrived) {
        if (!ends.has(stop)) continue;
        const walk = ends.get(stop);
        const end = {
          stop: to,
          time: label.time + walk,
          walked: label.walked + walk,
          previous: label,
        };
        if (costOf(end) < costOf(best ?? { time: Infinity, walked: 0 })) {
          best = end;
        }
      }
      if (best !== null && costOf(best) < bestCost) {
        found.push(best);
        bestCost = costOf(best) - CHANGE_COST;
      }

      reached = new Map(arrived);
      for (const [stop, label] of arrived) {
        for (const { stop: other, metres } of network.walksFrom(stop)) {
          const walk = metres * WALK_PACE;
          const next = {
            stop: other,
            time: label.time + walk,
            walked: label.walked + walk,
            previous: label,
          };
          if (improves(other, next)) reached.set(other, next);
        }
      }
    }
    return found;
  }

  /** Turn the last label of a connection into its legs. */
  function describe(network, from, end) {
    const legs = [];
    for (let label = end; label !== null; label = label.previous) {
      if (label.ride) {
        const { trip, bus, from: first, to: last } = label.ride;
        const { route, label: name, stops, ids, terminus } = network.trips[trip];
        const goesOn = terminus !== null && first <= terminus && last > terminus;
        legs.unshift({
          type: "bus",
          route,
          label: name,
          ids: ids.slice(first, last + 1),
          stops: stops.slice(first, last + 1),
          terminus: goesOn ? terminus - first : null,
          departure: bus.times[first],
          arrival: bus.times[last],
          isLive: first <= bus.last,
        });
      } else {
        const start = label.previous?.stop ?? from;
        const seconds = label.time - (label.previous?.time ?? 0);
        if (start !== label.stop) {
          const stops = [start, label.stop];
          legs.unshift({ type: "walk", stops, seconds });
        }
      }
    }
    const rides = legs.filter(({ type }) => type === "bus");
    return {
      key: rides.map(({ route, stops }) => `${route}@${stops[0]}`).join(">"),
      arrival: end.time,
      cost: costOf(end) + CHANGE_COST * Math.max(0, rides.length - 1),
      legs,
    };
  }

  /**
   * Find connections that leave now, the best one first.
   *
   * @param {object} network Result of createNetwork.
   * @param {number} from Stop to start from.
   * @param {number} to
   * @param {(id: number) => number|null} getSeconds Live arrival by stop ID.
   * @returns {object[]} { key, arrival, cost, legs }. A leg is a walk with
   *   { stops, seconds }, or a bus with its route, stops and times. `isLive`
   *   tells whether its departure comes from the source, and `terminus` is the
   *   position of the stop after which the bus starts its way back, or null.
   */
  function plan(network, from, to, getSeconds) {
    if (from === to) return [];
    const buses = new Map();
    const busesOf = (trip) => {
      if (!buses.has(trip)) {
        const { ids, runs } = network.trips[trip];
        buses.set(trip, findBuses(ids.map(getSeconds), runs));
      }
      return buses.get(trip);
    };

    const results = new Map();
    const metres = distanceBetween(
      network.positions[from],
      network.positions[to],
    );
    if (metres <= ONLY_WALK) {
      const walk = metres * WALK_PACE;
      const end = { stop: to, time: walk, walked: walk, previous: null };
      results.set("", describe(network, from, end));
    }

    // Leave out the routes of the connections found so far, one at a time.
    const pending = [new Set()];
    const tried = new Set([""]);
    for (let n = 0; n < MAX_SEARCHES && pending.length > 0; n += 1) {
      const banned = pending.shift();
      for (const end of search(network, busesOf, from, to, banned)) {
        const journey = describe(network, from, end);
        if (!results.has(journey.key)) results.set(journey.key, journey);
        for (const { route } of journey.legs) {
          if (route === undefined) continue;
          const next = new Set([...banned, route]);
          const key = [...next].sort().join();
          if (tried.has(key)) continue;
          tried.add(key);
          pending.push(next);
        }
      }
    }
    const sorted = [...results.values()].sort((a, b) => a.cost - b.cost);
    // Taking further buses has to be worth it, compared to the same connection
    // without them.
    const routesOf = ({ legs }) =>
      legs.filter(({ type }) => type === "bus").map(({ route }) => route);
    const isDetour = (journey) => {
      const own = new Set(routesOf(journey));
      return sorted.some((other) => {
        const routes = routesOf(other);
        return (
          routes.length > 0 &&
          routes.length < own.size &&
          other.cost < journey.cost + MIN_GAIN &&
          routes.every((route) => own.has(route))
        );
      });
    };
    return sorted
      .filter(
        (journey) =>
          journey.cost <= sorted[0].cost + MAX_LATER && !isDetour(journey),
      )
      .slice(0, MAX_RESULTS);
  }

  window.busPlanner = { createNetwork, plan };
})();
