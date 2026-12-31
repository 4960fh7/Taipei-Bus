"""Download Taipei and New Taipei bus data and build the files in ``data/``.

Usage (from any directory, standard library only)::

    python scripts/build_stops.py

The source files are described in the Data.Taipei API document. They are far
too large for a web page, which reads the compact files generated here instead.
Only the arrival times (``live.js``) come straight from the source. They refer
to stops by ID; ``data/stop-ids.js`` tells which ID belongs to which stop.

Let S be the number of stops, P the number of path details and R the number
of routes. Merging the stops takes O(S log S + P + R log R) time and
O(S + P + R) space; the cost of the route shapes is given in ``simplify``.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import re
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

BASE_URL = "https://tcgbusfs.blob.core.windows.net"
# "blobbus" (listed in the document) only holds routes managed by Taipei City.
# "ntpcbus" is its New Taipei City counterpart with an identical schema.
CONTAINERS = ("blobbus", "ntpcbus")
TABLES = ("StopLocation", "Route", "PathDetail", "Stop", "BusShape")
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


def parse_wkt(wkt: str) -> list[list[Point]]:
    """Read the lines of a WKT LINESTRING or MULTILINESTRING."""
    lines = []
    for body in re.findall(r"\(([^()]+)\)", wkt):
        pairs = (vertex.split() for vertex in body.split(","))
        line = [(float(pair[0]), float(pair[1])) for pair in pairs]
        if len(line) > 1:
            lines.append(line)
    return lines


def build_shapes(tables: Tables, routes: list[str]) -> list[list[list[str]]]:
    """Return ``[outbound lines, inbound lines]`` for every route."""
    shapes: dict[str, list[list[str]]] = {}
    for container in CONTAINERS:
        names = {
            route["Id"]: route["nameZh"].strip()
            for route in tables[container, "Route"]
        }
        for shape in tables[container, "BusShape"]:
            name = names.get(shape["RouteID"])
            direction = int(shape["GoBack"])
            # Branches rarely have a shape, so only main routes (-1) are used.
            if name is None or shape["SubRouteID"] != -1 or direction > 1:
                continue
            shapes.setdefault(name, [[], []])[direction] += [
                encode(simplify(line, SHAPE_TOLERANCE))
                for line in parse_wkt(shape["wkt"])
            ]
    # On-demand services ("246預") have no shape of their own; their stops lie
    # along the regular route, whose shape is used instead.
    return [
        shapes.get(route) or shapes.get(route.removesuffix("預")) or [[], []]
        for route in routes
    ]


def build_stops(
    tables: Tables,
) -> tuple[dict[str, Any], list[int | list[int]]]:
    """Merge both cities into the route names and the map points.

    The second result holds the source IDs of the stops, in the order of the
    points, their stations, the routes there and the directions of each route.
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
        # Each point is [lon, lat, [station, ...]] and each station is
        # [name, "E" or "N,W", [4 * route index + direction bits, ...]].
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
                    ]
                    for name, station in sorted(names.items())
                ],
            ]
            for (lon, lat), names in sorted(points.items())
        ],
    }
    # The page loads the IDs later and has to get the matching file.
    digest = hashlib.sha256(json.dumps([data, stop_ids]).encode())
    data["version"] = digest.hexdigest()[:12]
    return data, stop_ids


def write_script(path: Path, variable: str, data: Any) -> None:
    """Store data as a script, so index.html also works from file:// URLs."""
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"window.{variable}={body};\n", encoding="utf-8")
    print(f"{path.stat().st_size / 1024:.0f} KiB -> {path}")


def main() -> None:
    """Build the data files and print a short summary."""
    tables = fetch_all()
    data, stop_ids = build_stops(tables)
    shapes = build_shapes(tables, data["routes"])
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
        {"version": data["version"], "ids": stop_ids},
    )


if __name__ == "__main__":
    main()
