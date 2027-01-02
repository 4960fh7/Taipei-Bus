"""Fares, first and last buses and headways of the routes, as short texts.

The source gives the fare, its buffer zone and the first and last bus once for
every route. The departures come from two tables, by variant and day of the
week: ``TimeTable`` has single departures, ``SemiTimeTable`` periods in which
the buses run at a certain headway. Many variants use both.

Some routes only pass the hospital in Neihu at certain hours. If the source
does not tell which departures do, a remark has the hours instead.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence, Set
from dataclasses import dataclass, field
from typing import Any

Record = Mapping[str, Any]
Period = tuple[int, int, int, int]  # Start, end, shortest and longest headway.
# Directions as bits (1 outbound, 2 inbound), days, first to last departure,
# and further lines.
Row = tuple[int, str, str, list[str]]

OUTBOUND, INBOUND = 1, 2
BOTH = OUTBOUND | INBOUND
WEEKDAY = "0"  # DateType of rows for a day of the week, not for a date.
WORKDAYS = frozenset({0, 1, 2, 3, 4})  # From Monday to Friday.
HOLIDAYS = frozenset({5, 6})
DAY_NAMES = "一二三四五六日"

NONE, UNKNOWN, NO_SERVICE = "無", "未提供", "停駛"
# Fares without different zones cannot have a buffer between them.
FREE = "免費"
SINGLE_FARES = frozenset({"一段票", "一段票乘以一點五倍", FREE})
# The community buses of New Taipei are free, but the source rarely says so.
FREE_ROUTE = re.compile(r"F\d")
# Fares and buffer zones of other routes for which the source has none.
MISSING_FARES = {
    "內科通勤專車21": ("兩段票", "雙園街口-捷運北門站"),
    "直潭里線": (FREE, ""),
    "綠17": ("一段票", ""),
    "貢寮區學生專車": (FREE, ""),
}
SAME_FARES = {"二段票": "兩段票"}
# Remarks that only repeat that there are no buses.
NO_SERVICE_REMARK = re.compile("(例?假日|平常?日)停駛")
# Parts of remarks that say when the buses pass the hospital, in many ways.
HOSPITAL_REMARK = re.compile("三總|三軍總醫院")

NIGHT = 3 * 60  # Departures before 03:00 belong to the day before.
DAY = 24 * 60
MAX_LISTED = 12  # More departures are only listed if they are rare.
RARE = 25  # Minutes between departures that passengers look up.


@dataclass
class Schedule:
    """Departures on one day, in minutes after midnight."""

    departures: set[int] = field(default_factory=set)
    periods: set[Period] = field(default_factory=set)

    def key(self) -> tuple[frozenset[int], frozenset[Period]]:
        """Return a value that is equal for equal schedules."""
        return frozenset(self.departures), frozenset(self.periods)


def parse_time(text: str) -> int | None:
    """Convert "0530" to minutes; None if the source leaves the time out."""
    text = text.strip()
    if len(text) != 4 or not text.isdigit():
        return None
    minutes = int(text[:2]) * 60 + int(text[2:])
    return minutes + DAY if minutes < NIGHT else minutes


def format_time(minutes: int) -> str:
    """Convert minutes to "05:30"."""
    return f"{minutes // 60 % 24:02}:{minutes % 60:02}"


def format_span(first: int, last: int) -> str:
    """Return the first and the last departure."""
    if first == last:
        return format_time(first)
    return f"{format_time(first)}–{format_time(last)}"


def format_headway(shortest: int, longest: int) -> str:
    """Return a headway such as "每 10–15 分"."""
    if shortest == longest:
        return f"每 {shortest} 分"
    return f"每 {shortest}–{longest} 分"


def name_days(days: Set[int]) -> str:
    """Name days of the week, where 0 is Monday."""
    if len(days) == 7:
        return "每日"
    if days == WORKDAYS:
        return "平日"
    if days == HOLIDAYS:
        return "假日"
    numbers = sorted(days)
    names = [DAY_NAMES[day] for day in numbers]
    if len(days) > 2 and numbers[-1] - numbers[0] == len(days) - 1:
        return f"週{names[0]}至{names[-1]}"
    return "週" + "、".join(names)


def describe_periods(
    periods: Iterable[Period], is_whole: bool = True
) -> list[str]:
    """Return one line for every headway, with its periods.

    The headway that applies longest comes last, as "其他時段" if the periods
    follow each other without a gap. Takes O(n log n) time for n periods.

    Args:
        periods: The periods of a day.
        is_whole: Whether they can be left out if they are clear from the first
            and the last departure.
    """
    ordered = sorted(periods)
    by_headway: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for start, end, *headway in ordered:
        spans = by_headway.setdefault((headway[0], headway[1]), [])
        if spans and spans[-1][1] == start:
            spans[-1] = spans[-1][0], end
        else:
            spans.append((start, end))
    if is_whole and len(by_headway) == 1:
        ((headway, spans),) = by_headway.items()
        if len(spans) == 1:
            return [format_headway(*headway)]
    seamless = is_whole and all(
        a[1] == b[0] for a, b in zip(ordered, ordered[1:])
    )
    usual = max(
        by_headway,
        key=lambda h: sum(end - start for start, end in by_headway[h]),
    )
    lines = []
    for headway in sorted(by_headway, key=lambda h: (h == usual, h)):
        spans = "、".join(format_span(*span) for span in by_headway[headway])
        if seamless and headway == usual:
            spans = "其他時段"
        lines.append(f"{spans} {format_headway(*headway)}")
    return lines


def describe_departures(departures: Iterable[int]) -> str:
    """List single departures, or sum them up if there are a lot."""
    times = sorted(departures)
    gaps = sorted(b - a for a, b in zip(times, times[1:]))
    if len(times) <= MAX_LISTED or gaps[len(gaps) // 2] >= RARE:
        return "、".join(map(format_time, times))
    # Leave out the most unusual tenth on both sides.
    margin = len(gaps) // 10
    headway = format_headway(gaps[margin], gaps[-1 - margin])
    return f"約{headway}，共 {len(times)} 班"


def describe_schedule(
    schedule: Schedule, pause: tuple[int, int] | None = None
) -> tuple[str, list[str]]:
    """Return the first to last departure of a day, and further lines.

    Args:
        schedule: The departures, at least one.
        pause: Time in which other buses run instead. If all departures are
            before or after it, both parts get a first and a last departure.
    """
    departures, periods = schedule.departures, schedule.periods
    if not periods and len(departures) <= 2:
        return "、".join(map(format_time, sorted(departures))), []
    spans = [(time, time) for time in departures]
    spans += [(start, end) for start, end, *_ in periods]
    parts = [spans]
    if pause is not None:
        before = [span for span in spans if span[1] <= pause[0]]
        after = [span for span in spans if span[0] >= pause[1]]
        if before and after and len(before) + len(after) == len(spans):
            parts = [before, after]
    span = "、".join(
        format_span(min(start for start, _ in part), max(e for _, e in part))
        for part in parts
    )
    lines = describe_periods(periods, len(parts) == 1) if periods else []
    if departures:
        text = describe_departures(departures)
        lines.append(f"固定班次 {text}" if periods else text)
    return span, lines


def read_schedules(
    departures: Iterable[Record], periods: Iterable[Record]
) -> dict[int, dict[int, Schedule]]:
    """Return the schedules by variant ID and day (0 is Monday).

    Rows for single dates are left out, as they are only valid for a short
    time.
    """
    result: dict[int, dict[int, Schedule]] = defaultdict(
        lambda: defaultdict(Schedule)
    )

    def find(row: Record) -> Schedule:
        # The source counts from 1 for Sunday to 7 for Saturday.
        day = (int(row["DateValue"]) + 5) % 7
        return result[row["PathAttributeId"]][day]

    for row in departures:
        time = parse_time(row["DepartureTime"])
        if row["DateType"] == WEEKDAY and time is not None:
            find(row).departures.add(time)
    for row in periods:
        start, end = parse_time(row["StartTime"]), parse_time(row["EndTime"])
        if row["DateType"] == WEEKDAY and None not in (start, end):
            headway = sorted((int(row["LongHeadway"]), int(row["LowHeadway"])))
            find(row).periods.add((start, end, *headway))
    return result


def find_pause(
    ids: Iterable[int],
    schedules: Mapping[int, Mapping[int, Schedule]],
    day: int,
) -> tuple[int, int] | None:
    """Return the first and the last departure of some variants on a day."""
    times = [
        time
        for number in ids
        if (schedule := schedules.get(number, {}).get(day))
        for span in (
            *((time, time) for time in schedule.departures),
            *(period[:2] for period in schedule.periods),
        )
        for time in span
    ]
    return (min(times), max(times)) if times else None


def describe_variant(
    ids: Iterable[int],
    schedules: Mapping[int, Mapping[int, Schedule]],
    directions: Mapping[int, int],
    others: Sequence[int] = (),
) -> list[Row]:
    """Return the schedule of a variant, which may have several source IDs.

    Args:
        ids: IDs of the variant in the source.
        schedules: Result of ``read_schedules``.
        directions: Directions in which the buses run, by ID.
        others: IDs of the variants that run instead at certain hours.
    """
    merged: dict[int, dict[int, Schedule]] = defaultdict(
        lambda: defaultdict(Schedule)
    )
    for number in ids:
        for day, schedule in schedules.get(number, {}).items():
            target = merged[directions.get(number, BOTH)][day]
            target.departures |= schedule.departures
            target.periods |= schedule.periods

    for day in range(7):
        whole = merged[BOTH].get(day)
        outbound, inbound = merged[OUTBOUND].get(day), merged[INBOUND].get(day)
        if outbound and inbound and outbound.key() == inbound.key():
            # If the source also has a record for both directions at once, the
            # others belong to the same buses and are less exact.
            merged[BOTH].setdefault(day, outbound)
            del merged[OUTBOUND][day], merged[INBOUND][day]
        elif whole:
            for bits in (OUTBOUND, INBOUND):
                single = merged[bits].get(day)
                if single and single.key() == whole.key():
                    del merged[bits][day]

    rows: list[tuple[int, Row]] = []
    for bits in (BOTH, OUTBOUND, INBOUND):
        by_day = merged[bits]
        days: dict[Any, set[int]] = defaultdict(set)
        for day in by_day:
            days[by_day[day].key()].add(day)
        rows += [
            (first, (bits, name_days(same), *describe_schedule(*schedule)))
            for same in days.values()
            for first in [min(same)]
            for schedule in [
                (by_day[first], find_pause(others, schedules, first))
            ]
        ]
    rows.sort(key=lambda row: row[0])  # Keeps the order of the directions.
    return [row for _, row in rows]


def describe_ends(route: Record, days: Set[int]) -> list[Row]:
    """Return the first and the last bus of a route, by direction.

    Args:
        route: Record of the route.
        days: Days of the week for which there are departures in a table.
    """
    result: list[Row] = []
    for prefix, group in (("", WORKDAYS), ("holiday", HOLIDAYS)):
        spans = []
        for way in ("Go", "Back"):
            name = way if prefix else way.lower()
            first = parse_time(route[f"{prefix}{name}FirstBusTime"])
            last = parse_time(route[f"{prefix}{name}LastBusTime"])
            known = first is not None and last is not None
            spans.append(format_span(first, last) if known else "")
        if not any(spans):
            # An empty field only means something if there is a timetable.
            remarks = "".join(
                route[f"{prefix}{'B' if prefix else 'b'}usTimeDesc"]
                + route[f"{prefix}{'H' if prefix else 'h'}eadwayDesc"]
            )
            stopped = NO_SERVICE in remarks or (days and not days & group)
            spans = [NO_SERVICE if stopped else UNKNOWN] * 2
        if spans[0] == spans[1]:
            result.append((BOTH, name_days(group), spans[0], []))
        else:
            result += [
                (bits, name_days(group), span, [])
                for bits, span in zip((OUTBOUND, INBOUND), spans)
                if span
            ]
    half = len(result) // 2
    if [(r[0], r[2]) for r in result[:half]] == [
        (r[0], r[2]) for r in result[half:]
    ]:
        every = name_days(WORKDAYS | HOLIDAYS)
        return [(bits, every, span, []) for bits, _, span, _ in result[:half]]
    return result


def describe_headways(route: Record) -> list[Row]:
    """Return the headways of a route without a timetable."""
    result: list[Row] = []
    for prefix, group in (
        (("peakHeadway", "offPeakHeadway"), WORKDAYS),
        (("holidayPeakHeadway", "holidayOffPeakHeadway"), HOLIDAYS),
    ):
        texts = []
        for name in prefix:
            text = route[name].strip()  # Such as "1015" or "30".
            if text.isdigit():
                numbers = [int(part) for part in re.findall(r"\d\d?", text)]
                texts.append(format_headway(min(numbers), max(numbers)))
            else:
                texts.append("")
        if texts[0] == texts[1]:
            text = texts[0]
        else:
            text = "、".join(
                name + text
                for name, text in zip(("尖峰", "離峰"), texts)
                if text
            )
        if text:
            result.append((BOTH, name_days(group), text, []))
    return result


def list_remarks(workday: str, holiday: str) -> list[str]:
    """Return the remarks for the two kinds of days, without repetitions."""
    result = []
    for day, text in (("平日", workday), ("假日", holiday)):
        text = re.sub(r"\s+", " ", text).strip(" ；;")
        if not text or NO_SERVICE_REMARK.fullmatch(text):
            continue
        if workday.strip() != holiday.strip() and not re.search("[平假]", text):
            text = f"{day}：{text}"
        if text not in result:
            result.append(text)
    return result


def remove_hospital(remark: str) -> str:
    """Leave out what a remark says about the hospital."""
    parts = re.split("[；，]", remark)
    return "；".join(p for p in parts if not HOSPITAL_REMARK.search(p))


def describe_hospital(hours: tuple[str, str]) -> str:
    """Return the remark for a route that passes the hospital at some hours."""
    first, last = map(parse_time, hours)
    if first is None or last is None:
        raise ValueError(f"Invalid hours: {hours}")
    return f"僅 {format_span(first, last)} 行經三總"


def describe_fare(route: Record) -> tuple[str, str]:
    """Return the fare of a route and its buffer zone."""
    name = route["nameZh"].strip()
    fare = route["ticketPriceDescriptionZh"].strip()
    buffer = re.sub(r"\s+", " ", route["segmentBufferZh"]).strip()
    known = (FREE, "") if FREE_ROUTE.match(name) else ("", "")
    known = MISSING_FARES.get(name, known)
    fare = fare or known[0]
    fare = SAME_FARES.get(fare, fare) or UNKNOWN
    buffer = buffer or known[1]
    return fare, buffer or (NONE if fare in SINGLE_FARES else UNKNOWN)


def describe_route(
    route: Record,
    groups: Sequence[Sequence[int]],
    schedules: Mapping[int, Mapping[int, Schedule]],
    directions: Mapping[int, int],
    bypass: int | None = None,
    hours: tuple[str, str] | None = None,
) -> list[Any]:
    """Return everything that the page shows about a route.

    Args:
        route: Record of any variant; they do not differ in these fields.
        groups: Source IDs of every variant.
        schedules: Result of ``read_schedules``.
        directions: Directions in which the buses run, by source ID.
        bypass: Index of the variant that does not pass the hospital.
        hours: When the others pass it, if the source does not tell the
            departures of these variants apart.

    Returns:
        ``[fare, buffer zone, first and last buses, remarks on them,
        headways, remarks on them]``. The headways have a list of rows for
        every variant, or None if its departures are among the others.
    """
    fare, buffer = describe_fare(route)
    days = {day for ids in groups for i in ids for day in schedules.get(i, ())}
    headways: list[list[Row] | None] = []
    for i, ids in enumerate(groups):
        others = [n for own in groups if own is not ids for n in own]
        headways.append(
            describe_variant(
                ids, schedules, directions, others if i == bypass else ()
            )
        )
    if len(headways) == 1 and not headways[0]:
        headways = [describe_headways(route)]
    remarks = [
        [route["busTimeDesc"], route["holidayBusTimeDesc"]],
        [route["headwayDesc"], route["holidayHeadwayDesc"]],
    ]
    notes = []
    if bypass is not None and hours is not None:
        headways[bypass] = None
        remarks = [list(map(remove_hospital, pair)) for pair in remarks]
        notes = [describe_hospital(hours)]
    return [
        fare,
        buffer,
        describe_ends(route, days),
        list_remarks(*remarks[0]),
        headways,
        notes + list_remarks(*remarks[1]),
    ]
