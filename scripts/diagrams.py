"""Line diagrams of the routes: which stops follow each other, and where the
buses go different ways.

Routes with the same number, such as 212, 212直 and 212夜, share one diagram.
Every trip, i.e. one direction of a route or variant, is read from left to
right; those that run the other way are reversed. Circular trips are folded in
the middle, so that they turn into a loop. The trips are then merged one by one
into a common order of stops:

1. Stops with the same name that are close to each other become one node.
2. A trip also contains the nodes that it only passes on the same road. So
   buses that take the same road share one line, even if they stop at different
   places or if the stops of the two directions have different names.
3. Elsewhere the trips have different nodes, and the diagram branches.
4. Between two stops, a bus may be on expressways. These get a node of their
   own, a virtual stop named after the roads. Buses there do not pass the stops
   on the streets below or beside them. Bridges where a fare section ends also
   get one.
5. Where the buses run around some blocks at an end of the line, a turning
   point without a name connects both sides of that loop. Where the source does
   not show that, the stops on the loop are given (see ``complete_loop``).
   The stops where circular lines start can be given, too (``join_circle``).

The result is a directed acyclic graph, given by the order of the nodes and the
nodes of every trip. ``diagram.js`` draws it.

Merging is a partial order alignment (Lee, Grasso and Sharlow, 2002,
Bioinformatics 18(3)). For a trip with e possible matches in the diagram, the
alignment takes O(e^2) time and O(e) space.

All positions are in metres.
"""

from __future__ import annotations

import math
import re
import unicodedata
from bisect import bisect_left
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from itertools import groupby
from typing import Any

from corrections import (
    BACK,
    BRANCH_LABELS,
    MAIN_ROUTES,
    ONLY_LABELS,
    ROWS,
    SEPARATE_ROUTES,
    SHARED_DIAGRAMS,
    SHORT_BRANCHES,
    STRAIGHT_LINES,
)
from expressways import MOTORWAYS, ExpresswayMap
from road_names import RoadMap
from variants import Index, Line, Network, Position, divide

SAME_STATION = 350.0  # Between two stops with the same name.
SAME_ROAD = 40.0  # Between the shapes of both directions of a wide road.
NEARLY_SAME_ROAD = 90.0  # Same, where a trip does not stop on another road.
SAME_HEADING = 0.8  # Cosine of the largest angle between them.
# Both directions of a stop may be this far apart along the road, so nodes with
# several positions are allowed to be out of order by this much.
SLACK = 250.0
PASS_GAP = 150.0  # Between two separate visits to the same place.
STOP_SCORE, STRAY_STOP_SCORE, PASS_SCORE = 10.0, 6.0, 1.0
# The ends of the two directions are joined if they are this close.
JOINED_ENDS = 700.0
# The buses turn on a loop if the ways between the ends of the two directions
# are at least this different. The ends may be this far apart then.
LOOP_GAP = 2000.0
MIN_DETOUR, MIN_DETOUR_RATIO = 250.0, 2.0
MAX_EARLIER = 3  # Stops of a trip before those that the other one repeats.
MIN_GAIN = 2 * STOP_SCORE  # For turning at another place than in the source.
MIN_MISSED = 3  # Stops that a trip would gain there.
CLOSED = 450.0  # Between the ends of a circular trip.
MIN_FOLDED = 0.4  # Share of stops that a trip serves again on its way back.
MIN_SHARED = 2  # Stops that the routes of one diagram have in common.
# Buses reach stops beside a motorway within this distance.
MOTORWAY_STOP = 700.0
MIN_ON_ROAD = 20  # Points on an expressway that are worth a virtual stop.

# "212直" and "F123-0640" belong to 212 and F123, but "市民小巴1" to nothing.
NUMBER = re.compile(r"(?:幸福巴士)?((?:[A-Z]|[紅藍綠棕橘黃小])?\d+)")
BRACKETS = re.compile(r"\([^()]*\)$")
DAYS = re.compile("(?<=.)[平假]日線$")
APART = "*"  # No name contains this.


@dataclass(frozen=True)
class Stop:
    """A stop of a route in one direction."""

    id: int
    name: str
    position: Position
    road: str  # According to its address.
    # For virtual stops: the expressways there, from left to right.
    expressways: tuple[str, ...] = ()
    # Whether it is kept apart from others of the same name, see ``Split`` in
    # ``corrections.py``.
    is_apart: bool = False

    @property
    def title(self) -> str:
        """Its name without differences in spelling."""
        if self.expressways:
            return normalize("、".join(sorted(self.expressways)))
        return normalize(self.name)

    @property
    def key(self) -> str:
        """What stops need to have in common to be drawn as one."""
        return self.title + APART * self.is_apart


@dataclass
class Service:
    """A route, or one of its variants."""

    route: int
    label: str
    # Index in the list of variants, or None if there is only one.
    variant: int | None
    # Direction -> stops and lines of the shape.
    ways: dict[int, tuple[list[Stop], list[Line]]]
    # Names of the stops on loops at the ends, where the buses turn.
    loops: frozenset[str] = frozenset()
    # Name of the stop where a circular line starts and ends, if it is to be
    # drawn as a ring.
    start: str = ""
    # Bridges that are worth a virtual stop.
    bridges: frozenset[str] = frozenset()

    # Corrections, see ``corrections.py``. All names are normalized.
    # Stops to keep apart: name -> directions.
    splits: dict[str, frozenset[int]] = field(default_factory=dict)
    # Direction and name of stops after which the way is a straight line.
    straight: frozenset[tuple[int, str]] = frozenset()
    is_joined: bool = False  # The way back leaves from the last stop.
    open_ends: frozenset[str] = frozenset()  # Ends without a loop.
    # Same, and without any other connection between both directions.
    loose_ends: frozenset[str] = frozenset()
    is_divided: bool = False  # Both directions do not share anything.
    is_whole: bool = False  # Both directions are a single trip.
    turn: str = ""  # Last stop of a circular line before it turns.
    same_road: frozenset[str] = frozenset()  # Stops to put on one line.
    late: frozenset[str] = frozenset()  # Stops at the end of their branch.
    shared: frozenset[str] = frozenset()  # Stops of both directions.
    not_passed: frozenset[str] = frozenset()  # Stops on another branch.
    # Pairs of stops without an expressway in between.
    ordinary: frozenset[tuple[str, str]] = frozenset()
    # Expressways between pairs of stops, in the order of travel.
    given_roads: dict[tuple[str, str], tuple[str, ...]] = field(
        default_factory=dict
    )
    is_flipped: bool = False  # Read from right to left.
    is_opposed: bool = False  # Both directions are read against each other.
    is_short: bool = False  # Turns on a shorter loop than the others.
    has_single_roads: bool = False  # One virtual stop for each expressway.
    joint_roads: frozenset[str] = frozenset()  # Those that still share one.
    meeting: str = ""  # Stop behind which all branches meet.
    marked: frozenset[str] = frozenset()  # Further stops to mark as ends.
    # Names of the termini to mark, or None for the official ones.
    termini: tuple[str, str] | None = None

    def is_apart(self, name: str, direction: int) -> bool:
        """Tell whether stops of this name are kept apart from others."""
        if self.is_divided:
            return direction == BACK
        return direction in self.splits.get(name, ())


def family_of(route: str) -> str:
    """Return what the routes of one diagram have in common."""
    name = DAYS.sub("", BRACKETS.sub("", route))
    number = NUMBER.match(name)
    return number[1] if number else name


def normalize(name: str) -> str:
    """Return a stop name without differences in spelling."""
    text = unicodedata.normalize("NFKC", name).replace("台", "臺")
    return re.sub(r"\s", "", text)


@dataclass
class Trip:
    """One direction of a service, or half of a circular one, left to right."""

    plan: Service  # What the trip belongs to, and its number.
    service: int
    direction: int
    forward: bool  # Whether the buses run from left to right.
    stops: list[Stop]
    points: Line
    spots: list[int]  # Point of every stop.
    # Stops that are only there to close a loop; no bus of this trip serves
    # them.
    silent: set[int] = field(default_factory=set)
    # Expressway at every point, or "".
    roads: list[str] = field(default_factory=list)
    # Those of the roads that are bridges.
    bridges: frozenset[str] = frozenset()
    # Whether the last stops of the buses are in a trip of their own, and
    # whether this is that trip. See ``split_overlap``.
    is_cut: bool = False
    is_rest: bool = False
    # What the last stops of the buses are called if these are on a loop that
    # leads to the way back. See ``complete_loop``.
    loop: frozenset[str] = frozenset()

    def __post_init__(self) -> None:
        self.roads = self.roads or [""] * len(self.points)
        self.arcs = [0.0]
        for a, b in zip(self.points, self.points[1:]):
            self.arcs.append(self.arcs[-1] + math.dist(a, b))
        self.keys = [stop.key for stop in self.stops]
        # Names of the stops that the trip has got its own ones of.
        self._apart = {
            stop.title for stop in self.stops if stop.is_apart
        } | {
            name
            for name in self.plan.splits
            if self.plan.is_apart(name, self.direction)
        }
        # Points on ordinary roads, and on expressways.
        self._indices = Index(), Index()
        for i, point in enumerate(self.points):
            self._indices[self.roads[i] != ""].add(point, (0, i))

    def reverse(self) -> Trip:
        """Return the same trip, read from the other end."""
        last, final = len(self.points) - 1, len(self.stops) - 1
        return Trip(
            self.plan,
            self.service,
            self.direction,
            not self.forward,
            [
                replace(stop, expressways=stop.expressways[::-1])
                for stop in reversed(self.stops)
            ],
            self.points[::-1],
            [last - spot for spot in reversed(self.spots)],
            {final - i for i in self.silent},
            self.roads[::-1],
            self.bridges,
            self.is_cut,
            self.is_rest,
            self.loop,
        )

    def cut(self, first: int, last: int) -> Trip:
        """Return the part between two stops."""
        start, end = self.spots[first], self.spots[last]
        return Trip(
            self.plan,
            self.service,
            self.direction,
            self.forward,
            self.stops[first : last + 1],
            self.points[start : end + 1],
            [spot - start for spot in self.spots[first : last + 1]],
            roads=self.roads[start : end + 1],
            bridges=self.bridges,
        )

    def extend(self, other: Trip) -> Trip:
        """Return this trip with another one behind it."""
        start = len(self.points)
        return Trip(
            self.plan,
            self.service,
            self.direction,
            self.forward,
            self.stops + other.stops,
            self.points + other.points,
            self.spots + [start + spot for spot in other.spots],
            roads=self.roads + other.roads,
            bridges=self.bridges,
        )

    def find_stretch(self, stop: int) -> range:
        """Return the points on expressways right after a stop."""
        start, end = self.spots[stop], self.spots[stop + 1]
        found = [i for i in range(start, end + 1) if self.roads[i]]
        return range(found[0], found[-1] + 1) if found else range(0)

    def find_motorway_stops(self) -> list[Position]:
        """Return the positions of the stops that are beside a motorway."""
        result = []
        for i in range(1, len(self.stops) - 1):
            before, after = self.find_stretch(i - 1), self.find_stretch(i)
            if not before or not after:
                continue
            road, arc = self.roads[before[-1]], self.arcs[self.spots[i]]
            if (
                road == self.roads[after[0]]
                and road in MOTORWAYS.values()
                and arc - self.arcs[before[-1]] < MOTORWAY_STOP
                and self.arcs[after[0]] - arc < MOTORWAY_STOP
            ):
                result.append(self.points[self.spots[i]])
        return result

    def add_virtual_stops(self, motorway_stops: list[Position]) -> Trip:
        """Return the trip with a virtual stop on every expressway.

        There is one before and one after each of the ``motorway_stops``, even
        if the buses do not stop there.
        """
        stops, spots, silent = [], [], set()
        for i, stop in enumerate(self.stops):
            if i in self.silent:
                silent.add(len(stops))
            stops.append(stop)
            spots.append(self.spots[i])
            if i + 1 == len(self.stops):
                break
            stretch = self.find_stretch(i)
            cuts = []
            for position in motorway_stops:
                nearest = min(
                    stretch,
                    key=lambda k: math.dist(self.points[k], position),
                    default=None,
                )
                if nearest is not None and (
                    math.dist(self.points[nearest], position)
                    < NEARLY_SAME_ROAD
                ):
                    cuts.append(nearest)
            cuts += [
                k
                for k in stretch[1:]
                if self.roads[k - 1] != self.roads[k]
                and not self.bridges.isdisjoint(self.roads[k - 1 : k + 1])
            ]
            bounds = [stretch.start, *sorted(set(cuts)), stretch.stop]
            for start, end in zip(bounds, bounds[1:]):
                roads = self.roads[start:end]
                names = tuple(
                    name
                    for name in dict.fromkeys(roads)
                    if name in self.bridges
                    or (name and roads.count(name) >= MIN_ON_ROAD)
                )
                places = [(names, (start + end) // 2)] if names else []
                if self.plan.has_single_roads:
                    # Each one is in the middle of its road.
                    places = []
                    joint = self.plan.joint_roads
                    for _, group in groupby(
                        names, lambda name: "" if name in joint else name
                    ):
                        same = tuple(group)
                        own = [k for k, r in enumerate(roads) if r in same]
                        places.append((same, start + own[len(own) // 2]))
                for names, spot in places:
                    stop = Stop(0, "", self.points[spot], "", names)
                    is_apart = self.plan.is_apart(stop.title, self.direction)
                    stops.append(replace(stop, is_apart=is_apart))
                    spots.append(spot)
        return Trip(
            self.plan,
            self.service,
            self.direction,
            self.forward,
            stops,
            self.points,
            spots,
            silent,
            self.roads,
            self.bridges,
            self.is_cut,
            self.is_rest,
            self.loop,
        )

    def is_along(self, stop: int, position: Position) -> bool:
        """Tell whether a place is on the expressway of a virtual stop."""
        spot = self.spots[stop]
        names = self.stops[stop].expressways
        return any(
            self.roads[i] in names
            and self.spots[stop - 1] <= i <= self.spots[stop + 1]
            for _, (_, i) in self._indices[1].near(position, NEARLY_SAME_ROAD)
        ) or math.dist(self.points[spot], position) <= SAME_STATION

    def may_pass(self, title: str, is_apart: bool) -> bool:
        """Tell whether a trip may pass a stop that it does not serve."""
        if self.plan.is_divided:
            return is_apart == (self.direction == BACK)
        if title not in self.plan.splits:
            return not is_apart
        return is_apart == (title in self._apart)

    def heading(self, i: int) -> Position:
        """Return the direction of the line at a point as a unit vector."""
        a = self.points[max(0, i - 2)]
        b = self.points[min(len(self.points) - 1, i + 2)]
        length = math.dist(a, b)
        if length == 0:
            return 0.0, 0.0
        return (b[0] - a[0]) / length, (b[1] - a[1]) / length

    def place(self, stop: int) -> tuple[Position, Position]:
        """Return where a stop is on the road, and the heading there."""
        spot = self.spots[stop]
        return self.points[spot], self.heading(spot)

    def find_passes(
        self,
        places: Iterable[tuple[Position, Position]],
        reach: float = SAME_ROAD,
        same_heading: float = SAME_HEADING,
        is_on_motorway: bool = False,
    ) -> list[float]:
        """Return the distances from the start at which a trip passes a node.

        ``places`` are the positions of the node on the road.
        """
        hits: dict[int, float] = {}
        if is_on_motorway:
            reach = NEARLY_SAME_ROAD
        for position, (x, y) in places:
            for distance, (_, i) in (
                hit
                for index in self._indices[: 1 + is_on_motorway]
                for hit in index.near(position, reach)
            ):
                dx, dy = self.heading(i)
                if x * dx + y * dy >= same_heading:
                    hits[i] = min(distance, hits.get(i, math.inf))
        visits: list[list[int]] = []
        for i in sorted(hits):
            if visits and self.arcs[i] - self.arcs[visits[-1][-1]] < PASS_GAP:
                visits[-1].append(i)
            else:
                visits.append([i])
        return [
            self.arcs[min(visit, key=lambda i: hits[i])] for visit in visits
        ]


def create_trip(plan: Service, service: int, direction: int) -> Trip:
    """Put the way of a bus together from the lines of a shape.

    Between stops that the lines do not connect, the way is a straight line.
    """
    stops, lines = plan.ways[direction]
    network = Network()
    located = []
    for line in lines:
        if len(line) > 1:
            number, trace = network.add(divide(line))
            spots = network.locate_stops(number, [s.position for s in stops])
            located.append((trace, spots))
    points: Line = []
    ends = [0]
    for i, (a, b) in enumerate(zip(stops, stops[1:])):
        parts = [
            trace[spots[i] : spots[i + 1] + 1]
            for trace, spots in located
            if spots[i] is not None and spots[i + 1] is not None
            and (direction, a.title) not in plan.straight
        ]
        part = min(parts, key=len, default=[])
        if not part:
            start = points[-1] if points else a.position
            part = divide([start, b.position])
        points += part
        ends.append(len(points) - 1)
    if not points:
        points = [stops[0].position]
    marked = []
    for i, stop in enumerate(stops):
        # On a circular line, the second visit is on the way back.
        is_back = len(plan.ways) == 1 and any(
            other.title == stop.title for other in stops[:i]
        )
        is_apart = plan.is_apart(stop.title, BACK if is_back else direction)
        marked.append(replace(stop, is_apart=is_apart))
    return Trip(plan, service, direction, True, marked, points, ends)


def fold(trip: Trip, may_be_open: bool) -> list[Trip]:
    """Divide a circular trip into the ways there and back.

    With ``may_be_open``, a trip that ends elsewhere is also divided if it goes
    back most of the way.

    The turning point is where most of the stops before are served again in
    the opposite order afterwards; if there are none, it is the farthest stop.
    Takes O(n^2) time and space for n stops.
    """
    stops, keys = trip.stops, trip.keys
    n = len(stops)
    if trip.plan.turn in keys:
        turn = keys.index(trip.plan.turn)
        return [trip.cut(0, turn), trip.cut(turn + 1, n - 1).reverse()]
    start = stops[0].position
    if n < 4:
        return [trip]
    # pairs[i][j]: most nested pairs of stops up to i and from j on.
    pairs = [[0] * (n + 1) for _ in range(n + 1)]
    for i in range(n):
        for j in range(n - 1, i, -1):
            same = keys[i] == keys[j] and (
                math.dist(stops[i].position, stops[j].position) < SAME_STATION
            )
            pairs[i + 1][j] = max(
                pairs[i][j], pairs[i + 1][j + 1], pairs[i][j + 1] + same
            )
    turn = max(
        range(1, n - 1),
        key=lambda k: (
            pairs[k + 1][k + 1],
            # Between the innermost pair, not on its first stop.
            pairs[k][k + 1],
            math.dist(stops[k].position, start),
        ),
    )
    is_closed = math.dist(start, stops[-1].position) < CLOSED
    is_repeated = 2 * pairs[turn + 1][turn + 1] >= MIN_FOLDED * n
    if not is_closed and not (may_be_open and is_repeated):
        return [trip]
    there = trip.cut(0, turn)
    if keys[turn] == keys[turn + 1]:
        return [there, trip.cut(turn + 1, n - 1).reverse()]
    back = trip.cut(turn, n - 1).reverse()
    back.silent.add(len(back.stops) - 1)
    return [there, back]


@dataclass
class Node:
    """Stops that are drawn as one."""

    key: str
    title: str  # Same, but without telling apart those of the same name.
    # Trip and stop.
    members: list[tuple[int, int]] = field(default_factory=list)
    # Where the trips stop on the road, and their headings there.
    places: list[tuple[Position, Position]] = field(default_factory=list)
    # The expressways, for virtual stops.
    expressways: tuple[str, ...] = ()
    is_on_motorway: bool = False
    # 1 where both sides of a loop meet at the right end of the line, -1 at the
    # left one.
    turns: int = 0

    def find_passes(
        self,
        trip: Trip,
        reach: float = SAME_ROAD,
        same_heading: float = SAME_HEADING,
    ) -> list[float]:
        """Return the distances from the start at which a trip passes."""
        if self.expressways:
            return []  # Such trips have the same virtual stop.
        if not trip.may_pass(self.title, self.key != self.title):
            return []
        return trip.find_passes(
            self.places, reach, same_heading, self.is_on_motorway
        )


@dataclass
class Link:
    """A node on the way of a trip."""

    node: Node
    arc: float  # Distance from the start.
    stop: int | None  # None if the trip only passes.


class Diagram:
    """The merged trips of several services."""

    def __init__(self, motorway_stops: list[Position]) -> None:
        self.motorway_stops = motorway_stops
        self.order: list[Node] = []
        self.trips: list[Trip] = []
        self.chains: list[list[Link]] = []

    def _rank(self) -> dict[int, int]:
        return {id(node): i for i, node in enumerate(self.order)}

    def align(self, trip: Trip) -> tuple[float, list[Link]]:
        """Find the nodes at which a trip stops, with the score of the match.

        Maximises the number of common stops, then of nodes on the same road,
        with both in the same order.
        """
        by_key: dict[str, list[int]] = defaultdict(list)
        for i, key in enumerate(trip.keys):
            by_key[key].append(i)
        # Rank, distance from the start, stop, score.
        events: list[tuple[int, float, int | None, float]] = []
        for rank, node in enumerate(self.order):
            for i in by_key.get(node.key, ()):
                position = trip.stops[i].position
                _, (x, y) = trip.place(i)
                distance, along = min(
                    (math.dist(position, place), -(x * dx + y * dy))
                    for place, (dx, dy) in node.places
                )
                is_shared = node.title in trip.plan.shared
                if (
                    distance <= SAME_STATION
                    or is_shared
                    or (node.expressways and self._share_road(node, trip, i))
                ):
                    distance = min(distance, SAME_STATION)
                    score = STOP_SCORE if along < -0.3 else STRAY_STOP_SCORE
                    score -= distance / SAME_STATION
                    score += STOP_SCORE * is_shared
                    arc = trip.arcs[trip.spots[i]]
                    events.append((rank, arc, i, score))
            for arc in node.find_passes(trip):
                events.append((rank, arc, None, PASS_SCORE))
        # Score so far, previous event, latest stop.
        best: list[tuple[float, int, int]] = []
        for k, (rank, arc, stop, score) in enumerate(events):
            total, origin, latest = 0.0, -1, -1
            for m in range(k):
                other = events[m]
                if other[0] >= rank or other[1] > arc or best[m][0] <= total:
                    continue
                if stop is not None and best[m][2] >= stop:
                    continue
                total, origin, latest = best[m][0], m, best[m][2]
            best.append(
                (total + score, origin, latest if stop is None else stop)
            )
        if not best:
            return 0.0, []
        k = max(range(len(best)), key=lambda i: best[i][0])
        score = best[k][0]
        links = []
        while k >= 0:
            rank, arc, stop, _ = events[k]
            if stop is not None:
                links.append(Link(self.order[rank], arc, stop))
            k = best[k][1]
        return score, links[::-1]

    def _share_road(self, node: Node, trip: Trip, stop: int) -> bool:
        """Tell whether two virtual stops belong to overlapping ways."""
        position = trip.stops[stop].position
        return any(trip.is_along(stop, place) for place, _ in node.places) or (
            any(self.trips[m].is_along(i, position) for m, i in node.members)
        )

    def _add_passes(self, trip: Trip, anchors: list[Link]) -> list[Link]:
        """Add the nodes that a trip passes between those where it stops."""
        ranks = self._rank()
        chain: list[Link] = []
        bounds = [None, *anchors, None]
        for a, b in zip(bounds, bounds[1:]):
            first = ranks[id(a.node)] + 1 if a else 0
            last = ranks[id(b.node)] if b else len(self.order)
            low = a.arc - SLACK if a else -math.inf
            high = b.arc + SLACK if b else math.inf
            found = [
                Link(node, arc, None)
                for node in self.order[first:last]
                for arc in node.find_passes(trip)
                if low <= arc <= high
            ]
            chain += self._sort_passes(found, ranks)
            if b:
                chain.append(b)
        return chain

    @staticmethod
    def _sort_passes(found: list[Link], ranks: dict[int, int]) -> list[Link]:
        """Return the longest sequence of nodes that is (nearly) in order."""
        best: list[tuple[int, float, int]] = []
        for k, link in enumerate(found):
            count, error, origin = 0, 0.0, -1
            for m in range(k):
                other = found[m]
                back = other.arc - link.arc
                if ranks[id(other.node)] == ranks[id(link.node)]:
                    continue
                if back > SLACK:
                    continue
                key = best[m][0], best[m][1] - max(0.0, back)
                if key > (count, error):
                    count, error, origin = *key, m
            best.append((count + 1, error, origin))
        if not best:
            return []
        k = max(range(len(best)), key=lambda i: best[i][:2])
        result = []
        while k >= 0:
            result.append(found[k])
            k = best[k][2]
        return result[::-1]

    def add(self, trip: Trip) -> None:
        """Merge a trip into the diagram."""
        _, anchors = self.align(trip)
        chain = self._add_passes(trip, anchors)
        number = len(self.trips)
        known = {link.stop: link for link in anchors}
        for i in range(len(trip.stops)):
            link = known.get(i)
            if link is None:
                link = self._insert(trip, i, chain)
            link.node.members.append((number, i))
            link.node.places.append(trip.place(i))
        self.trips.append(trip)
        self.chains.append(chain)

    def _insert(self, trip: Trip, stop: int, chain: list[Link]) -> Link:
        """Create a node for a stop, on the way of the trips there."""
        ranks = self._rank()
        arc = trip.arcs[trip.spots[stop]]
        # After the previous stop, and after what the trip passes before.
        at = next(
            (
                k + 1
                for k in range(len(chain) - 1, -1, -1)
                if (
                    chain[k].arc <= arc
                    if chain[k].stop is None
                    else chain[k].stop < stop
                )
            ),
            0,
        )
        following = next(
            (k for k, c in enumerate(chain) if c.stop and c.stop > stop),
            len(chain),
        )
        at = min(at, following)
        low = ranks[id(chain[at - 1].node)] if at > 0 else -1
        high = ranks[id(chain[at].node)] if at < len(chain) else len(ranks)
        place = trip.place(stop)
        own = trip.stops[stop]
        node = Node(
            own.key,
            own.title,
            places=[place],
            expressways=own.expressways,
            is_on_motorway=any(
                math.dist(place[0], position) < 1.0
                for position in self.motorway_stops
            ),
        )
        passing = []
        for other, links in zip(self.trips, self.chains):
            spot = self._find_gap(
                node.find_passes(other), links, ranks, low, high
            )
            if spot is None:
                continue
            k, passed = spot
            if k > 0:
                low = max(low, ranks[id(links[k - 1].node)])
            if k < len(links):
                high = min(high, ranks[id(links[k].node)])
            passing.append((links, k, passed))
        # A new branch starts right after its origin. One without any origin
        # ends right before the place that it leads to.
        if own.title in trip.plan.late or (low == -1 and high < len(ranks)):
            low = high - 1
        node.places.clear()  # Added by the caller.
        self.order.insert(low + 1, node)
        for links, k, passed in passing:
            links.insert(k, Link(node, passed, None))
        link = Link(node, arc, stop)
        chain.insert(at, link)
        return link

    @staticmethod
    def _find_gap(
        passes: list[float],
        links: list[Link],
        ranks: dict[int, int],
        low: int,
        high: int,
    ) -> tuple[int, float] | None:
        """Find where a new node fits into another trip.

        The node has to come after the rank ``low`` and before ``high``.
        Returns the position in ``links`` and the distance from the start.
        """
        best = None
        for arc in passes:
            for k in range(len(links) + 1):
                before = links[k - 1] if k > 0 else None
                after = links[k] if k < len(links) else None
                if before and ranks[id(before.node)] >= high:
                    break
                if after and ranks[id(after.node)] <= low:
                    continue
                error = max(
                    0.0,
                    before.arc - arc if before else 0.0,
                    arc - after.arc if after else 0.0,
                )
                if error <= SLACK and (best is None or error < best[0]):
                    best = error, k, arc
        return best and best[1:]

    def join_ends(self) -> None:
        """Connect the ends of the two directions where the buses turn."""
        ranks = self._rank()
        pairs = defaultdict(list)
        for trip, chain in zip(self.trips, self.chains):
            if not trip.is_rest:
                pairs[trip.service].append((trip, chain))
        for parts in pairs.values():
            there = [chain for trip, chain in parts if trip.forward]
            back = [chain for trip, chain in parts if not trip.forward]
            if len(there) != 1 or len(back) != 1:
                continue
            trips = [trip for trip, _ in parts]
            for end in (0, -1):
                if not any(
                    is_cut_at(trip, end) or find_loop_at(trip, end)
                    for trip in trips
                ):
                    plan = trips[0].plan
                    self._join(there[0], back[0], end, ranks, plan)

    @staticmethod
    def _join(
        one: list[Link],
        two: list[Link],
        end: int,
        ranks: dict[int, int],
        plan: Service,
    ) -> None:
        """Let the chain that ends earlier also reach the end of the other."""
        a, b = one[end].node, two[end].node
        if any(link.node is a for link in two) or any(
            link.node is b for link in one
        ):
            return
        if plan.is_divided or not plan.loose_ends.isdisjoint(
            (a.title, b.title)
        ):
            return
        distance = min(
            math.dist(p, q) for p, _ in a.places for q, _ in b.places
        )
        if distance > JOINED_ENDS:
            return
        one_is_shorter = (ranks[id(a)] < ranks[id(b)]) == (end == -1)
        chain, goal = (one, b) if one_is_shorter else (two, a)
        link = Link(goal, chain[end].arc, None)
        if end == 0:
            chain.insert(0, link)
        else:
            chain.append(link)

    def open_circle(self, service: int) -> None:
        """Keep both halves of a circular line apart.

        Takes out the nodes that the buses pass on one half but serve on the
        other one, so that they become a ring. Other services on the same road
        as the first half then skip them, too. Takes O(n) time for n links in
        all chains.
        """
        halves = [
            (trip, chain)
            for trip, chain in zip(self.trips, self.chains)
            if trip.service == service
        ]
        if len(halves) != 2:
            return
        for (_, chain), (trip, other) in (halves, halves[::-1]):
            served = {
                id(link.node)
                for link in other
                if link.stop is not None and link.stop not in trip.silent
            }
            passed = {
                id(link.node)
                for link in chain
                if link.stop is None and id(link.node) in served
            }
            chain[:] = [link for link in chain if id(link.node) not in passed]
            left = {id(link.node) for link in chain}
            for links in self.chains:
                if links is other:
                    continue
                links[:] = [
                    link
                    for i, link in enumerate(links)
                    if link.stop is not None
                    or id(link.node) not in passed
                    or not 0 < i < len(links) - 1
                    or id(links[i - 1].node) not in left
                    or id(links[i + 1].node) not in left
                ]

    def close_loops(self) -> None:
        """Let both directions meet beyond the last stops of a loop.

        At many ends of the lines, the buses run around some blocks, and the
        last stop is only on one side of that. A turning point without a name
        then connects both sides. Services that turn between the same stops
        share it.
        """
        for end in (0, -1):
            # Last nodes, chains that turn there, and whether both sides have
            # got their own last stop.
            loops: list[tuple[list[Node], list[list[Link]], bool]] = []
            for m, n in self._pair_ways():
                tips = [self.chains[m][end].node, self.chains[n][end].node]
                kind = self._find_loop(m, n, end)
                if kind is None:
                    continue
                chains = [self.chains[m], self.chains[n]]
                rest = []
                for loop in loops:
                    if any(a is b for a in tips for b in loop[0]):
                        tips = loop[0] + tips
                        chains = loop[1] + chains
                        kind = loop[2] and kind
                    else:
                        rest.append(loop)
                loops = [*rest, (tips, chains, kind)]
            for tips, chains, is_open in loops:
                self._add_turn(tips, chains, end, is_open)

    def _pair_ways(self) -> list[tuple[int, int]]:
        """Return the two directions of every service, or of its circles."""
        pairs = []
        for way in (
            lambda trip: trip.service,
            lambda trip: (trip.service, trip.direction),
        ):
            groups: dict[Any, list[int]] = defaultdict(list)
            for number, trip in enumerate(self.trips):
                if not trip.is_rest:
                    groups[way(trip)].append(number)
            for numbers in groups.values():
                # With a given turning point, one way may be in two parts.
                is_split = self.trips[numbers[0]].plan.turn != ""
                if len(numbers) != 2 and not (is_split and len(numbers) == 3):
                    continue
                for pair in zip(numbers, numbers[1:]):
                    m, n = sorted(
                        pair, key=lambda i: not self.trips[i].forward
                    )
                    if (
                        self.trips[m].forward
                        and not self.trips[n].forward
                        and (m, n) not in pairs
                    ):
                        pairs.append((m, n))
        return pairs

    def _find_loop(self, m: int, n: int, end: int) -> bool | None:
        """Tell whether two trips form a loop at one end.

        Returns None if they do not, or else whether each of them has got its
        own way there. Removes a common last node that only one trip serves
        from the other one.
        """
        if any(is_cut_at(self.trips[number], end) for number in (m, n)):
            return None  # The loop is complete already.
        one, two = self.chains[m], self.chains[n]
        plan = self.trips[m].plan
        if plan.is_divided or not plan.open_ends.isdisjoint(
            (one[end].node.title, two[end].node.title)
        ):
            return None
        if plan.is_joined and one[end].node is two[end].node:
            return None
        if plan.turn and plan.turn in (
            one[end].node.title,
            two[end].node.title,
        ):
            return True
        for number, chain in ((m, two), (n, one)):
            loop = find_loop_at(self.trips[number], end)
            if loop:
                # The way back starts behind all of these stops.
                chain[:] = [
                    link
                    for link in chain
                    if link.stop is not None or link.node.key not in loop
                ]
                return False
        a, b = one[end], two[end]
        if a.node is b.node:
            is_served = [
                link.stop is not None
                and link.stop not in self.trips[number].silent
                for number, link in ((m, a), (n, b))
            ]
            if all(is_served) or min(len(one), len(two)) < 2:
                return None  # A terminus.
            near = -2 if end == -1 else 1
            is_line = any(link.node is one[near].node for link in two) and any(
                link.node is two[near].node for link in one
            )
            is_loop = a.node.title in map(normalize, plan.loops)
            if is_line and not is_loop and not self._leaves(m, n, end):
                return None
            (two if is_served[0] else one).pop(end)
            return True
        gap = min(
            math.dist(p, q)
            for p, _ in a.node.places
            for q, _ in b.node.places
        )
        if gap > LOOP_GAP:
            return None
        for tip, chain in ((a, two), (b, one)):
            for link in chain:
                if link.node is tip.node:
                    # One trip ends where the loop of the other one begins.
                    length = abs(chain[end].arc - link.arc)
                    is_loop = (
                        length >= MIN_DETOUR_RATIO * gap
                        and length - gap >= MIN_DETOUR
                    )
                    return False if is_loop else None
        return True

    def _leaves(self, m: int, n: int, end: int) -> bool:
        """Tell whether two trips take different roads to a common end."""
        near = -2 if end == -1 else 1
        ways = []
        for number in (m, n):
            trip, chain = self.trips[number], self.chains[number]
            if chain[end].stop is None:
                return False  # Its way is unknown.
            low, high = sorted((chain[near].arc, chain[end].arc))
            ways.append(
                [
                    point
                    for point, arc in zip(trip.points, trip.arcs)
                    if low <= arc <= high
                ]
            )
        return any(
            min(math.dist(point, other) for other in self.trips[number].points)
            > NEARLY_SAME_ROAD
            for way, number in zip(ways, (n, m))
            for point in way
        )

    def _add_turn(
        self,
        tips: list[Node],
        chains: list[list[Link]],
        end: int,
        is_open: bool,
    ) -> None:
        """Connect the ends of some trips by a turning point."""
        ranks = self._rank()
        own = [ranks[id(tip)] for tip in tips]
        turn = Node("", "", places=[], turns=1 if end == -1 else -1)
        at = max(own) + 1 if end == -1 else min(own)
        for chain in chains:
            link = Link(turn, chain[end].arc, None)
            if all(other.node is not turn for other in chain):
                chain.insert(len(chain) if end == -1 else 0, link)
        for chain in self.chains if is_open else []:
            # Other services that continue there.
            for k in range(1, len(chain)):
                a, b = chain[k - 1].node, chain[k].node
                if a is turn or b is turn:
                    break
                tip = a if end == -1 else b
                if ranks[id(a)] < at <= ranks[id(b)] and any(
                    tip is other for other in tips
                ):
                    chain.insert(k, Link(turn, chain[k].arc, None))
                    break
        self.order.insert(at, turn)

    def straighten(self) -> None:
        """Remove branches without stops along (nearly) the same road."""
        for trip, chain in zip(self.trips, self.chains):
            k = 1
            while k < len(chain):
                a, b = chain[k - 1], chain[k]
                between = self._find_between(trip, a, b)
                chain[k:k] = between
                k += len(between) + 1

    def _find_between(self, trip: Trip, a: Link, b: Link) -> list[Link]:
        """Return the nodes between two others that a trip nearly passes."""
        for links in self.chains:
            nodes = [link.node for link in links]
            first = next((i for i, n in enumerate(nodes) if n is a.node), None)
            last = next((i for i, n in enumerate(nodes) if n is b.node), None)
            if first is None or last is None or last - first < 2:
                continue
            result = []
            for node in nodes[first + 1 : last]:
                arcs = node.find_passes(trip, NEARLY_SAME_ROAD, 0.0)
                arcs = [
                    arc
                    for arc in arcs
                    if a.arc - SLACK <= arc <= b.arc + SLACK
                ]
                if not arcs:
                    break
                result.append(Link(node, min(arcs), None))
            else:
                return result
        return []

    def join_roads(self) -> None:
        """Let the trips pass stops that are given to be on the same road."""
        ranks = self._rank()
        for trip, chain in zip(self.trips, self.chains):
            names = trip.plan.same_road
            if names.isdisjoint(link.node.title for link in chain):
                continue
            for node in self.order:
                if node.title not in names or any(
                    link.node is node for link in chain
                ):
                    continue
                at = bisect_left(
                    chain, ranks[id(node)], key=lambda c: ranks[id(c.node)]
                )
                if 0 < at < len(chain):
                    arc = (chain[at - 1].arc + chain[at].arc) / 2
                    chain.insert(at, Link(node, arc, None))

    def leave_branches(self) -> None:
        """Take out the stops that are given to be on another branch.

        Takes O(n) time for n links in all chains.
        """
        for trip, chain in zip(self.trips, self.chains):
            names = trip.plan.not_passed
            chain[:] = [
                link
                for link in chain
                if link.stop is not None or link.node.title not in names
            ]

    def shorten_loops(self) -> None:
        """Let some services turn before the end of the loop of the others.

        Their way there then does not lead to the turning point, but to a
        place without a name on the way back of the others. Only for loops at
        the right end. Takes O(s n) time for s such services and n links.
        """
        for m, n in self._pair_ways():
            there, back = self.chains[m], self.chains[n]
            turn = back[-1].node
            if not self.trips[m].plan.is_short or there[-1].node is not turn:
                continue
            joint = Node("", "", places=[], turns=turn.turns)
            self.order.insert(self._rank()[id(turn)], joint)
            origin = back[-2].node
            for trip, chain in zip(self.trips, self.chains):
                if chain[-1].node is not turn:
                    continue
                link = Link(joint, chain[-1].arc, None)
                if trip.plan.is_short:
                    chain[-1] = link
                elif chain[-2].node is origin:
                    chain.insert(-1, link)

    def meet_behind(self, title: str) -> None:
        """Let all trips meet in one place behind a stop.

        The place does not have a name. Trips that end before or start behind
        it stay the same. Takes O(n) time for n links in all chains.
        """
        ranks = self._rank()
        at = next(
            (i for i, node in enumerate(self.order) if node.title == title),
            None,
        )
        if at is None:  # The source may have changed.
            print(f"No place to meet behind {title}")
            return
        joint = Node("", "", places=[], turns=1)
        for chain in self.chains:
            k = bisect_left(chain, at + 1, key=lambda c: ranks[id(c.node)])
            if 0 < k < len(chain):
                arc = (chain[k - 1].arc + chain[k].arc) / 2
                chain.insert(k, Link(joint, arc, None))
        self.order.insert(at + 1, joint)

    def _find_motorway(self, node: Node) -> dict[str, float]:
        """Return the motorway beside a stop as the only option."""
        for number, stop in node.members:
            trip = self.trips[number]
            before = trip.find_stretch(stop - 1) if stop > 0 else range(0)
            if before:
                return {trip.roads[before[-1]]: 1.0}
        return {}

    def name_roads(self, roads: RoadMap) -> list[str]:
        """Return the road of every node, in order, or "" if it is unknown.

        Near corners, several roads are possible. There, those of the
        neighbouring stops decide.
        """
        ranks = self._rank()
        around: list[set[int]] = [set() for _ in self.order]
        for chain in self.chains:
            for a, b in zip(chain, chain[1:]):
                i, j = ranks[id(a.node)], ranks[id(b.node)]
                around[i].add(j)
                around[j].add(i)
        options = []
        for node in self.order:
            if node.expressways:
                options.append({})
                continue
            if node.is_on_motorway:
                options.append(self._find_motorway(node))
                continue
            scores: dict[str, float] = defaultdict(float)
            for place, heading in node.places:
                for road, cost in roads.find(place, heading).items():
                    scores[road] += max(1.0, 60.0 - cost)
            if not scores:
                for trip, stop in node.members:
                    road = self.trips[trip].stops[stop].road
                    if road:
                        scores[road] += 1.0
            options.append(
                {r: s / len(node.places) for r, s in sorted(scores.items())}
            )
        chosen = [
            max(option, key=option.__getitem__) if option else ""
            for option in options
        ]
        for _ in range(4):
            for i, option in enumerate(options):
                if len(option) > 1:
                    near = [chosen[j] for j in around[i]]
                    chosen[i] = max(
                        option,
                        key=lambda road: option[road]
                        + 24 * min(2, near.count(road)),
                    )
        return chosen


def group_services(
    routes: Sequence[str], services: Iterable[Service]
) -> list[tuple[str, list[Service]]]:
    """Return title and services of all diagrams, in the order of the routes.

    Routes that only share their number but no roads, get their own diagrams.
    The first route of a diagram is its main line.
    """
    families: dict[str, dict[int, list[Service]]] = defaultdict(dict)
    for service in services:
        route = routes[service.route]
        is_separate = route in SEPARATE_ROUTES
        name = SHARED_DIAGRAMS.get(route) or family_of(route)
        family = families[route if is_separate else name]
        family.setdefault(service.route, []).append(service)
    result = []
    for title, members in families.items():
        groups: list[tuple[set[str], list[int]]] = []
        for route, own in members.items():
            keys = {
                normalize(stop.name)
                for service in own
                for stops, _ in service.ways.values()
                for stop in stops
            }
            joined = [route]
            rest = []
            for others, indices in groups:
                if len(keys & others) >= MIN_SHARED:
                    keys |= others
                    joined = indices + joined
                else:
                    rest.append((others, indices))
            groups = [*rest, (keys, joined)]
        for _, indices in groups:
            indices.sort(key=lambda i: (routes[i] not in MAIN_ROUTES, i))
            name = routes[indices[0]] if len(indices) == 1 else title
            result.append((name, [s for i in indices for s in members[i]]))
    return sorted(result, key=lambda item: min(s.route for s in item[1]))


def is_cut_at(trip: Trip, end: int) -> bool:
    """Tell whether the last stops of a trip are missing at one end of it."""
    return trip.is_cut and trip.forward == (end == -1)


def find_loop_at(trip: Trip, end: int) -> frozenset[str]:
    """Return the names of the stops on a given loop at one end of a trip."""
    return trip.loop if trip.forward == (end == -1) else frozenset()


def complete_loop(
    there: Trip, back: Trip, names: frozenset[str]
) -> tuple[Trip, Trip] | None:
    """Put all stops of a loop at the end of a line on the way there.

    The source divides such loops anywhere between the two directions, or even
    leaves out that the buses turn there. ``names`` are the stops on the loop.
    Both trips are in driving order. Returns None if they do not meet on this
    loop. Takes O(n) time for n points and stops.
    """
    loop = frozenset(map(normalize, names))
    count = 0  # Stops on the loop that the way back starts with.
    while count < len(back.stops) - 2 and back.keys[count] in loop:
        count += 1
    own = 0  # Those that the way there ends with.
    while own < len(there.stops) - 2 and there.keys[-1 - own] in loop:
        own += 1
    if count + own == 0:
        return None
    if count:
        # The same stop may end one way and start the other one.
        first = int(back.keys[0] == there.keys[-1])
        if first < count:
            there = there.extend(back.cut(first, count - 1))
        start = back.spots[count - 1]
        points, roads = back.points[start:], back.roads[start:]
        offset = -start
    else:
        # The first stop is farther along. Until there, the buses take the road
        # on which they came.
        last = there.spots[-1 - own]
        position = back.points[0]
        nearest = min(
            range(last + 1),
            key=lambda i: math.dist(there.points[i], position),
        )
        points = there.points[nearest : last + 1][::-1] + back.points
        roads = there.roads[nearest : last + 1][::-1] + back.roads
        offset = last + 1 - nearest
    rest = Trip(
        back.plan,
        back.service,
        back.direction,
        back.forward,
        back.stops[count:],
        points,
        [spot + offset for spot in back.spots[count:]],
        roads=roads,
        bridges=back.bridges,
        loop=back.loop,  # There may be another loop at the other end.
    )
    return replace(there, loop=loop), rest


def start_at(trip: Trip, stop: Stop) -> Trip:
    """Let a trip come from a stop that it does not serve.

    Takes O(n) time for n points and stops.
    """
    way = divide([stop.position, trip.points[0]])
    return replace(
        trip,
        stops=[stop, *trip.stops],
        points=way + trip.points,
        spots=[0, *(spot + len(way) for spot in trip.spots)],
        silent={0} | {i + 1 for i in trip.silent},
        roads=[""] * len(way) + trip.roads,
    )


def join_circle(ways: dict[int, Trip], start: str) -> dict[int, Trip]:
    """Join the two directions of a circular line to one trip.

    It starts and ends at the stop ``start``. Returns the same ways if they do
    not form such a circle. Takes O(n) time for n points and stops.
    """
    key = normalize(start)
    for first, second in ((0, 1), (1, 0)):
        if len(ways) != 2:
            break
        there, back = ways[first], ways[second]
        if there.keys[0] == key == back.keys[-1]:
            # The same stop may end one way and start the other one.
            skipped = int(there.keys[-1] == back.keys[0])
            rest = back.cut(skipped, len(back.stops) - 1)
            return {first: there.extend(rest)}
    return ways


def split_overlap(trip: Trip, other: Trip) -> list[Trip]:
    """Split off the last stops of a trip if the other direction repeats them.

    On some loops at the end of a line, both directions contain the same stops
    in the same order: the buses arrive on the loop, and start there again.
    So the last stops belong to the other line. The same is possible within one
    circular trip, as both arguments. Takes O(n^2) time for n stops.
    """
    last = len(trip.stops) - 1
    for first in range(2, last):
        count = last - first + 1
        for start in range(1 if trip is other else MAX_EARLIER + 1):
            if trip.keys[first:] != other.keys[start : start + count]:
                continue
            is_same = True
            for i in range(count):
                place, (x, y) = trip.place(first + i)
                place_2, (x_2, y_2) = other.place(start + i)
                if math.dist(place, place_2) > SAME_STATION:
                    is_same = False
                elif i < count - 1 and x * x_2 + y * y_2 < 0.3:
                    is_same = False
            if is_same:
                return [
                    replace(trip.cut(0, first), is_cut=True),
                    replace(trip.cut(first, last), silent={0}, is_rest=True),
                ]
    return [trip]


def refold(diagram: Diagram, trips: list[Trip]) -> list[Trip]:
    """Let a circular service turn at the same place as the ones before.

    ``trips`` are its two directions. If the first one ends where the second
    one starts, any other stop could be the turning point, too. This is only
    worth trying where stops of the diagram are out of reach.
    """
    known = {node.key for node in diagram.order}
    best = sum(diagram.align(trip)[0] for trip in trips) + MIN_GAIN
    result = trips
    for a, b in (trips, trips[::-1]):
        for is_turned in (False, True):  # The left end is another option.
            one, two = (a.reverse(), b.reverse()) if is_turned else (a, b)
            distance = math.dist(
                one.stops[-1].position, two.stops[-1].position
            )
            if one.keys[-1] == two.keys[-1] or distance > JOINED_ENDS:
                continue
            _, links = diagram.align(a)
            last = len(one.stops) - 1
            matched = {
                last - link.stop if is_turned else link.stop for link in links
            }
            missed = [
                i
                for i, key in enumerate(one.keys)
                if key in known
                and i not in matched
                and not one.stops[i].expressways
            ]
            if len(missed) < MIN_MISSED:
                continue
            for turn in (i - 1 for i in missed if 1 < i <= last):
                if one.stops[turn].expressways:
                    continue
                rest = one.cut(turn + 1, last).reverse()
                options = [one.cut(0, turn), two.extend(rest)]
                if is_turned:
                    options = [trip.reverse() for trip in options]
                score = sum(diagram.align(trip)[0] for trip in options)
                if score > best:
                    best, result = score, options
    return result


def create_trips(
    services: Sequence[Service], expressways: ExpresswayMap
) -> list[dict[int, Trip]]:
    """Return the trips of all services by direction, with the expressways."""
    result = []
    for number, service in enumerate(services):
        trips = {}
        for direction in service.ways:
            trip = create_trip(service, number, direction)
            for i, (start, end) in enumerate(zip(trip.spots, trip.spots[1:])):
                way = trip.stops[i].title, trip.stops[i + 1].title
                roads = expressways.find(trip.points[start : end + 1])
                given = service.given_roads.get(way)
                if given:
                    count = end - start + 1
                    roads = [
                        given[k * len(given) // count] for k in range(count)
                    ]
                if roads and way not in service.ordinary:
                    trip.roads[start : end + 1] = roads
            for name in service.bridges:
                for i in expressways.find_bridge(trip.points, name):
                    trip.roads[i] = name
            trip.bridges = service.bridges
            # Makes the indices again.
            trips[direction] = replace(trip)
        result.append(trips)
    return result


def build_diagram(
    services: Sequence[Service], expressways: ExpresswayMap
) -> Diagram:
    """Merge all trips of the services."""
    whole = create_trips(services, expressways)
    motorway_stops = [
        position
        for trips in whole
        for trip in trips.values()
        for position in trip.find_motorway_stops()
    ]
    diagram = Diagram(motorway_stops)
    # The longest one of the first route sets the direction of reading.
    ranking = sorted(
        range(len(services)),
        key=lambda i: (
            services[i].route != services[0].route,
            -sum(len(stops) for stops, _ in services[i].ways.values()),
            i,
        ),
    )
    for number in ranking:
        ways = whole[number]
        # What to prefer for the next way.
        forward = not services[number].is_flipped
        trips: list[Trip] = []
        rests: list[Trip] = []
        loops = services[number].loops
        has_turn = services[number].turn != "" and len(ways) == 2
        has_loop = services[number].turn != ""
        if services[number].is_divided:
            has_loop = True
        if services[number].is_whole and len(ways) == 2:
            there, back = ways.values()
            ways = {there.direction: there.extend(back)}
        if services[number].start:
            ways = join_circle(ways, services[number].start)
            has_loop = len(ways) == 1
        if services[number].is_joined and len(ways) == 2:
            there, back = ways.values()
            ways[back.direction] = start_at(back, there.stops[-1])
        if loops and len(ways) == 2:
            for a, b in (list(ways), list(ways)[::-1]):
                completed = complete_loop(ways[a], ways[b], loops)
                if completed:
                    ways[a], ways[b] = completed
                    has_loop = True
        is_folded = not (
            services[number].is_divided or services[number].is_whole
        )
        if has_loop or not is_folded:
            pass  # The ends are known already.
        elif len(ways) == 2 and all(
            len(fold(trip, may_be_open=False)) == 1 for trip in ways.values()
        ):
            for a, b in ((0, 1), (1, 0)):
                directions = list(ways)
                parts = split_overlap(
                    ways[directions[a]], ways[directions[b]]
                )
                if len(parts) == 2:
                    ways[directions[a]] = parts[0]
                    rests.append(parts[1])
                    break
        elif len(ways) == 1:
            direction, trip = next(iter(ways.items()))
            parts = split_overlap(trip, trip)
            if len(parts) == 2:
                ways[direction] = parts[0]
                rests.append(parts[1])
        for index, trip in enumerate(ways.values()):
            # The way back is another trip, if there is one.
            parts = [
                part.add_virtual_stops(motorway_stops)
                for part in (
                    fold(trip, may_be_open=len(ways) == 1)
                    if is_folded
                    else [trip]
                )
            ]
            options = [parts, [part.reverse() for part in parts]]
            if not forward:
                options.reverse()
            # Some routes only run into the city in both "directions".
            scores = [
                sum(diagram.align(part)[0] for part in option)
                for option in options
            ]
            is_given = index > 0 and services[number].is_opposed
            chosen = options[scores[1] > scores[0] and not is_given]
            trips += chosen
            # Next to the way back is what comes after the turning point.
            forward = not chosen[-has_turn].forward
            if not diagram.trips:  # The way back depends on the first one.
                diagram.add(trips.pop(0))
        if (
            len(trips) == 2
            and trips[0].forward != trips[1].forward
            and not rests
            and not has_loop
        ):
            trips = refold(diagram, trips)
        for trip in trips:
            diagram.add(trip)
        for rest in rests:
            rest = rest.add_virtual_stops(motorway_stops)
            diagram.add(
                max(
                    (rest, rest.reverse()),
                    key=lambda option: diagram.align(option)[0],
                )
            )
    diagram.join_ends()
    diagram.straighten()
    diagram.join_roads()
    diagram.leave_branches()
    for number, service in enumerate(services):
        if service.start:
            diagram.open_circle(number)
    diagram.close_loops()
    diagram.shorten_loops()
    for title in sorted({service.meeting for service in services} - {""}):
        diagram.meet_behind(title)
    return diagram


def find_straight_lines(
    stops: Iterable[str],
    names: Sequence[str],
    trips: Sequence[Sequence[int]],
) -> list[list[int]]:
    """Return the lines in ``STRAIGHT_LINES`` as pairs of nodes.

    One of both is a turning point. Takes O(n m) time for n nodes in all trips
    and m given stops.
    """
    result: list[list[int]] = []
    for name in stops:
        for _, *codes in trips:
            for one, two in zip(codes, codes[1:]):
                for stop, turn in ((one, two), (two, one)):
                    is_found = names[stop >> 1] == name and stop & 1
                    line = [one >> 1, two >> 1]
                    if is_found and not names[turn >> 1]:
                        if line not in result:
                            result.append(line)
    return result


def find_rows(
    rows: Iterable[Sequence[str]],
    names: Sequence[str],
    trips: Sequence[Sequence[int]],
) -> list[list[int]]:
    """Return the nodes of the lines that are given in ``ROWS``.

    Of several nodes with the same name, the first one is taken that is not
    yet in the same line. The start or end of a line is -1, and the line
    without stops that leaves node i is -2 - i. Takes O(n m) time for n nodes
    in all trips and m given names.
    """
    following = {
        (one >> 1, two >> 1)
        for _, *codes in trips
        for one, two in zip(codes, codes[1:])
    }
    directions: list[set[int]] = [set() for _ in names]
    for forward, *codes in trips:
        for code in codes:
            if code & 1 or names[code >> 1].startswith("（"):
                directions[code >> 1].add(forward)
    arrows = {"→": {1}, "←": {0}}
    result = []
    for row in rows:
        nodes = []
        for text in row:
            if text == "|":
                nodes.append(-1)
                continue
            if text == "↩":
                nodes.append(
                    next(
                        i
                        for i, other in enumerate(names)
                        if not other and (nodes[-1], i) in following
                    )
                )
                continue
            arrow = arrows.get(text[-1])
            name = text[:-1] if arrow or text[-1] == "…" else text
            node = next(
                i
                for i, other in enumerate(names)
                if other == name
                and arrow in (None, directions[i])
                and i not in nodes
            )
            nodes.append(-2 - node if text[-1] == "…" else node)
        result.append(nodes)
    return result


def describe_diagram(
    title: str,
    routes: Sequence[str],
    services: Sequence[Service],
    diagram: Diagram,
    roads: RoadMap,
) -> tuple[list[Any], list[list[list[int]]]]:
    """Return a diagram for the page, and the stop IDs of its trips.

    The diagram is [title, names, roads, road of every node, services]. The
    road of virtual stops is -1. Where both sides of a loop meet, the name is
    empty and the road is -2 at the right end of the line, or -3 at the left
    one. Every service is [route, label, variant, trips], and every trip starts
    with 1 if it runs from left to right, or else 0, followed by its nodes in
    the order of reading: twice the index of the node, plus 1 if the buses stop
    there. The stop IDs are listed by service and trip, in the order of the
    nodes.

    Some diagrams also have a list with corrections of the layout: the lines
    from top to bottom, as lists of some nodes that follow each other there
    (see ``find_rows``), the texts for branches, as [services, text], 1 if
    there are no others for single variants, 1 if branches on the left are as
    short as possible, and the lines to turning points that are to be straight
    (see ``find_straight_lines``).
    """
    ranks = {id(node): i for i, node in enumerate(diagram.order)}
    names = []
    for node in diagram.order:
        if node.turns:
            names.append("")
            continue
        trip, i = node.members[0]
        stop = diagram.trips[trip].stops[i]
        names.append(
            f"（{'、'.join(stop.expressways)}）"
            if stop.expressways
            else stop.name
        )
    entries: list[list[Any]] = [
        [service.route, service.label, service.variant, []]
        for service in services
    ]
    ids: dict[int, list[list[int]]] = defaultdict(list)
    for trip, chain in zip(diagram.trips, diagram.chains):
        nodes, own = [], []
        for link in chain:
            stops = (
                link.stop is not None
                and link.stop not in trip.silent
                and not link.node.expressways
            )
            nodes.append(2 * ranks[id(link.node)] + stops)
            if stops:
                # See ``split_routes`` in ``build_stops.py``.
                own.append(abs(trip.stops[link.stop].id))
        entries[trip.service][3].append([int(trip.forward), *nodes])
        ids[trip.service].append(own)
    chosen = diagram.name_roads(roads)
    texts = sorted(set(chosen))
    turns = {1: -2, -1: -3}
    indices = [
        turns.get(node.turns)
        or (-1 if node.expressways else texts.index(road))
        for node, road in zip(diagram.order, chosen)
    ]
    entry = [title, names, texts, indices, entries]
    route = routes[services[0].route]
    trips = [trip for service in entries for trip in service[3]]
    try:
        rows = find_rows(ROWS.get(route, ()), names, trips)
    except StopIteration:  # The source may have changed.
        print(f"Nothing known about some lines of {route}")
        rows = []
    labels = [
        [[i for i, s in enumerate(services) if s.label in variants], text]
        for variants, text in BRANCH_LABELS.get(route, {}).items()
    ]
    flags = [int(route in table) for table in (ONLY_LABELS, SHORT_BRANCHES)]
    lines = find_straight_lines(STRAIGHT_LINES.get(route, ()), names, trips)
    if rows or labels or any(flags) or lines:
        entry.append([rows, labels, *flags, lines])
    return entry, [ids[i] for i in range(len(services))]
