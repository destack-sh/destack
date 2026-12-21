import { schema } from "@destack/schema";

/** The parameter of a page's address with the view to show the first scenario of. */
export const VIEW_PARAMETER = "view";

/** The member name of a view's scenario without steps, drawn when the view has none of its own. */
export const BARE_SCENARIO = "bare";

/** A value an axis takes, with its title in the person's language. */
const MatrixValue = schema.object({
    /** The value. */
    value: schema.json(),
    /** The value as people read it. */
    title: schema.string(),
});

/** One axis a matrix lays a point out along: a property and the values it takes. */
const MatrixAxis = schema.object({
    /** The property. */
    name: schema.string().min(1),
    /** Its values, in order. */
    values: schema.array(MatrixValue).min(1),
});

/** The axes a matrix lays a point out along: its columns, and its rows where it has them. */
export const MatrixAxes = schema.object({
    /** The property the columns vary. */
    columns: MatrixAxis,
    /** The property the rows vary, none for one row. */
    rows: MatrixAxis.exactOptional(),
});
/** The axes a matrix lays a point out along. */
export type MatrixAxes = schema.Infer<typeof MatrixAxes>;

/** What a page shows: a scenario by name, its globals, properties, axes and start's player. */
const scenarioAddress = schema.object({
    /** The scenario's name, as `<shown>.<member>`. */
    name: schema.string().min(1),
    /** The globals it renders with, as `Globals` reads them. */
    globals: schema.json(),
    /** The properties a point starts from. */
    properties: schema.jsonObject(),
    /** The axes a point's matrix lays it out along, null for the point alone. */
    matrix: MatrixAxes.nullable(),
    /** Who plays a trajectory's start: the page itself, or its driver with real input. */
    start: schema.enum(["page", "driver"]),
});

/** What a page shows, read from and written to the page's URL. */
export const ScenarioAddress = Object.assign(scenarioAddress, {
    /** Find the scenario an address shows: its own, else its view's first, else a bare view's. */
    scenario(url: URL, scenarios: readonly string[], views: readonly string[]): string {
        // read the address's scenario and view
        const named = url.searchParams.get("name");
        const view = url.searchParams.get(VIEW_PARAMETER);

        // find the first scenario of the view, or of the page
        const first =
            view === null ? scenarios[0] : scenarios.find((name) => name.startsWith(`${view}.`));

        // take the address's own scenario
        if (named !== null) {
            return named;
        }
        // else the first of its view, or of the page
        else if (first !== undefined) {
            return first;
        }
        // else its view drawn bare, when the view has no scenario of its own
        else if (view !== null && views.includes(view)) {
            return `${view}.${BARE_SCENARIO}`;
        }
        // else refuse
        else {
            throw new TypeError(
                view === null ? "the page has no scenario" : `view '${view}' has no scenario`,
            );
        }
    },

    /** Read the address in a URL, showing the given scenario where the URL gives none. */
    read(url: URL, name: string): ScenarioAddress {
        // read each part where the address writes it, defaulting the rest
        const { searchParams } = url;
        const globals: unknown = JSON.parse(searchParams.get("globals") ?? "{}");
        const properties: unknown = JSON.parse(searchParams.get("properties") ?? "{}");
        const matrix: unknown = JSON.parse(searchParams.get("matrix") ?? "null");
        const start = searchParams.get("start") === "driver" ? "driver" : "page";

        return scenarioAddress.parse({
            name: searchParams.get("name") ?? name,
            globals,
            properties,
            matrix,
            start,
        });
    },

    /** Write an address into a copy of a URL, keeping the URL's other parameters. */
    url(address: ScenarioAddress, base: URL): URL {
        // write each part of the address
        const url = new URL(base);
        url.searchParams.set("name", address.name);
        url.searchParams.set("globals", JSON.stringify(address.globals));
        url.searchParams.set("properties", JSON.stringify(address.properties));
        url.searchParams.set("start", address.start);

        // write the axes only for a point laid out as a matrix
        if (address.matrix === null) {
            url.searchParams.delete("matrix");
        }
        // otherwise write them
        else {
            url.searchParams.set("matrix", JSON.stringify(address.matrix));
        }

        return url;
    },
});
/** What a page shows. */
export type ScenarioAddress = schema.Infer<typeof scenarioAddress>;
