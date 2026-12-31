"""Names of the roads that the buses take, from OpenStreetMap.

The addresses of the stops in the bus data are not enough for this: many only
name the district, and others belong to a lane behind the stop. The roads come
from the Overpass API instead. Their data is made available under the Open
Database License, (c) OpenStreetMap contributors.
"""

from __future__ import annotations

import json
import math
import re
import urllib.parse
import urllib.request
from collections import defaultdict

Position = tuple[float, float]  # In metres.
Way = tuple[dict[str, str], list[tuple[float, float]]]  # Tags, lon/lat.

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# The server refuses the default name of urllib.
USER_AGENT = "bus-diagram-builder/1.0"
TYPES = (
    "motorway|trunk|primary|secondary|tertiary|unclassified|residential|"
    "living_street|service|busway|road|track|pedestrian|"
    "motorway_link|trunk_link|primary_link|secondary_link|tertiary_link"
)
AREA = "24.70,121.20,25.32,122.05"  # South, west, north, east.
QUERY = (
    f"[out:json][timeout:280][bbox:{AREA}];"
    f'(way[highway~"^({TYPES})$"][name];'
    # Most ramps have no name, see ``expressways.py``.
    'way[highway~"^(motorway|trunk)(_link)?$"];);out tags geom;'
)

CELL = 60.0
REACH = 35.0  # The road may be this far from the shape of the route.
SAME_HEADING = 0.8  # Cosine of the angle between a road and the route.
# Extra metres for roads that are unlikely to be the one in question, such as
# an elevated road right above the street with the stop.
ELEVATED = re.compile("高架|快速|高速|隧道|地下道|匝道|國道|交流道")
ELEVATED_COST = 25.0
MINOR_TYPES = frozenset({"service", "track", "pedestrian"})
ROUNDABOUT = "圓環"
MINOR_COST = 8.0
SECTION = re.compile("[零一二三四五六七八九十0-9]+段$")
BUS_LANE = re.compile("(大客車|公車|公共汽車)專用(車?道|路)$")
ROAD = re.compile("路|街|道|巷|弄|橋|線|圓環")
NO_ROAD = re.compile("月台|停車場|公車站|[出入]口|[汽機慢行]車|步道|廣場|專用")
# Part of an address up to the road, such as "新北市三峽區大學路92號對面".
ADDRESS = re.compile(
    r"(?:..[市縣])?(?:.{1,3}?[區鄉鎮])?([^\d\W]{1,6}?(?:路|街|大道))(?!口)"
)


def fetch_roads() -> list[Way]:
    """Download the roads around Taipei; this takes half a minute."""
    request = urllib.request.Request(
        OVERPASS_URL,
        data=urllib.parse.urlencode({"data": QUERY}).encode(),
        headers={"User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(request, timeout=300) as response:
        elements = json.load(response)["elements"]
    return [
        (
            way["tags"],
            [(point["lon"], point["lat"]) for point in way["geometry"]],
        )
        for way in elements
        if len(way.get("geometry", ())) > 1
    ]


def tidy_name(name: str) -> str:
    """Leave out the section and further names; "" if it is not a road."""
    name = re.split("[;；]", name)[0].strip()
    name = SECTION.sub("", BUS_LANE.sub("", name).strip()).strip()
    return name if ROAD.search(name) and not NO_ROAD.search(name) else ""


def read_address(address: str) -> str:
    """Return the road in the address of a stop, or "" if there is none."""
    match = ADDRESS.match(address.strip())
    return match[1] if match else ""


class RoadMap:
    """Finds the road at a place, given the heading of the bus there.

    The segments are kept in a grid. With k segments around a place, a search
    takes O(k) time; the grid takes O(total length) space.
    """

    def __init__(
        self, roads: list[Way], metres_per_lon: float, metres_per_lat: float
    ) -> None:
        self._cells: dict[
            tuple[int, int], list[tuple[Position, Position, str, float]]
        ] = defaultdict(list)
        for tags, line in roads:
            name = tidy_name(tags.get("name", ""))
            # Stops beside a motorway are a special case, see ``diagrams.py``.
            if not name or tags["highway"].startswith("motorway"):
                continue
            cost = ELEVATED_COST if ELEVATED.search(name) else 0.0
            if tags["highway"] in MINOR_TYPES or name.endswith(ROUNDABOUT):
                cost += MINOR_COST
            flat = [
                (lon * metres_per_lon, lat * metres_per_lat)
                for lon, lat in line
            ]
            for a, b in zip(flat, flat[1:]):
                for cell in self._cover(a, b):
                    self._cells[cell].append((a, b, name, cost))

    @staticmethod
    def _cover(a: Position, b: Position) -> set[tuple[int, int]]:
        """Return the cells that a segment touches (nearly all of them)."""
        count = math.ceil(math.dist(a, b) / (CELL / 3)) + 1
        return {
            (
                int((a[0] + (b[0] - a[0]) * i / count) // CELL),
                int((a[1] + (b[1] - a[1]) * i / count) // CELL),
            )
            for i in range(count + 1)
        }

    def find(self, place: Position, heading: Position) -> dict[str, float]:
        """Return the roads along a heading with their distance and costs."""
        x, y = place
        column, row = int(x // CELL), int(y // CELL)
        found: dict[str, float] = {}
        for i in range(column - 1, column + 2):
            for j in range(row - 1, row + 2):
                for a, b, name, cost in self._cells.get((i, j), ()):
                    dx, dy = b[0] - a[0], b[1] - a[1]
                    length = math.hypot(dx, dy)
                    if length == 0:
                        continue
                    along = abs(dx * heading[0] + dy * heading[1]) / length
                    if along < SAME_HEADING:
                        continue
                    t = ((x - a[0]) * dx + (y - a[1]) * dy) / length**2
                    t = min(1.0, max(0.0, t))
                    distance = math.dist(place, (a[0] + t * dx, a[1] + t * dy))
                    if distance <= REACH:
                        total = distance + cost
                        found[name] = min(found.get(name, math.inf), total)
        return found
