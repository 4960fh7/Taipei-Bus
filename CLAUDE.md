# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A static website with a map of all bus stops and routes of Taipei and New Taipei (`index.html`, `app.js`) and a page with line diagrams of the routes (`routes.html`, `routes.js`, `diagram.js`, `details.js`). The user interface is in Traditional Chinese (臺, not 台); code, comments and commit messages are in English.

Plain HTML, CSS and JavaScript without a framework, package manager or bundler. There are no tests and no linter. The files are served as they are (GitHub Pages).

## Commands

There is no build step for the pages: open `index.html` or `routes.html` directly, or serve the root with any static server. Both pages have to keep working from `file://` URLs.

```sh
# Download the source data and regenerate every file in data/ (standard library only, needs network)
python scripts/build_stops.py

# Regenerate the reduced phone fonts and fonts/phone.css
pip install fonttools brotli
python scripts/build_fonts.py
```

- On Windows, use `py` if `python` only opens the Microsoft Store.
- `build_stops.py` always fetches live data, so a run to test a code change also brings in whatever changed at the source. There is no offline mode or option to build a single route.
- `build_fonts.py` needs the original `GlowSansTC-/GlowSansSC-Compressed-Regular.otf` in `fonts/`. They are not in the repository, and not ignored by git either, so don't commit them (9 MB each). Run it when new text contains characters outside the reduced set.

## Generated files

Never edit `data/*.js`, `fonts/phone.css` or `fonts/*.woff2` by hand. To correct bad source data, extend the correction tables in the scripts, which are keyed by route, variant or stop name, and rebuild:

- `corrections.py`: stops, variants, and everything about the line diagrams, such as `WRONG_STOPS`, `OWN_ROUTES`, `BYPASSES`, `LOOPS`, `CIRCLES`, `SPLITS`; a comment above each table explains it
- `marks.py`: `REWRITTEN`, `RENAMED`, `EXPRESSWAYS`
- `route_info.py`: `MISSING_FARES`, `SAME_FARES`

## Data pipeline (`scripts/`)

`build_stops.py` is the only entry point for the data. It merges two sources with the same schema, `blobbus` (Taipei) and `ntpcbus` (New Taipei), and gets roads from OpenStreetMap through the Overpass API. The other modules each do one part:

- `variants.py`: route shapes, put together from the ways between consecutive stops; `variant_labels.py`: short names of the variants
- `route_info.py`: fares and timetables
- `diagrams.py`: merges the trips of routes with the same number into one acyclic graph; uses `expressways.py` and `road_names.py` for virtual stops and road names
- `marks.py`: ends and fare sections in the diagrams
- `corrections.py`: only tables, for what is wrong or unclear in the source

The module docstrings explain the algorithms; read them before changing one.

## Contract between scripts and pages

Each file in `data/` is a script that sets one global (`window.BUS_DATA`, `BUS_SHAPES`, …), because `fetch` does not work from `file://`. The data are compact positional arrays, so a change of format has to be made in the Python writer and in the JavaScript reader together.

- **Index order is shared by all files.** Routes are referred to by their index in `BUS_DATA.routes`. `stop-ids.js` and `diagram-ids.js` are parallel to the nested order of `stops.js` and `diagrams.js`.
- **Served routes** are encoded as `route << 2 | directions`, with bit 1 for outbound and bit 2 for inbound.
- **Shared stop IDs.** A variant in `OWN_ROUTES` (988直) is shown as a route of its own, but has the same stop IDs in the source as the route that it was split from. `owners` in `stop-ids.js` maps such variants to their route. So an arrival time at a stop ID may belong to the other route: check `isOther` of `live.js` before showing it for one of them.
- **Version.** `BUS_DATA.version` is a hash of the content. Files loaded on demand through `loadBusData` (`loader.js`) carry the same version and are rejected if it differs, so commit all files of `data/` from one run together.
- `stops.js`, `shapes.js` (map) and `diagrams.js` (diagrams) are loaded with the page; `variants.js`, `info.js`, `stop-ids.js` and `diagram-ids.js` only when needed.
- The format of a diagram, including the special road values -1, -2 and -3, is documented at the top of `diagram.js`.

## Pages

Classic scripts, not ES modules: each file is wrapped in a function or strict script and shares its API through `window` (`busPage` from `common.js`, `createLive`, `createSearch`, `placeLabels`, `loadBusData`, `lineDiagram`). The order of the `<script>` tags therefore matters. Header, menu and search markup is duplicated in both HTML files.

- `live.js` downloads arrival times in the browser, straight from the source, every 30 seconds. Arrivals do not say which bus is coming; the variant is guessed from the nearest bus on its way.
- `planner.js` finds connections between two stops from the live arrival times alone (there is no timetable by stop); `plan-box.js` shows them. The order of the stops on a trip comes from `diagrams.js` and `diagram-ids.js`, which the map page loads only for this.
- Ordinary routes are purple on the map but grey in the line diagrams, and the red feeder routes are paler on the map. The colours of the map are in `common.js` (`LINE_COLORS`) and `style.css`; `routes.js` (`COLORS`) and `routes.css` override them.
- `roads.js` lists the expressways in the diagrams, which are virtual stops there, for the search of the diagram page.
- `details.js` shows the fares and timetables of `info.js` in the diagrams; the map page has its own version in `app.js`.
- `labels.js` places the stop labels itself instead of leaving it to MapLibre, since route lines count as obstacles.
- The base map is OSM Bright from OpenFreeMap (no API key); `app.js` changes its layers after loading (Chinese names only, no bus stops, coloured road numbers).
- The media query on `<link id="phone-fonts">` defines what counts as a phone; the JavaScript reads it from there. Phones get the reduced fonts and vertical diagrams. `phone.css` also registers the fonts under the names of the map's fonts ("Noto Sans …"), so that the map draws with them.
- `vendor/maplibre-gl/` is a checked-in copy of MapLibre GL JS 5.24.2.
