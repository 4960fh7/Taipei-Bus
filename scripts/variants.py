"""Shapes of routes whose buses do not all take the same way.

The main shape in the source is a single line through the stops of all
variants, one after the other. After the stops of one variant it turns back to
reach those of the next, where no bus ever goes. Some variants have a shape of
their own, but many do not, and a few of these shapes also contain the others.

``merge_variants`` therefore puts the shape together from the ways between
consecutive stops, for every variant. A way is taken from a shape in which the
two stops follow each other; otherwise it is the shortest one along all shapes
of the route that does not pass stops which the variant leaves out. Roads that
several variants share are only kept once.

All positions are in metres. The shapes are divided into short steps, so that
a place on them is simply a pair of numbers: shape and step.
"""

from __future__ import annotations

import heapq
import math
from collections import defaultdict
from collections.abc import Hashable, Iterable, Iterator, Sequence, Set

Position = tuple[float, float]
Line = list[Position]
Node = tuple[int, int]  # Index of the trace, index of the point on it.

STEP = 15.0  # Longest distance between two points of a trace.
STOP_REACH = 80.0  # Stops may be this far from their shape.
# Traces this close to each other are on the same road.
SAME_ROAD = 14.0
SAME_HEADING = math.cos(math.radians(35))
LINK_COST = 40.0  # Discourages changing between traces without need.
AVOIDED_REACH = 30.0  # Around stops that a variant leaves out.
AVOIDED_COST = 100.0  # For every point of a trace there.
MIN_LENGTH = 40.0  # Shorter deviations from a known road are inaccuracies.
MAX_GAP = 500.0  # Longer gaps are not bridged by a straight line.
# If the way between two stops this close to each other is many times longer
# than their distance and passes other stops, the source lacks a piece of road.
MAX_MISSING = 600.0
MAX_DETOUR = 8.0
MISSING_COST = 3.0  # For every metre without a road.
MIN_PASSED = 3  # Skipped stops by which a doubtful shape passes.


class Index:
    """Spatial hash grid for finding points within ``STOP_REACH``."""

    def __init__(self) -> None:
        self._cells: dict[tuple[int, int], list[tuple[Position, Node]]] = (
            defaultdict(list)
        )

    def add(self, point: Position, node: Node) -> None:
        """Store a point under the name ``node``."""
        cell = (int(point[0] // STOP_REACH), int(point[1] // STOP_REACH))
        self._cells[cell].append((point, node))

    def near(
        self, point: Position, reach: float
    ) -> Iterator[tuple[float, Node]]:
        """Yield distance and name of all points within ``reach``."""
        x, y = point
        for i in range(
            int((x - reach) // STOP_REACH), int((x + reach) // STOP_REACH) + 1
        ):
            for j in range(
                int((y - reach) // STOP_REACH),
                int((y + reach) // STOP_REACH) + 1,
            ):
                for other, node in self._cells.get((i, j), ()):
                    distance = math.dist(point, other)
                    if distance <= reach:
                        yield distance, node


def divide(line: Line) -> Line:
    """Add points to a line until no step is longer than ``STEP``."""
    result = [line[0]]
    for a, b in zip(line, line[1:]):
        count = math.ceil(math.dist(a, b) / STEP)
        for i in range(1, count + 1):
            t = i / count
            result.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    return result


def measure(line: Line) -> float:
    """Return the length of a line in metres."""
    return sum(map(math.dist, line, line[1:]))


def repeats(line: Line, other: Line) -> bool:
    """Tell whether most of a line runs along another one, either way."""
    index = Index()
    for i, point in enumerate(other):
        index.add(point, (0, i))
    known = sum(any(True for _ in index.near(p, SAME_ROAD)) for p in line)
    return 2 * known > len(line)


class Network:
    """All shapes of a route in one direction, as a directed graph."""

    def __init__(self) -> None:
        self.traces: list[Line] = []
        self._points = Index()

    def add(self, trace: Line) -> tuple[int, Line]:
        """Add a trace and return it with its index."""
        self.traces.append(trace)
        number = len(self.traces) - 1
        for i, point in enumerate(trace):
            self._points.add(point, (number, i))
        return number, trace

    def near(self, stop: Position) -> list[tuple[float, Node]]:
        """Return all points near a stop with their cost as an end of a way."""
        return [
            (2 * distance, node)
            for distance, node in self._points.near(stop, STOP_REACH)
        ]

    def locate_stops(
        self, trace: int, stops: Sequence[Position]
    ) -> list[int | None]:
        """Find the points of a trace where it passes the stops, in order.

        Minimises the sum of the distances by dynamic programming. With n stops
        that have at most k points nearby, this takes O(n k) time plus sorting.
        Stops without any point nearby yield None.
        """
        # Per located stop: (point, cost so far, index in the previous layer).
        layers: list[list[tuple[int, float, int]]] = []
        located: list[int] = []
        for number, stop in enumerate(stops):
            nearby = sorted(
                (node[1], distance)
                for distance, node in self._points.near(stop, STOP_REACH)
                if node[0] == trace
            )
            if not nearby:
                continue
            layer = []
            previous = layers[-1] if layers else []
            best, origin, following = math.inf, -1, 0
            for point, distance in nearby:
                while (
                    following < len(previous)
                    and previous[following][0] <= point
                ):
                    if previous[following][1] < best:
                        best, origin = previous[following][1], following
                    following += 1
                if not layers:
                    layer.append((point, distance, -1))
                elif origin >= 0:
                    layer.append((point, best + distance, origin))
            if layer:  # Otherwise the stop is out of order and left out.
                layers.append(layer)
                located.append(number)
        result: list[int | None] = [None] * len(stops)
        if layers:
            at = min(range(len(layers[-1])), key=lambda i: layers[-1][i][1])
            for number, layer in zip(reversed(located), reversed(layers)):
                result[number], _, at = layer[at]
        return result

    def find_nodes(self, stops: Iterable[Position]) -> set[Node]:
        """Return the points of all traces right beside these stops."""
        return {
            node
            for stop in stops
            for _, node in self._points.near(stop, AVOIDED_REACH)
        }

    def find_bridges(self, start: Node) -> list[tuple[float, Node]]:
        """Return the points around another one with the cost of a new road.

        Looks at all points, but only a few routes need this.
        """
        origin = self.traces[start[0]][start[1]]
        return [
            (MISSING_COST * distance, (i, j))
            for i, trace in enumerate(self.traces)
            for j, point in enumerate(trace)
            if (distance := math.dist(origin, point)) <= MAX_MISSING
        ]

    def find_way(
        self,
        starts: Iterable[tuple[float, Node]],
        goal: Position,
        avoided: Set[Node],
    ) -> list[Node]:
        """Return the shortest way along the traces to a stop.

        Points in ``avoided`` are only used if a detour would be very long.

        Dijkstra's algorithm (1959): O((V + E) log V) for V points and E steps
        and links between them. The result is empty if there is no way.
        """
        goals = {node: cost for cost, node in self.near(goal)}
        queue: list[tuple[float, Node, Node | None]] = [
            (cost, start, None) for cost, start in starts
        ]
        heapq.heapify(queue)
        origins: dict[Node, Node | None] = {}
        best: tuple[float, Node] | None = None
        while queue:
            cost, node, origin = heapq.heappop(queue)
            if best is not None and cost >= best[0]:
                break
            if node in origins:
                continue
            origins[node] = origin
            if node in goals:
                total = cost + goals[node]
                if best is None or total < best[0]:
                    best = (total, node)
            if node in avoided:
                cost += AVOIDED_COST
            i, j = node
            trace = self.traces[i]
            if j + 1 < len(trace):
                step = math.dist(trace[j], trace[j + 1])
                heapq.heappush(queue, (cost + step, (i, j + 1), node))
            for distance, other in self._points.near(trace[j], SAME_ROAD):
                if other not in origins and (
                    other[0] != i or abs(other[1] - j) > 2
                ):
                    total = cost + LINK_COST + distance
                    heapq.heappush(queue, (total, other, node))
        if best is None:
            return []
        way = []
        node: Node | None = best[1]
        while node is not None:
            way.append(node)
            node = origins[node]
        return way[::-1]


class Drawing:
    """The lines kept so far, without parallel ones on the same road."""

    def __init__(self) -> None:
        self.lines: list[Line] = []
        self._middles = Index()
        self._headings: list[Position] = []

    def _is_known(self, a: Position, b: Position) -> bool:
        """Tell whether a line already runs here in the same direction."""
        length = math.dist(a, b)
        if length == 0:
            return True
        middle = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        for _, (_, number) in self._middles.near(middle, SAME_ROAD):
            dx, dy = self._headings[number]
            if (b[0] - a[0]) * dx + (b[1] - a[1]) * dy > SAME_HEADING * length:
                return True
        return False

    def add(self, line: Line) -> None:
        """Keep the parts of a line that are new."""
        known = [self._is_known(a, b) for a, b in zip(line, line[1:])]
        start = 0
        while start < len(known):
            end = start
            while end < len(known) and known[end] == known[start]:
                end += 1
            if not known[start]:
                # One more step on either side closes the gap to the others.
                part = line[max(0, start - 1) : end + 2]
                if measure(part) >= MIN_LENGTH or not self.lines:
                    self._keep(part)
            start = end

    def _keep(self, line: Line) -> None:
        self.lines.append(line)
        for a, b in zip(line, line[1:]):
            length = math.dist(a, b)
            if length > 0:
                middle = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
                self._middles.add(middle, (0, len(self._headings)))
                self._headings.append(
                    ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
                )


class Ways:
    """The ways between the stops of a route, by the shapes in the source."""

    def __init__(self, positions: dict[Hashable, Position]) -> None:
        self._positions = positions
        self._network = Network()
        # Two consecutive stops -> trace and the points that belong to them.
        self._direct: dict[
            tuple[Hashable, Hashable], tuple[int, int, int]
        ] = {}
        # What the shapes have before the first and after the last stop.
        self._heads: dict[Hashable, Line] = {}
        self._tails: dict[Hashable, Line] = {}

    def add_shape(self, line: Line, stops: Sequence[Hashable]) -> Line | None:
        """Add a shape that passes these stops in this order.

        Returns the shape without the way back that some of them contain, or
        None if it misses any stop.
        """
        number, trace = self._network.add(divide(line))
        spots = self._network.locate_stops(
            number, [self._positions[stop] for stop in stops]
        )
        for a, b, start, end in zip(stops, stops[1:], spots, spots[1:]):
            if start is not None and end is not None:
                self._direct.setdefault((a, b), (number, start, end))
        if None in spots:
            return None
        start, end = spots[0], spots[-1]
        served = trace[start : end + 1]
        head, tail = trace[:start], trace[end + 1 :]
        if repeats(head, served):
            head = []
        if repeats(tail, served):
            tail = []
        self._heads.setdefault(stops[0], head)
        self._tails.setdefault(stops[-1], tail)
        return head + served + tail

    def _trace(self, way: list[Node]) -> Line:
        """Return the positions of the points of a way."""
        return [self._network.traces[i][j] for i, j in way]

    def _find_avoided(self, stops: Sequence[Hashable]) -> set[Node]:
        """Return the points beside the stops that are not among these."""
        others = self._positions.keys() - set(stops)
        find_nodes = self._network.find_nodes
        return find_nodes(self._positions[stop] for stop in others) - (
            find_nodes(self._positions[stop] for stop in stops)
        )

    def count_passed(self, line: Line, stops: Sequence[Hashable]) -> int:
        """Count the other stops that a line passes."""
        index = Index()
        for i, point in enumerate(line):
            index.add(point, (0, i))
        return sum(
            any(True for _ in index.near(self._positions[stop], AVOIDED_REACH))
            for stop in self._positions.keys() - set(stops)
        )

    def connect(self, stops: Sequence[Hashable]) -> list[Line]:
        """Return the way through these stops, in pieces if it has gaps."""
        avoided = self._find_avoided(stops)
        way: list[Node] = []
        for a, b in zip(stops, stops[1:]):
            part: list[Node] = []
            if (a, b) in self._direct:
                number, start, end = self._direct[a, b]
                part = [(number, point) for point in range(start, end + 1)]
            if not part or not avoided.isdisjoint(part):
                starts = [(0.0, node) for node in way[-1:]]
                starts = starts or self._network.near(self._positions[a])
                goal = self._positions[b]
                part = self._network.find_way(starts, goal, avoided)
                distance = math.dist(self._positions[a], goal)
                if (
                    distance <= MAX_MISSING
                    and measure(self._trace(part)) > MAX_DETOUR * distance
                    and not avoided.isdisjoint(part)
                ):
                    last = way[-1] if way else part[0]
                    starts = self._network.find_bridges(last)
                    part = [last]
                    part += self._network.find_way(starts, goal, avoided)
            way += part[1:] if way[-1:] == part[:1] else part
        if not way:
            return []
        points = [
            *self._heads.get(stops[0], []),
            *self._trace(way),
            *self._tails.get(stops[-1], []),
        ]
        lines = [points[:1]]
        for a, b in zip(points, points[1:]):
            if math.dist(a, b) > MAX_GAP:
                lines.append([])
            lines[-1].append(b)
        return [line for line in lines if len(line) > 1]


def merge_variants(
    main: list[Line],
    own_shapes: dict[Hashable, list[Line]],
    all_stops: Sequence[Hashable],
    variants: dict[Hashable, Sequence[Hashable]],
    positions: dict[Hashable, Position],
) -> tuple[list[Line], dict[Hashable, list[Line]]]:
    """Return the lines along which the buses of a route really run.

    The first result holds the lines of all variants together, the second one
    those of every single variant.

    Args:
        main: Main shape, through the stops of all variants.
        own_shapes: Shapes of single variants, by variant.
        all_stops: Stops of all variants in the order of the main shape.
        variants: Stops of every variant in the order of travel.
        positions: Position of every stop.
    """
    ways = Ways(positions)
    single: dict[Hashable, list[Line]] = {}
    # The shapes of single variants come first, as they are preferred.
    for variant, lines in own_shapes.items():
        if variant not in variants:
            continue
        for line in lines:
            part = ways.add_shape(line, variants[variant])
            # Shapes in several pieces are put together like missing ones.
            if part is not None and len(part) > 1 and len(lines) == 1:
                single[variant] = [part]
    for line in main:
        ways.add_shape(line, all_stops)
    for variant, (line,) in single.items():
        stops = variants[variant]
        passed = ways.count_passed(line, stops)
        if passed >= MIN_PASSED:
            # Either the buses do not stop there, or the shape also contains
            # other variants. Then there is a much more direct way.
            others = ways.connect(stops)
            if (
                len(others) == 1
                and measure(others[0]) < measure(line)
                and 2 * ways.count_passed(others[0], stops) < passed
            ):
                single[variant] = others
    # Long variants first, so that the lines have few interruptions.
    drawing = Drawing()
    order = [
        *single,
        *sorted(
            variants.keys() - single.keys(),
            key=lambda v: (-len(variants[v]), v),
        ),
    ]
    for variant in order:
        if variant not in single:
            single[variant] = ways.connect(variants[variant])
        for line in single[variant]:
            drawing.add(line)
    return drawing.lines, single
