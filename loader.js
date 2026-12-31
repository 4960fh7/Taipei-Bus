/** Loads the bus data that is only needed in some cases. */
(() => {
  "use strict";

  /**
   * Load a file of data/ as a script, which also works from file:// URLs.
   *
   * @param {string} name File name.
   * @param {string} variable Global variable that the file sets.
   * @param {string} version Version of the bus data on the page.
   * @returns {Promise<object>} Fails if the file belongs to another version.
   */
  window.loadBusData = (name, variable, version) =>
    new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `data/${name}?${version}`;
      script.addEventListener("load", () => {
        const loaded = window[variable];
        if (loaded?.version === version) resolve(loaded);
        else reject(new Error(`${name} belongs to other bus data.`));
      });
      script.addEventListener("error", () => {
        reject(new Error(`${name} could not be loaded.`));
      });
      document.head.append(script);
      script.remove(); // Still loads and runs.
    });
})();
