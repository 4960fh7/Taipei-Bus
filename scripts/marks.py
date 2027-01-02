"""Ends and fare sections of the routes, as the stops to mark in a diagram.

The source gives the buffer zones between the fare sections as a text, such as
"(去)A-B、(返)C-D" or "國道三號". Here they become the nodes of a diagram (see
``diagrams.py``): all stops from A to B, or the virtual stop on that road or
bridge.

With n nodes on the ways of a service and z zones, this takes O(n z) time.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from diagrams import Diagram, Service, normalize
from expressways import MOTORWAYS

GO, BACK = 0, 1  # Directions in the source.

# Texts that do not follow the usual form.
REWRITTEN = {
    # The other stop is called like this on route 602.
    "奇岩一站-福德廟(石牌)": "奇岩一站-五福宮(石牌路)",
    # These are the fares between some places, without any buffer.
    "淡水-內湖、大直 二段票;淡水-內湖科技園區 三段票": "",
    "捷運丹鳳站-捷運頭前庄站、西門國小(臺大醫院北護分院)-東吳大學城中校區"
    "(往程)、東吳大學城中校區-西門國小(返程)": (
        "捷運丹鳳站-捷運頭前庄站、"
        "(往)西門國小(臺大醫院北護分院)-東吳大學城中校區、"
        "(返)東吳大學城中校區-西門國小"
    ),
    "(往南軟)捷運劍潭站(中山)-捷運劍南路站、(往天母)捷運劍南路站-劍潭": (
        "(往)捷運劍潭站(中山)-捷運劍南路站、(返)捷運劍南路站-劍潭"
    ),
}
# Stops that have got another name since then, or that are misspelt.
RENAMED = {
    "南雅南新宮": "南雅旅遊服務中心(南新宮)",
    "捷運公館": "捷運公館站",
    "捷運南港展覽館(經貿二路)": "捷運南港展覽館站(經貿二)",
    "捷運忠孝新生": "捷運忠孝新生站",
    "大直國小站": "大直國小",
    "福林國小站": "福林國小",
    "白沙灣": "白沙灣遊客中心",
    "舊庄一站": "舊莊一站",
    "金山遊客中心": "獅頭山公園(金山遊客中心)",
    "陽光運動園區(安和花市)": "陽光運動公園(新店花市)",
    "陽明山家公園管理處": "陽明山國家公園管理處",
}
REMARK = re.compile(r"[「」ˋ]|\(含[^()]*\)|\([^()]*(?:緩衝區|分段點)\)")
DASH = re.compile(r"\s*[-─→~–—]\s*")
# Start of the zones in one direction, or of a numbered item.
MARKER = re.compile(r"\((去|往|返)程?\)|(去|往|返)程:?|(?<!\d)\d\.(?!\d)")
SEPARATOR = re.compile(r"[、,;\s]+")
NUMBERED_ROAD = re.compile(r"國道?([0-9一二三五])號?(甲?)")
DIGITS = {"一": "1", "二": "2", "三": "3", "五": "5"}

# Other names of expressways, and those that lead to an interchange.
EXPRESSWAYS = {
    "北二高": "國道三號",
    "市民大道": "市民高架",
    "市民大道高架道路": "市民高架",
    "環東大道": "環東大道",
    "臺61": "台61線",
    "臺62快速道路": "台62線",
    "臺64": "台64線",
    "臺64線觀音山交流道": "台64線",
    "臺65快速道路": "台65線",
    "五股交流道": "國道一號",
    "八堵交流道": "國道一號",
    "內湖交流道": "國道一號",
    "大華系統交流道": "國道一號",
    "成功交流道": "國道一號",
    "林口交流道": "國道一號",
    "汐止交流道": "國道一號",
    "臺北交流道": "國道一號",
    "三鶯交流道": "國道三號",
    "中和交流道": "國道三號",
    "南港交流道": "國道三號",
    "南港系統交流道": "國道三號",
    "土城交流道": "國道三號",
    "安坑交流道": "國道三號",
    "新店交流道": "國道三號",
    "木柵交流道": "國道三號",
    "樹林交流道": "國道三號",
    "萬芳交流道": "國道三甲",
    "坪林交流道": "國道五號",
    "石碇交流道": "國道五號",
    "頭城交流道": "國道五號",
    "雪山隧道坪林端": "國道五號",
    "雪山隧道頭城端": "國道五號",
}


@dataclass(frozen=True)
class Zone:
    """A buffer zone, or a single point if both ends are the same."""

    first: str
    last: str
    direction: int | None  # None for both.


@dataclass(frozen=True)
class Way:
    """A trip in a diagram, in driving order."""

    direction: int
    nodes: tuple[int, ...]
    served: frozenset[int]  # Nodes where the buses stop, or virtual stops.


def parse_zones(text: str) -> list[Zone]:
    """Read the description of all buffer zones of a route."""
    text = re.sub(r"\s+", " ", normalize_keeping_spaces(text))
    text = DASH.sub("-", REMARK.sub("", REWRITTEN.get(text, text)))
    result = []
    direction = None
    start = 0
    for match in [*MARKER.finditer(text), None]:
        part = text[start : match.start() if match else None].strip("、,; ")
        if re.fullmatch(r"\((?:[^()]|\([^()]*\))*\)", part):
            part = part[1:-1]
        for zone in filter(None, SEPARATOR.split(part)):
            first, _, last = zone.partition("-")
            last = last or first
            result.append(
                Zone(
                    RENAMED.get(first, first),
                    RENAMED.get(last, last),
                    direction,
                )
            )
        if match:
            word = match[1] or match[2]
            if word:
                direction = BACK if word == "返" else GO
            else:
                direction = None
            start = match.end()
    return result


def normalize_keeping_spaces(text: str) -> str:
    """Same as ``normalize``, but the spaces may separate two zones."""
    return " ".join(normalize(word) for word in text.split())


def find_expressway(name: str) -> str:
    """Return the expressway that a fare section ends on, or ""."""
    name = strip_brackets(name)
    match = NUMBERED_ROAD.match(name)
    if match:
        number = DIGITS.get(match[1], match[1]) + match[2]
        return MOTORWAYS.get(number, "")
    return EXPRESSWAYS.get(name, "")


def find_bridges(text: str, stops: Iterable[str]) -> frozenset[str]:
    """Return the bridges where a fare section ends, but the buses do not stop.

    Args:
        text: Description of the buffer zones of a route.
        stops: Names of all stops of the route.
    """
    names = [normalize(stop) for stop in stops]
    return frozenset(
        zone.first
        for zone in parse_zones(text)
        if zone.first == zone.last
        and zone.first.endswith("橋")
        and not find_nodes(zone.first, names)
    )


def strip_brackets(name: str) -> str:
    """Return a name without the road or the like behind it."""
    return re.sub(r"\(.*", "", name)


def find_nodes(name: str, names: Sequence[str]) -> set[int]:
    """Return the nodes with a certain stop name, or a similar one."""
    for simplify in (str, strip_brackets):
        found = {
            i
            for i, other in enumerate(names)
            if other and simplify(other) == simplify(name)
        }
        if found:
            return found
    return set()


def find_stretch(
    nodes: Sequence[int],
    first: set[int],
    last: set[int],
    is_ordered: bool,
) -> tuple[int, int] | None:
    """Return the shortest part of a way between two stops."""
    best: tuple[int, int] | None = None
    starts = [i for i, node in enumerate(nodes) if node in first]
    ends = [i for i, node in enumerate(nodes) if node in last]
    for i in starts:
        for k in ends:
            if is_ordered and k < i:
                continue
            low, high = min(i, k), max(i, k)
            if best is None or high - low < best[1] - best[0]:
                best = low, high
    return best


def find_zone(
    zone: Zone, ways: Sequence[Way], names: Sequence[str]
) -> set[int]:
    """Return the nodes of a service that belong to a buffer zone.

    Args:
        zone: The zone.
        ways: All trips of the service.
        names: Normalized names of the nodes; those of virtual stops are the
            roads in brackets.
    """
    first, last = (find_nodes(name, names) for name in (zone.first, zone.last))
    reached = {node for way in ways for node in way.nodes}
    first, last = first & reached, last & reached
    if not first and not last:
        road = ""
        if zone.first == zone.last:
            road = find_expressway(zone.first) or zone.first
        return {
            node
            for way in ways
            for node in way.served
            if road and normalize(road) in re.split("[（、）()]", names[node])
        }
    own = [way for way in ways if zone.direction in (None, way.direction)]
    found: set[int] = set()
    inside: set[int] = set()  # Also the nodes that the buses only pass.
    # Some texts have the ends the wrong way round.
    for is_ordered in (zone.direction is not None, False):
        for way in own:
            stretch = find_stretch(way.nodes, first, last, is_ordered)
            if stretch:
                part = way.nodes[stretch[0] : stretch[1] + 1]
                found |= way.served.intersection(part)
                inside.update(part)
        if found:
            break
    if zone.direction is None:
        # Where one direction does not get to an end of the zone.
        for way in ways:
            spots = [i for i, node in enumerate(way.nodes) if node in inside]
            if spots:
                part = way.nodes[spots[0] : spots[-1] + 1]
                found |= way.served.intersection(part)
    return found


def find_buffers(
    text: str, services: Sequence[Sequence[Way]], names: Sequence[str]
) -> list[set[int]]:
    """Return the nodes in any buffer zone of a route, for all its variants."""
    result: list[set[int]] = [set() for _ in services]
    for zone in parse_zones(text):
        found = [find_zone(zone, ways, names) for ways in services]
        # Some variants leave out an end of the zone. If all of them do so,
        # only the other end is known.
        known = set().union(*found) or (
            find_nodes(zone.first, names) | find_nodes(zone.last, names)
        )
        for nodes, own, ways in zip(result, found, services):
            nodes |= own or {
                node
                for way in ways
                if zone.direction in (None, way.direction)
                for node in way.served & known
            }
    return result


def match_terminus(
    nodes: Iterable[int], official: str, names: Sequence[str]
) -> list[int]:
    """Return the nodes that are called like a terminus, in the same order."""
    nodes, official = list(nodes), normalize(official)
    for simplify in (str, strip_brackets):
        found = [
            node
            for node in nodes
            if simplify(names[node]) == simplify(official)
        ]
        if found:
            return found
    return []


def find_branch(way: Sequence[int], other: Sequence[int]) -> list[int]:
    """Return the first stops of a way, up to one that the other one has."""
    for i, node in enumerate(way):
        if node in other:
            return list(way[: i + 1])
    return list(way)


def find_ends(
    ways: Mapping[int, Sequence[int]],
    termini: Sequence[str],
    is_circular: bool,
    names: Sequence[str],
) -> set[int]:
    """Return the nodes where a service starts and ends.

    At many ends, the last stop of one direction is not the first one of the
    other. If one of them has the name of the terminus, only that one counts.
    If the buses turn on a loop, the terminus may also be another stop there.

    Args:
        ways: Nodes of the stops by direction, in driving order as in the
            source.
        termini: Names of the departure and the destination of the route.
        is_circular: Whether the buses return in the same direction.
        names: Normalized names of the nodes.
    """
    if len(ways) == 1:
        ((direction, way),) = ways.items()
        result = {way[0], way[-1]}
        if is_circular:
            turn = match_terminus(way, termini[1 - direction], names)
            result.update(turn[:1])
        return result
    result = set()
    for arriving, leaving, official in (
        (ways[GO], ways[BACK], termini[1]),
        (ways[BACK], ways[GO], termini[0]),
    ):
        ends = [arriving[-1], leaving[0]]
        # The closest ones to the end, for each direction.
        others = [
            node
            for branch in (
                find_branch(arriving[::-1], leaving),
                find_branch(leaving, arriving),
            )
            for node in match_terminus(branch, official, names)[:1]
        ]
        result.update(match_terminus(ends, official, names) or others or ends)
    return result


def mark_services(
    names: Sequence[str],
    services: Sequence[Service],
    diagram: Diagram,
    termini: Sequence[Sequence[str]],
    buffers: Sequence[str],
) -> list[tuple[list[int], list[int]]]:
    """Find what to mark in a diagram.

    Args:
        names: Names of the nodes.
        services: The services of the diagram.
        diagram: The diagram.
        termini: Departure and destination of every route.
        buffers: Descriptions of the buffer zones of every route.

    Returns:
        For every service, the nodes where it starts or ends, and those in a
        buffer zone between two fare sections.
    """
    keys = [normalize(name) for name in names]
    ranks = {id(node): i for i, node in enumerate(diagram.order)}
    ways: list[list[Way]] = [[] for _ in services]
    places: list[dict[Any, int]] = [{} for _ in services]
    for trip, chain in zip(diagram.trips, diagram.chains):
        nodes = [ranks[id(link.node)] for link in chain]
        served = set()
        for node, link in zip(nodes, chain):
            if link.stop is None or link.stop in trip.silent:
                continue
            served.add(node)
            places[trip.service][trip.stops[link.stop].id] = node
            places[trip.service][keys[node]] = node
        ways[trip.service].append(
            Way(
                trip.direction,
                tuple(nodes if trip.forward else nodes[::-1]),
                frozenset(served),
            )
        )
    ends = []
    for service, own, place in zip(services, ways, places):
        marked = {place[name] for name in service.marked if name in place}
        if service.start:
            ends.append({place[normalize(service.start)]} | marked)
            continue
        if service.is_divided:
            # The way back may pass the same stop again, so names do not help.
            ends.append({way.nodes[i] for way in own for i in (0, -1)})
            continue
        # Stops that both directions have in common may have only one ID left.
        stops = {
            direction: [
                place[stop.id if stop.id in place else stop.key]
                for stop in way
                if stop.id in place or stop.key in place
            ]
            for direction, (way, _) in service.ways.items()
        }
        ends.append(
            find_ends(
                stops,
                service.termini or termini[service.route],
                len(own) > len(stops),
                keys,
            )
            | marked
        )
    zones: list[set[int]] = [set() for _ in services]
    by_route: dict[int, list[int]] = defaultdict(list)
    for i, service in enumerate(services):
        by_route[service.route].append(i)
    for route, indices in by_route.items():
        found = find_buffers(
            buffers[route], [ways[i] for i in indices], keys
        )
        for i, nodes in zip(indices, found):
            zones[i] = nodes
    return [(sorted(a), sorted(b - a)) for a, b in zip(ends, zones)]
