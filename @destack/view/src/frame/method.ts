import { IconName } from "@destack/icon";
import { Shortcut } from "@destack/locale";
import { Icon, Keybinding, ObjectConnectionState } from "@destack/object";
import { ObjectReference, Refusal } from "@destack/sync";
import { DeclarationReference } from "@destack/package/declare";
import { Format, schema } from "@destack/schema";
import type { ViewLocation } from "../location/location.ts";
import { StatusEntry } from "../status/status.ts";

/** The format of the protocol both sides of a frame speak. */
export const FRAME_FORMAT = new Format("@destack/view", "frame", { current: 12, oldest: 12 });

/** A side of a frame: the framed app, or the shell around it. */
export type FrameSide = "frame" | "shell";

/** A method of the frame protocol: the side that calls it, its parameters, and its answer. */
export interface FrameMethod<From extends FrameSide, Parameters, Result> {
    /** The side that calls it. */
    readonly from: From;
    /** Its parameters. */
    readonly parameters: schema.Schema<Parameters>;
    /** Its answer, none for a notification that the other side does not answer. */
    readonly result: schema.Schema<Result> | undefined;
}

/** The methods of the frame protocol as values: their definition, and the test of a name. */
export const FrameMethod = {
    /** Define a method of the frame protocol. */
    define<const From extends FrameSide, Parameters, Result = never>(method: {
        readonly from: From;
        readonly parameters: schema.Schema<Parameters>;
        readonly result?: schema.Schema<Result>;
    }): FrameMethod<From, Parameters, Result> {
        return { from: method.from, parameters: method.parameters, result: method.result };
    },

    /** Report whether a name is a method of the frame protocol. */
    is(name: string): name is FrameMethodName {
        return Object.hasOwn(FRAME_METHODS, name);
    },
};

/** Where a framed app is: its path below its view, and the objects its screen shows. */
const frameLocation = schema.object({
    /** The path below the view, such as `/tasks/task-…`. */
    path: schema.string(),
    /** The objects the screen shows, by parameter, outermost first. */
    objects: schema.record(schema.string(), ObjectReference),
});
/** Where a framed app is, and the object it shows. */
export const FrameLocation = Object.assign(frameLocation, {
    /** Read a view's location as a frame tells it: its path and the objects its screen shows. */
    of(
        location: Pick<ViewLocation<schema.Object>, "path" | "screen" | "parameters">,
    ): FrameLocation {
        return { path: location.path, objects: location.screen.objects(location.parameters) };
    },

    /** Read the innermost object a location's screen shows, null for a screen showing none. */
    object(location: FrameLocation): ObjectReference | null {
        return Object.values(location.objects).at(-1) ?? null;
    },
});
/** Where a framed app is. */
export type FrameLocation = schema.Infer<typeof frameLocation>;

/** What a framed app shows, as a tab shows its page: a title and an icon. */
export const FrameDocument = schema.object({
    /** The title, the shown object's or the view's. */
    title: schema.string(),
    /** The icon, null for the app's own. */
    icon: Icon.nullable(),
});
/** What a framed app shows. */
export type FrameDocument = schema.Infer<typeof FrameDocument>;

/** Where a shell opens an object: here, a tab, the pane beside, either behind, or a window. */
const framePlacement = schema.enum([
    "here",
    "tab",
    "backgroundTab",
    "beside",
    "besideBackground",
    "window",
]);
/** Where a shell opens an object. */
export type FramePlacement = schema.Infer<typeof framePlacement>;

/** Where a shell opens an object, and where a click asks for it. */
export const FramePlacement = Object.assign(framePlacement, {
    /** Read where a click opens: Command a tab behind, Shift a window, Option beside. */
    of(event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): FramePlacement {
        // a tab, behind unless Shift brings it forward
        if (event.metaKey || event.ctrlKey) {
            return event.shiftKey ? "tab" : "backgroundTab";
        }
        // the pane beside
        else if (event.altKey) {
            return "beside";
        }
        // a window
        else if (event.shiftKey) {
            return "window";
        }
        // the shown tab
        else {
            return "here";
        }
    },
});

/** An action a framed app runs where the person is, as the shell's palette lists it. */
export const FrameAction = schema.object({
    /** The action. */
    action: DeclarationReference,
    /** The title, in the person's language. */
    title: schema.string(),
    /** The icon, null for none. */
    icon: IconName.nullable(),
    /** The key combination running it, null for none. */
    shortcut: Shortcut.nullable(),
});
/** An action a framed app runs where the person is. */
export type FrameAction = schema.Infer<typeof FrameAction>;

/** How present a framed app is: shown and focused, shown, or hidden, as the Page Lifecycle API. */
export const FRAME_LIFECYCLES = ["active", "passive", "hidden"] as const;

/** How present a framed app is. */
export type FrameLifecycle = (typeof FRAME_LIFECYCLES)[number];

/** Where focus enters a frame: at its first or its last element. */
export const FRAME_EDGES = ["first", "last"] as const;

/** Where focus enters a frame. */
export type FrameEdge = (typeof FRAME_EDGES)[number];

/** Where focus moves across a frame's edge: to the next or the previous element. */
export const FRAME_DIRECTIONS = ["forward", "backward"] as const;

/** Where focus moves across a frame's edge. */
export type FrameDirection = (typeof FRAME_DIRECTIONS)[number];

/** A change its home refused, titled by the app in the person's language. */
export const FrameRefusal = Refusal.extend({
    /** What the change did, such as New task. */
    title: schema.string().min(1),
});
/** A change its home refused, titled by the app. */
export type FrameRefusal = schema.Infer<typeof FrameRefusal>;

/** A frame's sync: whether its replicas answer, how many changes wait and which were refused. */
export const FrameSync = schema.object({
    /** Whether the replicas answer. */
    connection: schema.enum(ObjectConnectionState.all),
    /** How many changes wait for their homes. */
    waiting: schema.number().int().min(0),
    /** The changes their homes refused, until dismissed. */
    refusals: schema.array(FrameRefusal),
});
/** A frame's sync. */
export type FrameSync = schema.Infer<typeof FrameSync>;

/** The methods of the frame protocol, by noun and verb. */
export const FRAME_METHODS = {
    // ================================================================================
    // Shell to frame
    // ================================================================================

    /** Forward the shell's keybindings, which the app runs after its own. */
    "keybindings.forward": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ keybindings: schema.array(Keybinding) }),
    }),
    /** Move the app to its screen showing an object. */
    "location.navigate": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ object: ObjectReference }),
        result: schema.null(),
    }),
    /** Move the app to where another frame of its package is, as a sidebar follows its tab. */
    "location.follow": FrameMethod.define({ from: "shell", parameters: FrameLocation }),
    /** Start an action of the app where the person is, as a click does. */
    "action.run": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            action: DeclarationReference,
            input: schema.jsonObject(),
        }),
        result: schema.null(),
    }),
    /** Move focus into the app, to its first or last element. */
    "focus.enter": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ edge: schema.enum(FRAME_EDGES) }),
    }),
    /** Set how present the app is. */
    "lifecycle.set": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ state: schema.enum(FRAME_LIFECYCLES) }),
    }),
    /** Remove a refused change of the app once its person dismisses it. */
    "sync.dismiss": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ id: schema.string() }),
        result: schema.null(),
    }),

    // ================================================================================
    // Frame to shell
    // ================================================================================

    /** Set where the app is. */
    "location.set": FrameMethod.define({ from: "frame", parameters: FrameLocation }),
    /** Set what the app shows. */
    "document.set": FrameMethod.define({ from: "frame", parameters: FrameDocument }),
    /** Open an object the app does not show, in its own app. */
    "object.open": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ object: ObjectReference, placement: FramePlacement }),
    }),
    /** Set the actions the app runs where the person is. */
    "actions.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ actions: schema.array(FrameAction) }),
    }),
    /** Run a keybinding the shell forwarded, which the person pressed in the app. */
    "keybinding.run": FrameMethod.define({ from: "frame", parameters: Keybinding }),
    /** Move focus out of the app, past its last or before its first element. */
    "focus.leave": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ direction: schema.enum(FRAME_DIRECTIONS) }),
    }),
    /** Set the height of the app's content, which an embedding frame takes. */
    "size.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ height: schema.number().min(0) }),
    }),
    /** Show a status of the app in the shell's status bar, in the place of its last entry. */
    "status.show": FrameMethod.define({ from: "frame", parameters: StatusEntry }),
    /** Stop showing a status of the app. */
    "status.hide": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ status: DeclarationReference }),
    }),
    /** Set the app's sync. */
    "sync.set": FrameMethod.define({ from: "frame", parameters: FrameSync }),
    /** Show the app's content once its first render paints, which the shell hides until then. */
    "content.show": FrameMethod.define({ from: "frame", parameters: schema.object({}) }),
};

/** The name of a method of the frame protocol. */
export type FrameMethodName = keyof typeof FRAME_METHODS;

/** The names of the methods a side calls. */
export type FrameMethodFrom<Side extends FrameSide> = {
    [Name in FrameMethodName]: (typeof FRAME_METHODS)[Name]["from"] extends Side ? Name : never;
}[FrameMethodName];

/** The parameters of a method. */
export type FrameParameters<Name extends FrameMethodName> =
    (typeof FRAME_METHODS)[Name] extends FrameMethod<FrameSide, infer Parameters, unknown>
        ? Parameters
        : never;

/** The answer of a method, never for a notification. */
export type FrameResult<Name extends FrameMethodName> =
    (typeof FRAME_METHODS)[Name] extends FrameMethod<FrameSide, unknown, infer Result>
        ? Result
        : never;

/** The message that opens a frame's channel, which the app sends its shell with its port. */
export const FrameConnect = schema.object({
    /** The method that opens a channel. */
    destack: schema.literal("frame.connect"),
    /** The format the app speaks. */
    format: FRAME_FORMAT.field(),
});
/** The message that opens a frame's channel. */
export type FrameConnect = schema.Infer<typeof FrameConnect>;

/** A message on a frame's channel: a request, a notification, or a failed or answered request. */
export const FrameMessage = schema.union([
    schema.object({
        /** The request's number, unique on its side of the channel. */
        id: schema.number().int().min(0),
        /** The method. */
        method: schema.string(),
        /** The method's parameters. */
        parameters: schema.unknown(),
    }),
    schema.object({
        /** The method. */
        method: schema.string(),
        /** The method's parameters. */
        parameters: schema.unknown(),
    }),
    schema.object({
        /** The number of the request it answers. */
        id: schema.number().int().min(0),
        /** Why the request failed. */
        error: schema.object({ message: schema.string() }),
    }),
    schema.object({
        /** The number of the request it answers. */
        id: schema.number().int().min(0),
        /** The method's answer. */
        result: schema.unknown(),
    }),
]);
/** A message on a frame's channel. */
export type FrameMessage = schema.Infer<typeof FrameMessage>;
