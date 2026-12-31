/** Menu in the header that leads to the other page. */
(() => {
  "use strict";

  const button = document.getElementById("menu-button");
  const menu = document.getElementById("menu");

  function toggle(isOpen) {
    menu.hidden = !isOpen;
    button.ariaExpanded = String(isOpen);
  }

  button.addEventListener("click", () => toggle(menu.hidden));
  // Also closes when the user turns to something else, such as the map.
  document.addEventListener("pointerdown", ({ target }) => {
    if (!menu.contains(target) && !button.contains(target)) toggle(false);
  });
  document.addEventListener("keydown", ({ key }) => {
    if (key !== "Escape" || menu.hidden) return;
    toggle(false);
    button.focus();
  });
  document.getElementById("menu-area").addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (next !== null && !event.currentTarget.contains(next)) toggle(false);
  });
  // The browser may bring the page back as it was left.
  window.addEventListener("pagehide", () => toggle(false));
})();
