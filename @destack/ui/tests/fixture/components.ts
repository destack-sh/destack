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

/** The components whose examples all paint, which only browser scenarios show. */
const PAINTED: ReadonlySet<string> = new Set(["canvas"]);

/** The component directories the package exports with examples, outside its styles. */
export const DIRECTORIES = Object.keys(manifest.exports)
    .filter((path) => !path.includes("*") && !path.endsWith(".css") && !path.endsWith(".stylex"))
    .map((path) => path.slice(2))
    .filter((name) => !STATE.has(name) && !PAINTED.has(name));
