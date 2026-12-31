"""Download Taipei and New Taipei bus data and build the files in ``data/``.

Usage (from any directory, standard library only)::

    python scripts/build_stops.py

The source files are described in the Data.Taipei API document. They are far
too large for a web page, which reads the compact files generated here instead.
Only the arrival times (``live.js``) come straight from the source. They refer
to stops by ID; ``data/stop-ids.js`` tells which ID belongs to which stop, and
which stops the variants of a route have, as the buses only name their variant.
Fares and timetables are summed up in ``data/info.js``, see ``route_info.py``.
The page with the line diagrams reads ``data/diagrams.js``, and the stop IDs in
``data/diagram-ids.js`` for the arrival times, see ``diagrams.py``. The names
of the roads come from OpenStreetMap, see ``road_names.py`` and
``expressways.py``.

Let S be the number of stops, P the number of path details and R the number
of routes. Merging the stops takes O(S log S + P + R log R) time and
O(S + P + R) space; the cost of the route shapes is given in ``simplify`` and
in ``variants.py``, which handles the routes with several variants.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import re
import urllib.request
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from diagrams import (
    Diagram,
    Service,
    Stop,
    build_diagram,
    describe_diagram,
    group_services,
)
from expressways import ExpresswayMap
from road_names import RoadMap, Way, fetch_roads, read_address
from route_info import describe_route, read_schedules
from variant_labels import (
    MIN_STOPS,
    describe_service,
    label_variants,
    list_variants,
)
from variants import merge_variants

BASE_URL = "https://tcgbusfs.blob.core.windows.net"
# "blobbus" (listed in the document) only holds routes managed by Taipei City.
# "ntpcbus" is its New Taipei City counterpart with an identical schema.
CONTAINERS = ("blobbus", "ntpcbus")
TABLES = (
    "StopLocation",
    "Route",
    "PathDetail",
    "Stop",
    "BusShape",
    "TimeTable",
    "SemiTimeTable",
)
DATA_DIR = Path(__file__).resolve().parent.parent / "data"

# Records kept in the source for tracking purposes where no bus stops.
NOT_SERVED = re.compile("虛擬站|裁撤|取消停靠")

# Codes in the "genus" field of a route: general, Neihu and Nangang software
# park commuter buses. New Taipei routes carry no category at all.
COMMUTER_GENERA = frozenset({"52", "55", "56"})

# Decimal places kept for coordinates; 1e-5 degrees is about 1 metre.
PRECISION = 5

# Route shapes may deviate this many metres from the source.
SHAPE_TOLERANCE = 2.5
# Length of one degree around latitude 25 N.
METRES_PER_LON = 100_900
METRES_PER_LAT = 110_800

# Guards against overwriting good data with a truncated download.
MIN_EXPECTED_STOPS = 8000

expressway_map: ExpresswayMap  # In the processes that build the diagrams.

Record = dict[str, Any]
Tables = dict[tuple[str, str], list[Record]]
Point = tuple[float, float]


@dataclass
class Station:
    """A named stop: its directions of travel and the routes serving it."""

    bearings: set[str] = field(default_factory=set)
    routes: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    # (route, direction) -> IDs in the source, usually a single one.
    stop_ids: dict[tuple[str, int], list[int]] = field(
        default_factory=lambda: defaultdict(list)
    )


def fetch(container: str, name: str) -> list[Record]:
    """Download one gzipped JSON table and return its records."""
    url = f"{BASE_URL}/{container}/Get{name}.gz"
    with urllib.request.urlopen(url, timeout=60) as response:
        payload = gzip.decompress(response.read())
    data = json.loads(payload.decode("utf-8-sig"))
    return data["BusInfo"] if isinstance(data, dict) else data


def fetch_all() -> Tables:
    """Download every needed table concurrently, keyed by its source."""
    keys = [(container, name) for container in CONTAINERS for name in TABLES]
    with ThreadPoolExecutor(max_workers=len(keys)) as pool:
        return dict(zip(keys, pool.map(lambda key: fetch(*key), keys)))


def natural_key(name: str) -> tuple[bool, list[tuple[bool, int, str]]]:
    """Sort numbered routes first and compare digit runs by numeric value."""
    parts = [part for part in re.split(r"([0-9]+)", name) if part]
    return (
        not name[0].isdigit(),
        [
            (False, int(part), "") if part.isdigit() else (True, 0, part)
            for part in parts
        ],
    )


def simplify(line: list[Point], tolerance: float) -> list[Point]:
    """Drop vertices within ``tolerance`` metres of the simplified line.

    Iterative Ramer-Douglas-Peucker algorithm (Douglas and Peucker, 1973,
    Cartographica). For n vertices it takes O(n^2) time in the worst case,
    O(n log n) typically, and O(n) space.
    """
    # A local planar projection is accurate enough at this scale.
    flat = [(lon * METRES_PER_LON, lat * METRES_PER_LAT) for lon, lat in line]
    keep = {0, len(line) - 1}
    pending = [(0, len(line) - 1)]
    while pending:
        first, last = pending.pop()
        (ax, ay), (bx, by) = flat[first], flat[last]
        dx, dy = bx - ax, by - ay
        squared = dx * dx + dy * dy
        farthest, distance = first, tolerance
        for i in range(first + 1, last):
            px, py = flat[i][0] - ax, flat[i][1] - ay
            # Clamping handles loops, whose end points (nearly) coincide.
            t = (px * dx + py * dy) / squared if squared else 0.0
            t = min(1.0, max(0.0, t))
            offset = math.hypot(px - t * dx, py - t * dy)
            if offset > distance:
                farthest, distance = i, offset
        if farthest != first:
            keep.add(farthest)
            pending += [(first, farthest), (farthest, last)]
    return [line[i] for i in sorted(keep)]


def encode(line: list[Point]) -> str:
    """Encode a line in the Encoded Polyline Algorithm Format (Google)."""
    chars: list[str] = []
    previous = (0, 0)
    for lon, lat in line:
        current = (round(lat * 10**PRECISION), round(lon * 10**PRECISION))
        for new, old in zip(current, previous):
            delta = new - old
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                chars.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            chars.append(chr(value + 63))
        previous = current
    return "".join(chars)


def decode(text: str) -> list[Point]:
    """Decode the result of ``encode``."""
    values = []
    value = shift = 0
    for char in text:
        chunk = ord(char) - 63
        value |= (chunk & 0x1F) << shift
        shift += 5
        if chunk < 0x20:
            values.append(~(value >> 1) if value & 1 else value >> 1)
            value = shift = 0
    line = []
    lat = lon = 0
    for north, east in zip(values[::2], values[1::2]):
        lat, lon = lat + north, lon + east
        line.append((lon / 10**PRECISION, lat / 10**PRECISION))
    return line


def to_metres(point: Point) -> Point:
    """Project a position to a plane, which is accurate enough here."""
    return point[0] * METRES_PER_LON, point[1] * METRES_PER_LAT


def parse_wkt(wkt: str) -> list[list[Point]]:
    """Read the lines of a WKT LINESTRING or MULTILINESTRING."""
    lines = []
    for body in re.findall(r"\(([^()]+)\)", wkt):
        pairs = (vertex.split() for vertex in body.split(","))
        line = [(float(pair[0]), float(pair[1])) for pair in pairs]
        if len(line) > 1:
            lines.append(line)
    return lines


def find_variants(
    tables: Tables, container: str
) -> dict[tuple[int, int], dict[int, list[Record]]]:
    """Return the stops of all variants, by route ID and direction."""
    stops = {stop["Id"]: stop for stop in tables[container, "Stop"]}
    variants: dict[tuple[int, int], dict[int, list[Record]]] = defaultdict(
        lambda: defaultdict(list)
    )
    details = sorted(
        tables[container, "PathDetail"], key=lambda d: d["sequenceNo"]
    )
    for detail in details:
        stop = stops.get(detail["stopId"])
        if stop is not None:
            key = stop["routeId"], int(stop["goBack"])
            variants[key][detail["pathAttributeId"]].append(stop)
    return variants


def merge_shapes(
    shapes: dict[int, list[list[Point]]],
    variants: dict[int, list[Record]],
    locations: dict[int, Record],
) -> tuple[list[list[Point]], dict[int, list[list[Point]]]]:
    """Return the lines of a route in one direction, and those by variant.

    The second result is empty if all buses take the same way.

    ``shapes`` holds the main shape under -1 and those of single variants under
    their IDs, ``variants`` the stops of every variant.
    """
    main = shapes.get(-1, [])
    stops = {
        stop["Id"]: stop
        for variant in variants.values()
        for stop in variant
        if stop["stopLocationId"] in locations
    }
    orders = {
        variant: [stop["Id"] for stop in served if stop["Id"] in stops]
        for variant, served in variants.items()
    }
    orders = {variant: order for variant, order in orders.items() if order}
    if len(set(map(tuple, orders.values()))) < 2:
        return main, {}

    positions = {}
    for stop_id, stop in stops.items():
        location = locations[stop["stopLocationId"]]
        positions[stop_id] = to_metres(
            (float(location["lon"]), float(location["lat"]))
        )
    flat = {
        variant: [list(map(to_metres, line)) for line in lines]
        for variant, lines in shapes.items()
    }
    merged, single = merge_variants(
        main=flat.pop(-1, []),
        own_shapes=flat,
        all_stops=sorted(stops, key=lambda i: (stops[i]["seqNo"], i)),
        variants=orders,
        positions=positions,
    )

    def to_degrees(lines: list[list[Point]]) -> list[list[Point]]:
        return [
            [(x / METRES_PER_LON, y / METRES_PER_LAT) for x, y in line]
            for line in lines
        ]

    return to_degrees(merged) or main, {
        variant: to_degrees(lines) for variant, lines in single.items()
    }


def compress(lines: list[list[Point]]) -> list[str]:
    """Simplify and encode the lines of a shape."""
    return [encode(simplify(line, SHAPE_TOLERANCE)) for line in lines]


def build_shapes(
    tables: Tables, routes: list[str]
) -> tuple[list[list[list[str]]], dict[tuple[int, int], list[str]]]:
    """Return ``[outbound lines, inbound lines]`` for every route.

    The second result holds the lines of single variants, by variant ID and
    direction, where they differ.
    """
    single: dict[tuple[int, int], list[str]] = {}
    shapes: dict[str, list[list[str]]] = {}
    for container in CONTAINERS:
        names = {
            route["Id"]: route["nameZh"].strip()
            for route in tables[container, "Route"]
        }
        locations = {
            location["id"]: location
            for location in tables[container, "StopLocation"]
        }
        variants = find_variants(tables, container)
        # Route ID and direction -> variant, or -1 for the main shape -> lines.
        sources: dict[tuple[int, int], dict[int, list[list[Point]]]] = (
            defaultdict(lambda: defaultdict(list))
        )
        for shape in tables[container, "BusShape"]:
            direction = int(shape["GoBack"])
            if shape["RouteID"] in names and direction <= 1:
                key = shape["RouteID"], direction
                sources[key][shape["SubRouteID"]] += parse_wkt(shape["wkt"])
        for key, lines in sources.items():
            route, direction = key
            merged, by_variant = merge_shapes(
                lines, variants.get(key, {}), locations
            )
            shapes.setdefault(names[route], [[], []])[direction] += compress(
                merged
            )
            for variant, part in by_variant.items():
                single[variant, direction] = compress(part)
    # On-demand services ("246預") have no shape of their own; their stops lie
    # along the regular route, whose shape is used instead.
    shapes = {route: lines for route, lines in shapes.items() if any(lines)}
    return [
        shapes.get(route) or shapes.get(route.removesuffix("預")) or [[], []]
        for route in routes
    ], single


def build_variants(tables: Tables) -> list[list[Any]]:
    """Describe the routes with variants that have different stops.

    There is one entry per route and direction: the IDs of all stops in the
    order of travel, the labels, and for every variant ID the index of its
    label followed by the positions of the stops that it leaves out.
    """
    entries = []
    for container in CONTAINERS:
        routes = {
            route["Id"]: route["nameZh"].strip()
            for route in tables[container, "Route"]
        }
        names = {
            route["pathAttributeId"]: route["pathAttributeName"].strip()
            for route in tables[container, "Route"]
        }
        for key, variants in sorted(find_variants(tables, container).items()):
            route, direction = key
            groups: dict[tuple[int, ...], dict[int, str]] = defaultdict(dict)
            numbers: dict[int, int] = {}  # Stop ID -> sequence number.
            for variant, served in sorted(variants.items()):
                if variant in names:
                    ids = tuple(stop["Id"] for stop in served)
                    groups[ids][variant] = names[variant]
                    numbers |= {stop["Id"]: stop["seqNo"] for stop in served}
            if route not in routes or direction > 1 or len(groups) < 2:
                continue
            labels = label_variants(
                routes[route], direction, list(groups.values())
            )
            texts = sorted(set(labels.values()))
            order = sorted(numbers, key=lambda i: (numbers[i], i))
            entries.append(
                [
                    order,
                    texts,
                    {
                        variant: [
                            texts.index(labels[variant]),
                            *(i for i, s in enumerate(order) if s not in ids),
                        ]
                        for ids, group in groups.items()
                        for variant in group
                    },
                ]
            )
    return entries


def build_variant_lists(
    tables: Tables,
    data: dict[str, Any],
    stop_ids: list[int | list[int]],
    variants: list[list[Any]],
    shapes: dict[tuple[int, int], list[str]],
) -> dict[int, list[list[Any]]]:
    """List the variants of the routes for which there are several.

    The result maps the index of a route to its variants: label, IDs in the
    source, and one entry for each direction. The entry is None if there are no
    buses, or else the lines of the shape, or 0 for the shape of the route, and
    the indices of the points at which other buses of the route stop.
    """
    # Route index and direction -> point index -> stop IDs.
    points: dict[tuple[int, int], dict[int, set[int]]] = defaultdict(
        lambda: defaultdict(set)
    )
    remaining = iter(stop_ids)
    for point, (_, _, stations) in enumerate(data["stops"]):
        for code in (code for station in stations for code in station[2]):
            for direction in (0, 1):
                if code >> direction & 1:
                    ids = next(remaining)
                    points[code // 4, direction][point].update(
                        ids if isinstance(ids, list) else [ids]
                    )
    labels: dict[tuple[int, int], str] = {}  # By variant and first stop ID.
    for order, texts, codes in variants:
        for variant, (text, *_) in codes.items():
            labels[variant, order[0]] = texts[text]
    first_ids = {
        stop_id: order[0] for order, _, _ in variants for stop_id in order
    }

    index = {route: i for i, route in enumerate(data["routes"])}
    result: dict[int, list[list[Any]]] = {}
    for container in CONTAINERS:
        names: dict[int, dict[int, str]] = defaultdict(dict)
        titles = {}
        for route in tables[container, "Route"]:
            titles[route["Id"]] = route["nameZh"].strip()
            names[route["Id"]][route["pathAttributeId"]] = route[
                "pathAttributeName"
            ].strip()
        stops: dict[int, dict[int, dict[int, tuple[int, ...]]]] = defaultdict(
            lambda: defaultdict(dict)
        )
        found = find_variants(tables, container)
        for (route_id, direction), served in found.items():
            for variant, records in served.items():
                if direction <= 1 and variant in names[route_id]:
                    stops[route_id][variant][direction] = tuple(
                        stop["Id"] for stop in records
                    )
        for route_id, served in sorted(stops.items()):
            route = index.get(titles.get(route_id, ""))
            by_direction: dict[int, dict[int, str]] = defaultdict(dict)
            for variant, ways in served.items():
                for direction, ids in ways.items():
                    label = labels.get((variant, first_ids.get(ids[0], -1)))
                    if label is not None:
                        by_direction[direction][variant] = label
            if route is None or not by_direction:
                continue
            for item in list_variants(
                titles[route_id],
                {variant: names[route_id][variant] for variant in served},
                served,
                by_direction,
            ):
                entries: list[Any] = [None, None]
                for direction, ids in item.stops.items():
                    lines = next(
                        (
                            shapes[variant, direction]
                            for variant in item.ids
                            if served[variant].get(direction) == ids
                            and shapes.get((variant, direction))
                        ),
                        0,
                    )
                    skipped = [
                        point
                        for point, here in points[route, direction].items()
                        if here.isdisjoint(ids)
                    ]
                    entries[direction] = [lines, skipped]
                result.setdefault(route, []).append(
                    [item.label, item.ids, *entries]
                )
    return result


def build_route_info(
    tables: Tables,
    routes: list[str],
    lists: dict[int, list[list[Any]]],
) -> list[list[Any] | None]:
    """Describe fares and departures of every route (see ``route_info``).

    ``lists`` is the result of ``build_variant_lists``; the headways are in the
    same order. Takes time in proportion to the size of the tables.
    """
    index = {route: i for i, route in enumerate(routes)}
    result: list[list[Any] | None] = [None] * len(routes)
    for container in CONTAINERS:
        schedules = read_schedules(
            tables[container, "TimeTable"], tables[container, "SemiTimeTable"]
        )
        directions: dict[int, int] = defaultdict(int)
        for (_, direction), served in find_variants(tables, container).items():
            if direction > 1:
                continue
            for variant, stops in served.items():
                # Fewer stops are only the end of a trip the other way.
                if len(stops) >= MIN_STOPS:
                    directions[variant] |= 1 << direction
        records: dict[str, dict[int, Record]] = defaultdict(dict)
        for route in tables[container, "Route"]:
            records[route["nameZh"].strip()][route["pathAttributeId"]] = route
        for name, by_variant in records.items():
            route = index.get(name)
            if route is None:
                continue
            groups = [ids for _, ids, *_ in lists.get(route, [])]
            result[route] = describe_route(
                next(iter(by_variant.values())),
                groups or [sorted(by_variant)],
                schedules,
                directions,
            )
    return result


def collect_services(
    tables: Tables,
    routes: list[str],
    lists: dict[int, list[list[Any]]],
    shapes: list[list[list[str]]],
) -> list[Service]:
    """Return the stops and shapes of all routes and of their variants.

    ``lists`` is the result of ``build_variant_lists``.
    """
    index = {route: i for i, route in enumerate(routes)}
    services = []
    for container in CONTAINERS:
        locations = {
            location["id"]: to_metres(
                (float(location["lon"]), float(location["lat"]))
            )
            for location in tables[container, "StopLocation"]
        }
        names = {
            route["Id"]: route["nameZh"].strip()
            for route in tables[container, "Route"]
        }
        served: dict[int, dict[int, dict[int, list[Stop]]]] = defaultdict(
            lambda: defaultdict(dict)
        )
        for (route_id, direction), found in find_variants(
            tables, container
        ).items():
            route = index.get(names.get(route_id, ""))
            if route is None or direction > 1:
                continue
            for variant, records in found.items():
                served[route][variant][direction] = [
                    Stop(
                        record["Id"],
                        record["nameZh"].strip(),
                        locations[record["stopLocationId"]],
                        read_address(record["address"] or ""),
                    )
                    for record in records
                    if record["stopLocationId"] in locations
                    and not NOT_SERVED.search(record["nameZh"])
                ]
        for route, variants in sorted(served.items()):
            known = lists.get(route) or [["", sorted(variants), [0], [0]]]
            for number, (label, ids, *ways) in enumerate(known):
                service = Service(
                    route, label, number if route in lists else None, {}
                )
                for direction, way in enumerate(ways):
                    # Some of these variants only have the end of a trip.
                    stops = max(
                        (variants[i].get(direction, []) for i in ids),
                        key=len,
                    )
                    if way is None or len(stops) < 2:
                        continue
                    lines = way[0] or shapes[route][direction]
                    service.ways[direction] = (
                        stops,
                        [list(map(to_metres, decode(line))) for line in lines],
                    )
                if service.ways:
                    services.append(service)
    return services


def start_worker(roads: list[Way]) -> None:
    """Prepare a process for ``merge_services``."""
    global expressway_map
    expressway_map = ExpresswayMap(roads, METRES_PER_LON, METRES_PER_LAT)


def merge_services(services: list[Service]) -> Diagram:
    """Build a diagram in one of several processes."""
    return build_diagram(services, expressway_map)


def build_diagrams(
    tables: Tables,
    routes: list[str],
    lists: dict[int, list[list[Any]]],
    shapes: list[list[list[str]]],
    roads: list[Way],
) -> tuple[list[list[Any]], list[list[list[list[int]]]]]:
    """Return the line diagrams and their stop IDs (see ``diagrams``)."""
    groups = group_services(
        routes, collect_services(tables, routes, lists, shapes)
    )
    with ProcessPoolExecutor(
        initializer=start_worker, initargs=(roads,)
    ) as executor:
        diagrams = list(
            executor.map(
                merge_services, [group for _, group in groups], chunksize=8
            )
        )
    road_map = RoadMap(roads, METRES_PER_LON, METRES_PER_LAT)
    entries, stop_ids = [], []
    for (title, services), diagram in zip(groups, diagrams):
        entry, ids = describe_diagram(title, services, diagram, road_map)
        entries.append(entry)
        stop_ids.append(ids)
    return entries, stop_ids


def note_partial_service(
    ids: list[int],
    places: dict[int, tuple[int, int]],
    variants: list[list[Any]],
) -> str:
    """Name the variants that serve a stop, or return "" if all do.

    ``ids`` are the IDs of the stop for one route and direction, ``places``
    maps stop IDs to an entry of ``variants`` and a position in it.
    """
    found = [places[i] for i in ids if i in places]
    if len(found) < len(ids) or len({entry for entry, _ in found}) != 1:
        return ""  # The route has no variants here.
    order, texts, codes = variants[found[0][0]]
    served, others = set(), set()
    for text, *skipped in codes.values():
        if any(position not in skipped for _, position in found):
            served.add(texts[text])
        # Shorter variants do not turn all other stops into special ones.
        elif len(order) - len(skipped) >= MIN_STOPS:
            others.add(texts[text])
    return describe_service(served, others - served)


def build_stops(
    tables: Tables, variants: list[list[Any]]
) -> tuple[dict[str, Any], list[int | list[int]]]:
    """Merge both cities into the route names and the map points.

    ``variants`` is the result of ``build_variants``. The second result holds
    the source IDs of the stops, in the order of the points, their stations,
    the routes there and the directions of each route.
    """
    locations: dict[int, Record] = {}
    route_names: dict[int, str] = {}
    commuter_routes: set[str] = set()
    termini: dict[str, list[str]] = {}
    served_stop_ids: set[int] = set()
    stops: list[Record] = []
    for container in CONTAINERS:
        for location in tables[container, "StopLocation"]:
            locations[location["id"]] = location
        for route in tables[container, "Route"]:
            name = route["nameZh"].strip()
            route_names[route["Id"]] = name
            termini[name] = [
                route["departureZh"].strip(),
                route["destinationZh"].strip(),
            ]
            # Several categories may apply, e.g. "01;02;52".
            if COMMUTER_GENERA & set((route.get("genus") or "").split(";")):
                commuter_routes.add(name)
        served_stop_ids.update(
            detail["stopId"] for detail in tables[container, "PathDetail"]
        )
        stops.extend(tables[container, "Stop"])

    # Points at identical coordinates would hide each other on the map, so
    # they are grouped: (lon, lat) -> station name -> station.
    points: dict[Point, dict[str, Station]] = defaultdict(
        lambda: defaultdict(Station)
    )
    for stop in stops:
        name = stop["nameZh"].strip()
        location = locations.get(stop["stopLocationId"])
        route = route_names.get(stop["routeId"])
        if (
            location is None
            or not route
            or stop["Id"] not in served_stop_ids
            or NOT_SERVED.search(name)
        ):
            continue
        position = (
            round(float(location["lon"]), PRECISION),
            round(float(location["lat"]), PRECISION),
        )
        station = points[position][name]
        if location.get("bearing"):
            station.bearings.add(location["bearing"])
        # Bit 0: served by outbound buses, bit 1: by inbound buses.
        direction = int(stop["goBack"])
        station.routes[route] |= 1 << direction
        station.stop_ids[route, direction].append(stop["Id"])

    routes = sorted(
        {
            route
            for names in points.values()
            for station in names.values()
            for route in station.routes
        },
        key=natural_key,
    )
    index = {route: i for i, route in enumerate(routes)}
    places = {
        stop_id: (entry, position)
        for entry, (order, _, _) in enumerate(variants)
        for position, stop_id in enumerate(order)
    }
    # Stops without buses of all variants: station -> [route and direction,
    # note, ...]. Every text is only stored once.
    notes: dict[str, int] = {}
    partial: dict[tuple[Point, str], list[int]] = defaultdict(list)
    for position, names in sorted(points.items()):
        for name, station in sorted(names.items()):
            for (route, direction), ids in sorted(station.stop_ids.items()):
                note = note_partial_service(ids, places, variants)
                if note:
                    partial[position, name] += [
                        4 * index[route] + (1 << direction),
                        notes.setdefault(note, len(notes)),
                    ]
    stop_ids = [
        ids[0] if len(ids) == 1 else sorted(ids)
        for _, names in sorted(points.items())
        for _, station in sorted(names.items())
        for _, ids in sorted(
            station.stop_ids.items(),
            key=lambda item: (index[item[0][0]], item[0][1]),
        )
    ]
    data = {
        "routes": routes,
        # Terminus of departure of the outbound and the inbound buses.
        "termini": [termini[route] for route in routes],
        # Indices of the commuter routes in "routes".
        "commuter": [i for i, r in enumerate(routes) if r in commuter_routes],
        # Which variants of a route stop at a place, if not all do.
        "notes": list(notes),
        # Each point is [lon, lat, [station, ...]] and each station is
        # [name, "E" or "N,W", [4 * route index + direction bits, ...]], in
        # some cases followed by [4 * route index + direction bit, index in
        # "notes", ...].
        "stops": [
            [
                lon,
                lat,
                [
                    [
                        name,
                        ",".join(sorted(station.bearings)),
                        sorted(
                            4 * index[route] + directions
                            for route, directions in station.routes.items()
                        ),
                        *filter(None, [partial.get(((lon, lat), name))]),
                    ]
                    for name, station in sorted(names.items())
                ],
            ]
            for (lon, lat), names in sorted(points.items())
        ],
    }
    return data, stop_ids


def write_script(path: Path, variable: str, data: Any) -> None:
    """Store data as a script, so index.html also works from file:// URLs."""
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"window.{variable}={body};\n", encoding="utf-8")
    print(f"{path.stat().st_size / 1024:.0f} KiB -> {path}")


def main() -> None:
    """Build the data files and print a short summary."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        waiting = pool.submit(fetch_roads)
        tables = fetch_all()
        roads = waiting.result()
    variants = build_variants(tables)
    data, stop_ids = build_stops(tables, variants)
    shapes, single_shapes = build_shapes(tables, data["routes"])
    lists = build_variant_lists(
        tables, data, stop_ids, variants, single_shapes
    )
    data["varied"] = sorted(lists)  # Indices of the routes with variants.
    info = build_route_info(tables, data["routes"], lists)
    diagrams, diagram_ids = build_diagrams(
        tables, data["routes"], lists, shapes, roads
    )
    # The page loads some files later and has to get the matching ones.
    content = json.dumps(
        [data, stop_ids, variants, lists, info, diagrams, diagram_ids]
    )
    data["version"] = hashlib.sha256(content.encode()).hexdigest()[:12]
    missing = [
        route for route, lines in zip(data["routes"], shapes) if not any(lines)
    ]
    print(
        f"{len(data['stops'])} stops, {len(data['routes'])} routes, "
        f"{len(missing)} without a shape {missing[:10]}"
    )
    if len(data["stops"]) < MIN_EXPECTED_STOPS:
        raise SystemExit("Too few stops found; no file was changed.")
    write_script(DATA_DIR / "stops.js", "BUS_DATA", data)
    write_script(DATA_DIR / "shapes.js", "BUS_SHAPES", shapes)
    write_script(
        DATA_DIR / "stop-ids.js",
        "BUS_STOP_IDS",
        {
            "version": data["version"],
            "ids": stop_ids,
            "variants": variants,
        },
    )
    write_script(
        DATA_DIR / "variants.js",
        "BUS_VARIANTS",
        {"version": data["version"], "routes": lists},
    )
    write_script(
        DATA_DIR / "info.js",
        "BUS_INFO",
        {"version": data["version"], "routes": info},
    )
    write_script(
        DATA_DIR / "diagrams.js",
        "BUS_DIAGRAMS",
        {"version": data["version"], "diagrams": diagrams},
    )
    write_script(
        DATA_DIR / "diagram-ids.js",
        "BUS_DIAGRAM_IDS",
        {"version": data["version"], "ids": diagram_ids},
    )


if __name__ == "__main__":
    main()
