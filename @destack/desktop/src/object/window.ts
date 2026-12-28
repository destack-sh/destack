import { through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { defineObject, device, field } from "@destack/object";
import { schema } from "@destack/schema";
import { controlled } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** Whether the desktop shows a window. */
export const VISIBLE_CONDITION = "visible";

/** The desktop's controller showing windows, releasing a closed one. */
export const SHOW_CONTROLLER = "show";

/** A window's place on its screen, in logical pixels from the screen's top left corner. */
export const WindowBounds = schema.object({
    /** The left edge. */
    x: schema.number(),
    /** The top edge. */
    y: schema.number(),
    /** The width. */
    width: schema.number().positive(),
    /** The height. */
    height: schema.number().positive(),
});
/** A window's place on its screen. */
export type WindowBounds = schema.Infer<typeof WindowBounds>;

/** A native window of this computer: a view or an object's, or the command palette. */
export const window = defineObject(
    {
        name: "window",
        plural: "windows",
        title: t`${plural(argument("count"), { one: "window", other: "windows" })}`,
        scope: device,
        storage: "local",
        fields: {
            /** The link the window shows: a view, or an object opened in the view presenting it. */
            link: field.string(schema.string().min(1)),
            /** Whether it is a view's window, or the command palette floating over the others. */
            kind: field.enum(["view", "palette"]).default("view"),
            /** Where the window sits on its screen, absent until the desktop places it. */
            bounds: field.json(WindowBounds).optional(),
            /** How often the window was asked into focus, which the desktop answers once each. */
            focuses: field.integer().default(0),

            /** The title the desktop shows, absent until it shows the window. */
            title: field.string().optional(),
            /** The browser profile isolating the storage of the origin the window shows. */
            profile: field.string(schema.uuid()).optional(),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
                delete: through("device", "use"),
            },
        },
        traits: [
            controlled({
                conditions: {
                    [VISIBLE_CONDITION]: {
                        controller: SHOW_CONTROLLER,
                        title: t.context("label")`Window`,
                    },
                },
                finalizers: [SHOW_CONTROLLER],
            }),
        ],
    },
    (method) => ({
        /** Open a window at a link, where its bounds place it, a view's unless a palette. */
        open: method.create({ fields: ["link", "kind", "bounds"] }),
        /** Ask the desktop to bring the window into focus. */
        focus: method.mutation({
            title: t.context("action")`Focus`,
            isHidden: true,
            success: t`${argument("objects")} moved to the front`,
            failure: t`Could not move ${argument("objects")} to the front`,
            permission: "write",
        }),
        /** Move or resize the window. */
        place: method.update({ fields: ["bounds"] }),
        /** Close the window. */
        close: method.delete(),
    }),
);
/** A window as its table stores it. */
export type WindowRow = SelectRecord<typeof window.table>;
