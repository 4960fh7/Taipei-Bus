"use strict";

/**
 * Search box with a suggestion list.
 *
 * `options` are { type, name, label, ... } objects in display order, routes
 * before roads and stops. Roads can also be found by their `aliases`. `render`
 * turns one into a DOM node, `onPreview` receives the option being pointed at
 * (or null) and `onSelect` the chosen one.
 */
window.createSearch = ({
  input,
  list,
  options,
  render,
  onPreview,
  onSelect,
}) => {
  const CHUNK = 60; // Suggestions added to the DOM at a time.

  /** Ignore case, spaces, full-width forms and the 台/臺 variants. */
  function normalize(text) {
    return text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/g, "")
      .replaceAll("台", "臺");
  }

  const entries = options.map((option) => ({
    option,
    name: normalize(option.name),
    label: normalize(option.label),
    aliases: (option.aliases ?? []).map(normalize),
  }));

  /**
   * Options containing the query: exact names first, then routes, roads and
   * stops, with names starting with the query ahead of the others. O(n) for n
   * options, because they are already sorted.
   */
  function findPartial(query) {
    const exact = [];
    const groups = { route: [[], []], road: [[], []], stop: [[], []] };
    for (const entry of entries) {
      // Look at the direction only when the query asks for one, or "東" would
      // match every eastbound stop.
      const text = query.includes("(往") ? entry.label : entry.name;
      const found = [text, ...entry.aliases].filter((t) => t.includes(query));
      if (found.length === 0) continue;
      const isStart = found.some((t) => t.startsWith(query));
      if (found.includes(query)) exact.push(entry.option);
      else groups[entry.option.type][isStart ? 0 : 1].push(entry.option);
    }
    return {
      exact: exact.length > 0,
      matches: [...exact, ...Object.values(groups).flat(2)],
    };
  }

  /**
   * Options at the smallest Hamming distance (Hamming, 1950) from the query.
   * Names of another length are padded, so each missing or extra character
   * counts as one difference. Ties prefer equal lengths, then the longest
   * common prefix. O(n m + k log k) for n options of length m and k results.
   */
  function findNearest(query) {
    let shortest = query.length; // At least one character has to match.
    let nearest = [];
    for (const { option, name } of entries) {
      const extra = Math.abs(name.length - query.length);
      const shared = Math.min(name.length, query.length);
      let distance = extra;
      let prefix = 0;
      for (let i = 0; i < shared; i += 1) {
        if (name[i] !== query[i]) distance += 1;
        else if (prefix === i) prefix += 1;
      }
      if (distance > shortest || distance >= query.length) continue;
      if (distance < shortest) {
        shortest = distance;
        nearest = [];
      }
      nearest.push({ option, extra, prefix });
    }
    return nearest
      .sort((a, b) => a.extra - b.extra || b.prefix - a.prefix)
      .map(({ option }) => option);
  }

  let matches = [];
  let active = -1; // Index of the option that Enter selects.
  let pointed = null; // Option under the mouse.

  function renderChunk() {
    const start = list.childElementCount;
    list.append(
      ...matches.slice(start, start + CHUNK).map((option, offset) => {
        const item = document.createElement("li");
        item.id = `${list.id}-${start + offset}`;
        item.role = "option";
        item.ariaSelected = "false";
        item.append(render(option));
        return item;
      }),
    );
  }

  function setActive(index) {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    while (index >= list.childElementCount) renderChunk();
    const item = list.children[index];
    if (item) {
      item.setAttribute("aria-selected", "true");
      item.scrollIntoView({ block: "nearest" });
      input.setAttribute("aria-activedescendant", item.id);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function show(results) {
    matches = results;
    active = -1;
    pointed = null;
    onPreview(null);
    list.replaceChildren();
    renderChunk();
    list.hidden = matches.length === 0;
    list.scrollTop = 0;
    input.setAttribute("aria-expanded", String(!list.hidden));
    input.removeAttribute("aria-activedescendant");
  }

  function update() {
    const query = normalize(input.value);
    if (!query) {
      show([]);
      return;
    }
    const { exact, matches: partial } = findPartial(query);
    show(partial);
    if (exact) setActive(0);
  }

  function select(option) {
    input.value = "";
    show([]);
    input.blur();
    onSelect(option);
  }

  /** Select the active option, or offer the most similar names. */
  function submit() {
    if (active >= 0) {
      select(matches[active]);
      return;
    }
    const query = normalize(input.value);
    if (!query) return;
    const { matches: partial } = findPartial(query);
    show([...new Set([...partial, ...findNearest(query)])]);
    if (matches.length > 0) {
      setActive(0);
      onPreview(matches[0]);
    }
  }

  function move(step) {
    if (matches.length === 0) return;
    const last = matches.length - 1;
    const next = Math.min(last, Math.max(0, active + step));
    setActive(next);
    onPreview(matches[next]);
  }

  input.addEventListener("input", (event) => {
    // Unfinished phonetic input (e.g. Zhuyin) is not a query yet.
    if (!event.isComposing) update();
  });
  input.addEventListener("compositionend", update);
  input.addEventListener("focus", update);
  input.addEventListener("blur", () => show([]));
  input.addEventListener("keydown", (event) => {
    // This Enter confirms a character in the input method (229 in Safari).
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") submit();
    else if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") move(-1);
    else if (event.key === "Escape") {
      input.value = "";
      show([]);
    } else return;
    event.preventDefault();
  });

  const optionAt = (event) => {
    const item = event.target.closest("li[role=option]");
    return item ? matches[[...list.children].indexOf(item)] : null;
  };
  list.addEventListener("pointerover", (event) => {
    const option = optionAt(event);
    if (option === pointed) return;
    pointed = option;
    onPreview(option);
  });
  list.addEventListener("pointerleave", () => {
    pointed = null;
    onPreview(null);
  });
  list.addEventListener("mousedown", (event) => {
    event.preventDefault(); // Keep the focus, and so the list, while clicking.
  });
  list.addEventListener("click", (event) => {
    const option = optionAt(event);
    if (option) select(option);
  });
  list.addEventListener("scroll", () => {
    if (list.scrollTop + 2 * list.clientHeight > list.scrollHeight) {
      renderChunk();
    }
  });
};
