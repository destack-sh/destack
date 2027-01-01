import manifest from "../../package.json" with { type: "json" };

/** The state units, element builders and painters the package exports, which show no examples. */
const STATE = new Set([
    "action",
    "build",
    "collection",
    "disclosure",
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

/** The components only browser scenarios show: painters, and readers of a view's objects. */
const BROWSER: ReadonlySet<string> = new Set([
    "backdrop",
    "backup",
    "connection",
    "favicon",
    "frame",
    "history",
    "horizon",
    "object-activity",
    "object-card",
    "object-children",
    "object-chip",
    "object-embed",
    "object-item",
    "object-layout",
    "object-layout-options",
    "object-mention",
    "object-phase",
    "object-picture",
    "object-presence",
    "object-condition",
    "object-cover",
    "object-request",
    "object-share",
    "object-type",
    "object-upload",
    "overlay",
    "revision",
    "screen",
    "object-chart",
    "subject-field",
    "widget",
]);

/** The component directories the package exports with examples, outside its styles. */
export const DIRECTORIES = Object.keys(manifest.exports)
    .filter((path) => !path.includes("*") && !path.endsWith(".css") && !path.endsWith(".stylex"))
    .map((path) => path.slice(2))
    .filter((name) => !name.includes("/") && !STATE.has(name) && !BROWSER.has(name));
