"""Download Taipei and New Taipei bus data and build ``data/stops.js``.

Usage (from any directory, standard library only)::

    python scripts/build_stops.py

The source files are described in the Data.Taipei API document. The blob
storage sends no CORS headers, so the web page cannot fetch them directly and
reads the compact file generated here instead.

Let S be the number of stops, P the number of path details and R the number
of routes. The build runs in O(S log S + P + R log R) time and O(S + P + R)
space.
"""

from __future__ import annotations

import gzip
import json
import re
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

BASE_URL = "https://tcgbusfs.blob.core.windows.net"
# "blobbus" (listed in the document) only holds routes managed by Taipei City.
# "ntpcbus" is its New Taipei City counterpart with an identical schema.
CONTAINERS = ("blobbus", "ntpcbus")
TABLES = ("StopLocation", "Route", "PathDetail", "Stop")
OUTPUT = Path(__file__).resolve().parent.parent / "data" / "stops.js"

# Records kept in the source for tracking purposes where no bus stops.
NOT_SERVED = re.compile("虛擬站|裁撤|取消停靠")

# Codes in the "genus" field of a route: general, Neihu and Nangang software
# park commuter buses. New Taipei routes carry no category at all.
COMMUTER_GENERA = frozenset({"52", "55", "56"})

# Decimal places kept for coordinates; 1e-5 degrees is about 1 metre.
PRECISION = 5

# Guards against overwriting good data with a truncated download.
MIN_EXPECTED_STOPS = 8000

Record = dict[str, Any]


def fetch(container: str, name: str) -> list[Record]:
    """Download one gzipped JSON table and return its records."""
    url = f"{BASE_URL}/{container}/Get{name}.gz"
    with urllib.request.urlopen(url, timeout=60) as response:
        payload = gzip.decompress(response.read())
    return json.loads(payload.decode("utf-8-sig"))["BusInfo"]


def fetch_all() -> dict[tuple[str, str], list[Record]]:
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


def build() -> dict[str, list[Any]]:
    """Merge both cities and return the route names and the map points."""
    tables = fetch_all()
    locations: dict[int, Record] = {}
    route_names: dict[int, str] = {}
    commuter_routes: set[str] = set()
    served_stop_ids: set[int] = set()
    stops: list[Record] = []
    for container in CONTAINERS:
        for location in tables[container, "StopLocation"]:
            locations[location["id"]] = location
        for route in tables[container, "Route"]:
            name = route["nameZh"].strip()
            route_names[route["Id"]] = name
            # Several categories may apply, e.g. "01;02;52".
            if COMMUTER_GENERA & set((route.get("genus") or "").split(";")):
                commuter_routes.add(name)
        served_stop_ids.update(
            detail["stopId"] for detail in tables[container, "PathDetail"]
        )
        stops.extend(tables[container, "Stop"])

    # Points at identical coordinates would hide each other on the map, so
    # they are grouped: (lon, lat) -> station name -> set of route names.
    points: dict[tuple[float, float], dict[str, set[str]]] = defaultdict(
        lambda: defaultdict(set)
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
        points[position][name].add(route)

    routes = sorted(
        {r for names in points.values() for rs in names.values() for r in rs},
        key=natural_key,
    )
    index = {route: i for i, route in enumerate(routes)}
    return {
        "routes": routes,
        # Indices of the commuter routes in "routes".
        "commuter": [i for i, r in enumerate(routes) if r in commuter_routes],
        # Each point is [lon, lat, [[station name, [route index, ...]], ...]].
        "stops": [
            [
                lon,
                lat,
                [
                    [name, sorted(index[route] for route in served)]
                    for name, served in sorted(names.items())
                ],
            ]
            for (lon, lat), names in sorted(points.items())
        ],
    }


def main() -> None:
    """Build the data file and print a short summary."""
    data = build()
    if len(data["stops"]) < MIN_EXPECTED_STOPS:
        raise SystemExit(
            f"Only {len(data['stops'])} stops found; {OUTPUT} was not changed."
        )
    # A script (not JSON) so that index.html also works from file:// URLs.
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(f"window.BUS_DATA={body};\n", encoding="utf-8")
    print(
        f"{len(data['stops'])} stops, {len(data['routes'])} routes, "
        f"{OUTPUT.stat().st_size / 1024:.0f} KiB -> {OUTPUT}"
    )


if __name__ == "__main__":
    main()
