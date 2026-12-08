import manifest from "../../package.json" with { type: "json" };

/** The state units, element builders and painters the package exports, which show no examples. */
const STATE = new Set([
    "action",
    "build",
    "collection",
    "drag",
    "focus",
    "interaction",
    "markdown",
    "position",
    "render",
    "selection",
    "sky",
    "toggle-state",
    "virtualizer",
]);

/** The components only browser scenarios show: those that paint, and those on a view's page. */
const BROWSER: ReadonlySet<string> = new Set(["canvas", "frame"]);

/** The component directories the package exports with examples, outside its styles. */
export const DIRECTORIES = Object.keys(manifest.exports)
    .filter((path) => !path.includes("*") && !path.endsWith(".css") && !path.endsWith(".stylex"))
    .map((path) => path.slice(2))
    .filter((name) => !name.includes("/") && !STATE.has(name) && !BROWSER.has(name));
