import { Message } from "@destack/package";
import { SetStep } from "@destack/scenario";
import { Step } from "../scenario/step.ts";
import { ActionInputDescription, CallStep } from "@destack/object";
import { SimulationStep } from "@destack/environment/simulation/step";
import { schema } from "@destack/schema";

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

/** What a scenario's check saw, and whether that is what it expects. */
export const CheckResult = schema.object({
    /** The value the check saw. */
    seen: schema.json(),
    /** Whether it is the value the check expects. */
    isPassed: schema.boolean(),
});
/** What a scenario's check saw, and whether that is what it expects. */
export type CheckResult = schema.Infer<typeof CheckResult>;

/** A request of a host, such as the editor, to its preview page: what to show and how. */
const previewRequest = schema.discriminatedUnion("destack", [
    schema.object({
        /** Show another scenario in place. */
        destack: schema.literal("show"),
        /** Its name, as `<shown>.<member>`. */
        name: schema.string().min(1),
        /** The globals it renders with, as `Globals` reads them. */
        globals: schema.json(),
        /** The properties a point starts from. */
        properties: schema.jsonObject(),
        /** The axes a point's matrix lays it out along, null for the point alone. */
        matrix: MatrixAxes.nullable(),
        /** Who plays a trajectory's start: the page itself, or its host with real input. */
        start: schema.enum(["page", "host"]),
    }),
    schema.object({
        /** Change the shown point's properties. */
        destack: schema.literal("set"),
        /** The properties and their new values. */
        properties: schema.jsonObject(),
    }),
    schema.object({
        /** Lay the shown matrix out along other axes. */
        destack: schema.literal("axes"),
        /** The axes. */
        axes: MatrixAxes,
    }),
    schema.object({
        /** Act one step of the shown scenario. */
        destack: schema.literal("act"),
        /** The step's position among the scenario's steps. */
        index: schema.number().int().min(0),
    }),
]);

/** An event of an preview page for its host: what it shows, what a step saw, what was picked. */
const previewEvent = schema.discriminatedUnion("destack", [
    schema.object({
        /** A point is shown. */
        destack: schema.literal("point"),
        /** Its name. */
        name: schema.string().min(1),
        /** Its description. */
        description: Message,
        /** The inputs its component's properties take, objects aside. */
        inputs: schema.array(ActionInputDescription),
        /** The value of each input. */
        values: schema.jsonObject(),
    }),
    schema.object({
        /** A scenario is shown. */
        destack: schema.literal("scenario"),
        /** Its name. */
        name: schema.string().min(1),
        /** Its description. */
        description: Message,
        /** Its steps, in order. */
        steps: schema.array(schema.union([SetStep, Step, CallStep, SimulationStep])),
    }),
    schema.object({
        /** A scenario's step ran. */
        destack: schema.literal("step"),
        /** The step's position. */
        index: schema.number().int().min(0),
        /** The result of each of its checks. */
        results: schema.array(CheckResult),
    }),
    schema.object({
        /** A person picked a cell of the matrix, or opened it on its own. */
        destack: schema.enum(["cell", "open"]),
        /** The values the cell lays out. */
        values: schema.jsonObject(),
    }),
]);

/** A request of a host to its preview page. */
export const PreviewRequest = Object.assign(previewRequest, {
    /** Send a request to an preview page of an origin. */
    send(page: Window, message: PreviewRequest, origin: string): void {
        page.postMessage(previewRequest.parse(message), origin);
    },

    /** Read a host's request from an origin, absent for anyone else's, refusing a bad one. */
    read(event: MessageEvent<unknown>, origin: string): PreviewRequest | undefined {
        return isDestack(event, origin) ? previewRequest.parse(event.data) : undefined;
    },
});
/** A request of a host to its preview page. */
export type PreviewRequest = schema.Infer<typeof previewRequest>;

/** An event of an preview page for its host. */
export const PreviewEvent = Object.assign(previewEvent, {
    /** Send an event to the page's host of an origin, none without a host. */
    send(message: PreviewEvent, origin: string): void {
        if (window.parent !== window) {
            window.parent.postMessage(previewEvent.parse(message), origin);
        }
    },

    /** Read a page's event from an origin, absent for anyone else's, refusing a bad one. */
    read(event: MessageEvent<unknown>, origin: string): PreviewEvent | undefined {
        return isDestack(event, origin) ? previewEvent.parse(event.data) : undefined;
    },
});
/** An event of an preview page for its host. */
export type PreviewEvent = schema.Infer<typeof previewEvent>;

/** Report whether an event carries a Destack page's message from an origin. */
function isDestack(event: MessageEvent<unknown>, origin: string): boolean {
    const { data } = event;

    return (
        event.origin === origin && typeof data === "object" && data !== null && "destack" in data
    );
}
