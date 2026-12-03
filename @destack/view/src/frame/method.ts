import { ObjectConnectionState } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { StatusItem } from "../status/status.ts";

/** The protocol version both sides of a frame speak, raised on any incompatible change. */
export const FRAME_VERSION = 1;

/** A side of a frame: the app inside it, or Home around it. */
export type FrameSide = "app" | "home";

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

/** A frame's sync: whether its replicas answer, and how many changes wait. */
export const FrameSync = schema.object({
    /** Whether the replicas answer. */
    connection: schema.enum(ObjectConnectionState.all),
    /** How many changes wait for their homes. */
    waiting: schema.number().int().min(0),
});
/** A frame's sync. */
export type FrameSync = schema.Infer<typeof FrameSync>;

/** The methods of the frame protocol, by noun and verb. */
export const FRAME_METHODS = {
    /** Show a status of the app in Home's status bar, in the place of its last item. */
    "status.show": FrameMethod.define({ from: "app", parameters: StatusItem }),
    /** Stop showing a status of the app. */
    "status.hide": FrameMethod.define({
        from: "app",
        parameters: schema.object({ status: DeclarationReference }),
    }),
    /** Set the app's sync. */
    "sync.set": FrameMethod.define({ from: "app", parameters: FrameSync }),
    /** Start an action of the app, which tells the person where it fails, as a click does. */
    "action.run": FrameMethod.define({
        from: "home",
        parameters: schema.object({ action: DeclarationReference }),
        result: schema.null(),
    }),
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

/** The message that opens a frame's channel, which the app sends Home with its port. */
export const FrameConnect = schema.object({
    /** The method that opens a channel. */
    destack: schema.literal("frame.connect"),
    /** The protocol version the app speaks. */
    version: schema.literal(FRAME_VERSION),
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
