"""Short labels that tell the variants of a route apart.

The source names every variant, such as "685經吉林" and "685不經吉林" or
"小16 平0820經永公路245巷34弄". The labels leave out what does not matter for
the way a bus takes: the route, the departure times, the operator and the
direction. The variant without any special feature is called ``MAIN_LABEL``.

For v variants of a route with names of at most n characters, the labels take
O(v n^2) time and O(v n) space.
"""

from __future__ import annotations

import os
import re
from collections import Counter
from collections.abc import Hashable, Mapping, Sequence, Set
from dataclasses import dataclass, field

MAIN_LABEL = "主線"
# Buses that do not pass the Tri-Service General Hospital in Neihu. All others
# are taken to do so and never get a label for it.
NO_HOSPITAL = "不經三總"
MAX_LISTED = 3  # Longer lists of labels are replaced by a single exception.
# Variants with fewer stops in a direction only have the end of a trip there.
MIN_STOPS = 3
MIN_ROUTE_PART = 3  # Characters that identify the end of a route name.

_TIME = r"[平假]?\d{2}:?\d{2}(?![-\d])"
TIMES = re.compile(rf"(?<![-\d:]){_TIME}(?:[、 ]*{_TIME})*")
_OPERATOR = "(?:大南|大都會|三重一?|光華|中興|首都|東南|北客|欣欣|大有|大)"
OPERATORS = re.compile(rf"{_OPERATOR}(?:、{_OPERATOR})*")
# Names of variants that differ in nothing but the time or the vehicle.
PLAIN = re.compile("路|無繞駛|上午|下午|預約公車|狗狗公車|寵物公車")
# What makes one direction of a variant special, by direction.
DIRECTIONS = ("去程", "去"), ("返程", "返")
DETOUR = "(?=不?[經繞延])"
DIRECTION_LABELS = "去程", "返程"
FULL_WORDS = {"繞": "繞駛", "延": "延駛", "大": "大都會"}


def strip_route(name: str, route: str, siblings: Sequence[str]) -> str:
    """Remove the name of the route, or what all of its variants start with."""
    # Some names are shortened: "小巴1返繞溪山" belongs to "市民小巴1".
    for start in range(max(1, len(route) - MIN_ROUTE_PART + 1)):
        if name.startswith(route[start:]):
            return name[len(route) - start :]
    if name.endswith(route):
        return name.removesuffix(route)
    prefix = os.path.commonprefix(list(siblings))
    if prefix.count("(") > prefix.count(")"):
        prefix = prefix[: prefix.rindex("(")]
    return name[len(prefix) :]


def tidy(name: str) -> str:
    """Remove the brackets around a name or around its beginning."""
    while match := re.match(r"\(([^()]*)\)", name):
        name = f"{match[1]} {name[match.end():]}".strip()
    return name.strip(" -－、")


def shorten(name: str, direction: int) -> str:
    """Return what is special about a variant in a direction, or nothing."""
    name = name.replace("(車機)", "").strip()  # On-board unit.
    # Remove the operators, also in "(山豬)大南".
    name = re.sub(rf"\({OPERATORS.pattern}\)", "", name)
    name = re.sub(rf"(^|(?<=\))){OPERATORS.pattern}$", "", name)
    name = re.sub("(去程|返程)?半$", "", name)
    # "往06:40經..." and "返16時班次", but not "往板橋".
    name = re.sub(rf"[往返]?{TIMES.pattern}", "", name).strip()
    # "去程繞台北港" and "台北港去" say nothing about the way back.
    for words in DIRECTIONS[1 - direction]:
        if re.match(words + DETOUR, name) or name.endswith(words):
            return ""
    for words in DIRECTIONS[direction]:
        name = re.sub(f"^{words}(?!程)|{words}$", "", name)
    name = tidy(name)
    return "" if PLAIN.fullmatch(name) else re.sub(f"^路{DETOUR}", "", name)


def label_variants(
    route: str, direction: int, groups: Sequence[dict[Hashable, str]]
) -> dict[Hashable, str]:
    """Return the labels of all variants of a route in one direction.

    Each group holds the names of the variants that have the same stops.
    """
    siblings = [name for group in groups for name in group.values()]
    rests = [
        {
            variant: strip_route(name, route, siblings)
            for variant, name in group.items()
        }
        for group in groups
    ]
    short = [
        {variant: shorten(rest, direction) for variant, rest in group.items()}
        for group in rests
    ]
    # One group of ordinary buses makes up the main variant. If there are
    # several, only what has been removed tells them apart.
    plain = [i for i, group in enumerate(short) if not any(group.values())]
    mixed = [i for i, group in enumerate(short) if not all(group.values())]
    main = (plain or mixed)[:1] if len(plain) < 2 else []
    # A group such as "不繞駛士科路" and "狗狗公車" already has a good label.
    specials = [label for i in main for label in short[i].values() if label]
    if specials and all(label.startswith("不") for label in specials):
        main = []

    labels: dict[Hashable, str] = {}
    for i, group in enumerate(short):
        special = sorted(filter(None, group.values()))
        for variant, label in group.items():
            if i in main:
                label = MAIN_LABEL
            elif not label:
                label = special[0] if special else tidy(rests[i][variant])
                if re.fullmatch(r"\d{4}", label):
                    label = f"{label[:2]}:{label[2:]} 班次"
                elif label in ("", "路"):
                    label = MAIN_LABEL
            label = FULL_WORDS.get(label, label)
            if len(label) < 2:  # "988直" is clearer than "直".
                label = groups[i][variant]
            labels[variant] = label
    return labels


def describe_service(served: Set[str], others: Set[str]) -> str:
    """Tell which variants stop at a place, or return "" if all do.

    ``served`` holds the labels of the variants that stop there and
    ``others`` those of the variants that do not.
    """
    # Only what the buses that leave out the hospital have on their own counts.
    served = served - {NO_HOSPITAL} or served
    others = others - {NO_HOSPITAL}
    if not served or not others:
        return ""

    def join(labels: Set[str]) -> str:
        return "／".join(sorted(labels, key=lambda t: (t != MAIN_LABEL, t)))

    if len(served) > MAX_LISTED and len(others) == 1:
        return f"除{join(others)}外"
    return join(served)


def format_times(text: str) -> str:
    """Write out departure times such as "平1030、1740 假1740"."""
    text = re.sub(r"(\d{2}):?(\d{2})", r"\1:\2", text)
    return text.replace("平", "平日 ").replace("假", "假日 ")


@dataclass
class Variant:
    """Variants of the source that are the same to passengers."""

    label: str
    # Direction -> IDs of the stops.
    stops: dict[int, tuple[int, ...]]
    ids: list[int] = field(default_factory=list)  # In the source.


def list_variants(
    route: str,
    names: Mapping[int, str],
    stops: Mapping[int, dict[int, tuple[int, ...]]],
    labels: Mapping[int, Mapping[int, str]],
) -> list[Variant]:
    """List the variants of a route, or nothing if there is only one.

    Trips in only one direction are not listed on their own if they belong to
    a variant with both. Takes O(v^2) time for v variants.

    Args:
        route: Name of the route.
        names: Names of the variants, by ID.
        stops: Their stops, by direction.
        labels: Their labels by direction, where the variants differ.
    """
    variants: list[Variant] = []
    directions = set()
    # Those that are not in the source have negative IDs and come last.
    for number in sorted(names, key=lambda n: (n < 0, n)):
        served = {
            direction: ids
            for direction, ids in stops[number].items()
            if len(ids) >= MIN_STOPS
        } or stops[number]
        directions |= set(served)
        # "主線" in one direction may still be special in the other one.
        own = [
            labels[d][number]
            for d in sorted(served)
            if number in labels.get(d, {})
        ]
        special = [label for label in own if label != MAIN_LABEL]
        label = (special or [MAIN_LABEL])[0]
        if not own:  # Only trips in the direction without any variants.
            label = DIRECTION_LABELS[min(served)]
        for known in variants:
            if (known.label, known.stops) == (label, served):
                known.ids.append(number)
                break
        else:
            variants.append(Variant(label, served, [number]))

    result = [v for v in variants if len(v.stops) == len(directions)]
    halves = [v for v in variants if len(v.stops) < len(directions)]
    for half in halves:
        ((direction, ids),) = half.stops.items()
        whole = [v for v in result if v.stops.get(direction) == ids]
        # Outbound and inbound trips with the same label belong together.
        other = [
            v
            for v in result
            if v.label == half.label and direction not in v.stops
        ]
        whole.sort(key=lambda v: v.label != half.label)
        if whole:
            whole[0].ids += half.ids
        elif other:
            other[0].stops[direction] = ids
            other[0].ids += half.ids
        else:
            result.append(half)

    counts = Counter(variant.label for variant in result)
    for variant in result:
        if counts[variant.label] > 1:
            # The departure times or the direction tell them apart.
            name = names[variant.ids[0]]
            times = TIMES.search(name)
            if times:
                variant.label += f" ({format_times(times[0])})"
            elif variant.label != MAIN_LABEL:
                rest = strip_route(name, route, list(names.values()))
                variant.label = tidy(rest)
    result.sort(
        key=lambda v: v.label != route and not v.label.startswith(MAIN_LABEL)
    )
    return result if len(result) > 1 else []
