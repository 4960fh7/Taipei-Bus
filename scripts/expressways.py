"""Finds out where the buses take a motorway or an expressway.

Many of these roads run right above an ordinary street, so being close to one
is not enough. Between two stops, a bus is only on an expressway if its way
follows the road from an entrance to an exit, including the ramps. Two stops on
the street below are too close to each other for that. Without a ramp, the way
has to follow the road much longer.

The roads are given as a directed graph of short pieces. A way of n points with
k pieces nearby takes O(n k) time to match, plus O(k^2) for the best sequence
of pieces. Gaps in it, such as tunnels that the shapes of the routes only show
roughly, are closed by Dijkstra's algorithm (1959).

Some fare sections end on a bridge without any stop. Such bridges are found by
their distance alone.

All positions are in metres.
"""

from __future__ import annotations

import heapq
import math
import re
from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field

from road_names import Way
from variants import Index, Line, Position, divide

REACH = 30.0  # Between an expressway and the shape of the route.
RAMP_REACH = 45.0  # Same for ramps, where the shapes are less accurate.
SAME_HEADING = 0.85  # Cosine of the angle between them.
RAMP_HEADING = 0.5
COVERAGE = 0.8  # Share of a piece of road that has to be near the route.
MIN_WAY = 1300.0  # Between two stops; no trip on an expressway is shorter.
MIN_NAMED = 400.0  # Shorter parts of a trip are not worth mentioning.
RAMP_VALUE = 0.5  # Compared to the same length of an expressway.
ENTRANCE_COST = 150.0  # Avoids leaving a road just to enter it again.
# For entering or leaving without a ramp. There are stops right beside some
# motorways, and no streets below them.
HIDDEN_RAMP_COST = 1000.0
MOTORWAY_STOP_COST = 500.0
CHANGE_COST = 300.0  # At most, for changing between nearby expressways.
CHANGE_STEPS = 40  # Points of the way between them.
BRIDGE_REACH = 30.0  # Between a bridge and the shape of the route.
MAX_BRIDGE_GAP = 3  # Points that may be farther away.
MAX_GAP = 3000.0  # In the matching pieces, along the road.
GAP_ERROR = 0.25  # Difference between the lengths of road and route there.
GAP_SLACK = 100.0

# The numbered roads, and the usual names of the others.
MOTORWAYS = {
    "1": "國道一號",
    "2": "國道二號",
    "2甲": "國道二甲",
    "3": "國道三號",
    "3甲": "國道三甲",
    "5": "國道五號",
}
HIGHWAYS = {
    "2己": "台2己線",
    "61": "台61線",
    "62": "台62線",
    "62甲": "台62甲線",
    "64": "台64線",
    "65": "台65線",
    "66": "台66線",
}
NAMES = (
    (re.compile("^建國(快速|高架)"), "建國高架"),
    (re.compile("^新生高架"), "新生高架"),
    (re.compile("^市民大道高架"), "市民高架"),
    (re.compile("^基隆路高架"), "基隆路高架"),
    (re.compile("^中山高架道路"), "中山高架"),
    (re.compile("^(信義快速道路|文山隧道|象山隧道)"), "信義快速道路"),
    (re.compile("^水源快速道路"), "水源快速道路"),
    (re.compile("^洲美快速道路"), "洲美快速道路"),
    (re.compile("^環河(南路)?快速道路"), "環河快速道路"),
    (re.compile("^新北環(河快速道路|快)"), "新北環快"),
    (re.compile("^環東大道"), "環東大道"),
)


FAST_TYPES = frozenset({"motorway", "trunk", "motorway_link", "trunk_link"})


@dataclass
class _Piece:
    """A directed connection between two neighbouring nodes of the roads."""

    start: Position
    end: Position
    name: str
    length: float
    samples: list[Position] = field(default_factory=list)


def name_expressway(tags: dict[str, str]) -> str:
    """Return the short name of an OSM way, or "" for any other road."""
    kind = tags.get("highway", "")
    if kind.endswith("_link"):
        return ""
    ref = tags.get("ref", "")
    if kind == "motorway":
        return MOTORWAYS.get(ref, "")
    if ref in HIGHWAYS and (kind == "trunk" or "motorroad" in tags):
        return HIGHWAYS[ref]
    if kind == "trunk":
        for pattern, name in NAMES:
            if pattern.match(tags.get("name", "")):
                return name
    return ""


def name_bridges(tags: dict[str, str]) -> set[str]:
    """Return the names of the bridge that an OSM way is on, if any."""
    names = {tags.get("bridge:name", "")}
    if "bridge" in tags:
        names.add(tags.get("name", ""))
    return {name for name in names if name.endswith("橋")}


class ExpresswayMap:
    """Finds the expressways on the way of a bus."""

    def __init__(
        self,
        roads: Sequence[Way],
        metres_per_lon: float,
        metres_per_lat: float,
    ) -> None:
        """Build the graph.

        Buses can enter and leave an expressway at its ends, and where it has
        a node in common with an ordinary road.
        """
        self._pieces: list[_Piece] = []
        self._by_start: dict[Position, list[int]] = defaultdict(list)
        self._index = Index()  # Of the samples.
        self._known: dict[tuple[Position, ...], list[str]] = {}
        self._bridges: dict[str, Index] = defaultdict(Index)
        arriving: set[Position] = set()
        leaving: set[Position] = set()
        nodes: set[Position] = set()
        crossings: set[Position] = set()
        for tags, line in roads:
            name = name_expressway(tags)
            flat = [
                (lon * metres_per_lon, lat * metres_per_lat)
                for lon, lat in line
            ]
            for bridge in name_bridges(tags):
                for i, sample in enumerate(divide(flat)):
                    self._bridges[bridge].add(sample, (0, i))
            if not name and tags["highway"] not in FAST_TYPES:
                crossings.update(flat)
                continue
            nodes.update(flat)
            is_motorway = tags["highway"].startswith("motorway")
            oneway = tags.get("oneway", "yes" if is_motorway else "no")
            if oneway == "-1":
                flat.reverse()
            for a, b in zip(flat, flat[1:]):
                ways = [(a, b), (b, a)] if oneway == "no" else [(a, b)]
                for start, end in ways:
                    self._add(start, end, name)
                    leaving.add(start)
                    arriving.add(end)
        open_nodes = nodes & crossings
        self._entrances = open_nodes | (leaving - arriving)
        self._exits = open_nodes | (arriving - leaving)

    def _add(self, start: Position, end: Position, name: str) -> None:
        length = math.dist(start, end)
        if length == 0:
            return
        number = len(self._pieces)
        samples = divide([start, end])
        self._pieces.append(_Piece(start, end, name, length, samples))
        self._by_start[start].append(number)
        for i, sample in enumerate(samples):
            self._index.add(sample, (number, i))

    def _match(self, way: Line) -> dict[int, tuple[int, int]]:
        """Return the pieces along a way, with its points at their ends."""
        # Piece -> sample -> distance and point.
        hits: dict[int, dict[int, tuple[float, int]]] = defaultdict(dict)
        for i, point in enumerate(way):
            a, b = way[max(0, i - 2)], way[min(len(way) - 1, i + 2)]
            step = math.dist(a, b) or 1.0
            for distance, (number, k) in self._index.near(point, RAMP_REACH):
                piece = self._pieces[number]
                cosine = (
                    (b[0] - a[0]) * (piece.end[0] - piece.start[0])
                    + (b[1] - a[1]) * (piece.end[1] - piece.start[1])
                ) / (step * piece.length)
                if piece.name:
                    if distance > REACH or cosine < SAME_HEADING:
                        continue
                elif cosine < RAMP_HEADING:
                    continue
                known = hits[number].get(k)
                if known is None or distance < known[0]:
                    hits[number][k] = distance, i
        result = {}
        for number, found in hits.items():
            count = len(self._pieces[number].samples)
            if len(found) >= COVERAGE * count:
                first, last = found[min(found)][1], found[max(found)][1]
                if first <= last:
                    result[number] = first, last
        return result

    def _value(self, numbers: Collection[int]) -> float:
        """Return how much it is worth to take some pieces."""
        pieces = [self._pieces[number] for number in numbers]
        return sum(p.length * (1.0 if p.name else RAMP_VALUE) for p in pieces)

    def _end_cost(self, number: int, is_entrance: bool) -> float:
        """Return the cost of entering or leaving a road at a piece."""
        piece = self._pieces[number]
        ramps = self._entrances if is_entrance else self._exits
        if (piece.start if is_entrance else piece.end) in ramps:
            return ENTRANCE_COST if is_entrance else 0.0
        is_motorway = piece.name in MOTORWAYS.values()
        return MOTORWAY_STOP_COST if is_motorway else HIDDEN_RAMP_COST

    def _cross_gap(
        self,
        number: int,
        matched: dict[int, tuple[int, int]],
        arcs: list[float],
    ) -> list[tuple[int, list[int]]]:
        """Follow the road from a piece to the next ones that match again.

        Returns these pieces and those on the way there.
        """
        origin = arcs[matched[number][1]]
        queue = [(0.0, number)]
        origins: dict[int, int] = {}
        done = set()
        result = []
        while queue:
            distance, at = heapq.heappop(queue)
            if at in done:
                continue
            done.add(at)
            for other in self._by_start[self._pieces[at].end]:
                if self._pieces[other].end == self._pieces[at].start:
                    continue  # Turning around on a road for both ways.
                if other in origins or other == number:
                    continue
                origins[other] = at
                if other not in matched:
                    total = distance + self._pieces[other].length
                    if total <= MAX_GAP:
                        heapq.heappush(queue, (total, other))
                    continue
                length = arcs[matched[other][0]] - origin
                error = abs(length - distance)
                if length < 0 or error > GAP_SLACK + GAP_ERROR * distance:
                    continue
                via = []
                step = at
                while step != number:
                    via.append(step)
                    step = origins[step]
                result.append((other, via[::-1]))
        return result

    def find(self, way: Line) -> list[str]:
        """Return the expressway at every point of a way between two stops.

        The result is "" for the points before the first and after the last
        one, and empty if there are no expressways. If the bus leaves them for
        a moment, this counts as part of the one before.
        """
        # Many variants of a route have the same way.
        key = tuple(way)
        if key not in self._known:
            self._known[key] = self._find(way)
        return self._known[key]

    def find_bridge(self, way: Line, name: str) -> range:
        """Return the longest part of a way that is on a bridge.

        Takes O(n k) time for n points with k samples of the bridge nearby.
        """
        best = range(0)
        if name not in self._bridges:
            return best
        start = last = -1
        for i, point in enumerate(way):
            if not any(self._bridges[name].near(point, BRIDGE_REACH)):
                continue
            if start < 0 or i - last > MAX_BRIDGE_GAP:
                start = i
            last = i
            best = max(best, range(start, i + 1), key=len)
        return best

    def _find(self, way: Line) -> list[str]:
        """Do what ``find`` promises."""
        arcs = [0.0]
        for a, b in zip(way, way[1:]):
            arcs.append(arcs[-1] + math.dist(a, b))
        if arcs[-1] < MIN_WAY:
            return []
        matched = self._match(way)
        if not any(self._pieces[number].name for number in matched):
            return []
        order = sorted(matched, key=matched.__getitem__)
        following: dict[int, list[tuple[int, list[int]]]] = {}
        for number in order:
            piece = self._pieces[number]
            following[number] = [
                (other, [])
                for other in self._by_start[piece.end]
                if other in matched
                and matched[other][1] >= matched[number][1]
                and self._pieces[other].end != piece.start
            ] or self._cross_gap(number, matched, arcs)

        # Best value of the pieces so far, the matching piece before, and those
        # in the gap between both.
        best: dict[int, tuple[float, int | None, list[int]]] = {}
        # Short pieces at the same point may be in the wrong order, so some
        # have to be visited again.
        starts = {n: self._end_cost(n, True) for n in order}
        ends = {n: self._end_cost(n, False) for n in order}
        pending = order
        for _ in range(len(order)):
            changed = set()
            for number in pending:
                first = matched[number][0]
                total, previous = -starts[number], None
                for other, known in best.items():
                    steps = first - matched[other][1]
                    if steps < 0 or other == number:
                        continue
                    cost = ends[other] + starts[number]
                    if steps <= CHANGE_STEPS:
                        cost = min(cost, CHANGE_COST)
                    if known[0] - cost > total:
                        total, previous = known[0] - cost, other
                total += self._value([number])
                if number not in best or total > best[number][0]:
                    best[number] = total, previous, []
                for other, via in following[number]:
                    total = best[number][0] + self._value([*via, other])
                    if other not in best or total > best[other][0]:
                        best[other] = total, number, via
                        changed.add(other)
            if not changed:
                break
            pending = sorted(changed, key=matched.__getitem__)
        last = max(best, key=lambda number: best[number][0] - ends[number])
        if best[last][0] - ends[last] <= 0:
            return []
        chain: list[int] = []
        at: int | None = last
        while at is not None and at not in chain:
            _, previous, via = best[at]
            chain += [at, *reversed(via)]
            at = previous
        return self._describe(chain[::-1], matched, len(way))

    def _describe(
        self,
        chain: list[int],
        matched: dict[int, tuple[int, int]],
        count: int,
    ) -> list[str]:
        """Return the road at each of ``count`` points, given the pieces."""
        lengths: dict[str, float] = {}
        for number in chain:
            piece = self._pieces[number]
            if piece.name:
                lengths[piece.name] = (
                    lengths.get(piece.name, 0.0) + piece.length
                )
        names = {n for n, length in lengths.items() if length > MIN_NAMED}
        result = [""] * count
        end = 0
        current = ""
        for number in chain:
            name = self._pieces[number].name
            if number not in matched or name not in names:
                continue
            first, last = matched[number]
            if current:  # Fill the gap before.
                for i in range(end, first):
                    result[i] = current
            for i in range(max(first, end), last + 1):
                result[i] = name
            current, end = name, max(end, last + 1)
        return result if names else []
