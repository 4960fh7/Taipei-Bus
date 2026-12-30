/**
 * Placement of the stop labels. MapLibre could do this as well, but not with
 * lines as obstacles or with some dots being less important than others.
 */
(() => {
  "use strict";

  // Places around the dot, by preference: right, left, below, above, the four
  // corners, then right and left but shifted up or down by half the height.
  const PLACES = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0.5], [1, -0.5], [-1, 0.5], [-1, -0.5],
  ];
  const BLOCKED = 1000; // Cost of overlapping a label or an important dot.
  const MARGIN = 1.5; // Free pixels around a label.
  const CELL = 64; // Size of the cells of the spatial index, in pixels.
  const LINE_CELL = 4; // The same for the lines, which are rasterised.

  const toKey = (column, row) => column * 0x100000 + row;

  /** Spatial index: cell -> items whose bounding box touches it. */
  class Grid {
    #cells = new Map();
    #query = 0;

    #visit({ x, y, reachX, reachY }, visitor) {
      const right = Math.floor((x + reachX) / CELL);
      const bottom = Math.floor((y + reachY) / CELL);
      for (let i = Math.floor((x - reachX) / CELL); i <= right; i += 1) {
        for (let j = Math.floor((y - reachY) / CELL); j <= bottom; j += 1) {
          visitor(toKey(i, j));
        }
      }
    }

    add(item) {
      this.#visit(item, (key) => {
        const cell = this.#cells.get(key);
        if (cell) cell.push(item);
        else this.#cells.set(key, [item]);
      });
    }

    /** Items in the cells that `box` touches, each one once. */
    near(box) {
      this.#query += 1;
      const found = [];
      this.#visit(box, (key) => {
        for (const item of this.#cells.get(key) ?? []) {
          if (item.query === this.#query) continue;
          item.query = this.#query;
          found.push(item);
        }
      });
      return found;
    }
  }

  /** Return the label rectangle, as centre and half size, for a place. */
  function createBox({ x, y, width, height, gap }, [sideX, sideY]) {
    let offsetX = sideX * (gap + width / 2);
    let offsetY = sideY * height;
    if (Math.abs(sideY) === 1) {
      offsetY = sideY * (gap + height / 2);
      // At the corners, the label starts or ends at the dot.
      offsetX = sideX * Math.max(0, width / 2 - gap);
    }
    return {
      x: x + offsetX,
      y: y + offsetY,
      reachX: width / 2 + MARGIN,
      reachY: height / 2 + MARGIN,
      offsetX,
      offsetY,
    };
  }

  function boxesOverlap(a, b) {
    return (
      Math.abs(a.x - b.x) < a.reachX + b.reachX &&
      Math.abs(a.y - b.y) < a.reachY + b.reachY
    );
  }

  function coversDot(box, { x, y, radius }) {
    const outsideX = Math.max(0, Math.abs(x - box.x) - box.reachX);
    const outsideY = Math.max(0, Math.abs(y - box.y) - box.reachY);
    return outsideX * outsideX + outsideY * outsideY < radius * radius;
  }

  /** Mark the small cells that the lines pass through. */
  function rasterise(lines) {
    const cells = new Set();
    for (const [x1, y1, x2, y2] of lines) {
      const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / LINE_CELL) || 1;
      for (let i = 0; i <= steps; i += 1) {
        const x = x1 + ((x2 - x1) * i) / steps;
        const y = y1 + ((y2 - y1) * i) / steps;
        cells.add(toKey(Math.floor(x / LINE_CELL), Math.floor(y / LINE_CELL)));
      }
    }
    return cells;
  }

  /** Share of a box that lies on lines, from 0 to 1. */
  function lineShare({ x, y, reachX, reachY }, cells) {
    const right = Math.floor((x + reachX) / LINE_CELL);
    const bottom = Math.floor((y + reachY) / LINE_CELL);
    let hits = 0;
    let total = 0;
    for (let i = Math.floor((x - reachX) / LINE_CELL); i <= right; i += 1) {
      for (let j = Math.floor((y - reachY) / LINE_CELL); j <= bottom; j += 1) {
        total += 1;
        if (cells.has(toKey(i, j))) hits += 1;
      }
    }
    return hits / total;
  }

  /**
   * Greedily place labels next to their dots, the first ones first.
   *
   * Every label takes the cheapest of the PLACES around its dot. A label that
   * would overlap another one or an important dot in all of them is left out,
   * unless `showAll` is set. With n labels that have at most k neighbours,
   * this takes O(n k) time and O(n) space, besides the cells of the lines.
   *
   * @param {object} input All positions are in pixels.
   * @param {{id: number, x: number, y: number, width: number, height: number,
   *   gap: number}[]} input.labels Labels by descending priority.
   * @param {{x: number, y: number, radius: number, important: boolean}[]}
   *   input.dots Dots that the labels should not cover.
   * @param {number[][]} input.lines Segments [x1, y1, x2, y2] to avoid.
   * @param {boolean} input.showAll Whether to show labels without free place.
   * @param {Map<number, object>} input.previous Earlier result. Its places are
   *   kept where possible, so that labels do not jump.
   * @returns {Map<number, {place: number[], offsetX: number,
   *   offsetY: number}>} Offset of the centre from the dot, by label.
   */
  function placeLabels({ labels, dots, lines, showAll, previous }) {
    const dotGrid = new Grid();
    for (const dot of dots) {
      dotGrid.add({ ...dot, reachX: dot.radius, reachY: dot.radius });
    }
    const labelGrid = new Grid();
    const lineCells = rasterise(lines);

    /** Cost of a box, or any value from `limit` on once that is reached. */
    const getCost = (box, limit) => {
      let cost = 0;
      for (const other of labelGrid.near(box)) {
        if (boxesOverlap(box, other)) cost += BLOCKED;
        if (cost >= limit) return cost;
      }
      for (const dot of dotGrid.near(box)) {
        if (coversDot(box, dot)) cost += dot.important ? BLOCKED : 1;
        if (cost >= limit) return cost;
      }
      if (lineCells.size > 0) cost += 3 * lineShare(box, lineCells);
      return cost;
    };

    const result = new Map();
    for (const label of labels) {
      const known = previous.get(label.id)?.place;
      let best = null;
      let lowest = showAll ? Infinity : BLOCKED;
      for (const place of known === undefined ? PLACES : [known, ...PLACES]) {
        const box = createBox(label, place);
        const cost = getCost(box, lowest);
        if (cost < lowest) {
          lowest = cost;
          best = { place, box };
          if (cost === 0) break;
        }
      }
      if (best === null) continue;
      const { place, box } = best;
      labelGrid.add(box);
      const { offsetX, offsetY } = box;
      result.set(label.id, { place, offsetX, offsetY });
    }
    return result;
  }

  window.placeLabels = placeLabels;
})();
