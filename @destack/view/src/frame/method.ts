import { Failure } from "@destack/error";
import { IconName } from "@destack/icon";
import { Message } from "@destack/locale";
import { Glyph, Icon, Keybinding, ObjectAppearance, ObjectSync, Transfer } from "@destack/object";
import { ObjectReference, Refusal } from "@destack/sync";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { Format, schema } from "@destack/schema";
import { ViewPath } from "@destack/package/manifest";
import { ConfirmationRequest } from "../declare/confirmation.ts";
import { LocationChange, LocationState } from "../location/location.ts";
import { ActionAnswer, ActionStatus } from "../page/action.ts";
import { MenuChoice, MenuEntry } from "../page/menu.ts";
import { StatusEntry } from "../status/status.ts";
import { ActionEntry } from "../palette/entry.ts";
import { FrameBadge } from "./badge.ts";
import { WindowSize } from "../page/window.ts";
import { FramePlacement } from "./placement.ts";
export { FramePlacement };

/** The format of the protocol both sides of a frame speak. */
export const FRAME_FORMAT = new Format("@destack/view", "frame", { current: 82, oldest: 79 });

/** A side of a frame: the framed app, or the shell around it. */
export type FrameSide = "frame" | "shell";

/** The sides that call a method: one side, or both. */
export type FrameCaller = FrameSide | "both";

/** A method of the frame protocol: the sides that call it, its parameters, and its answer. */
export interface FrameMethod<From extends FrameCaller, Parameters, Result> {
    /** The sides that call it. */
    readonly from: From;
    /** Its parameters. */
    readonly parameters: schema.Schema<Parameters>;
    /** Its answer, none for a notification that the other side does not answer. */
    readonly result: schema.Schema<Result> | undefined;
}

/** The methods of the frame protocol as values: their definition, and the test of a name. */
export const FrameMethod = {
    /** Define a method of the frame protocol. */
    define<const From extends FrameCaller, Parameters, Result = never>(method: {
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

/** An entry of a framed app's history, as its shell keeps it. */
export const FrameEntry = schema.object({
    /** The path below the app's view. */
    path: ViewPath,
    /** The entry's key, kept across replaces, as the Navigation API's. */
    key: schema.string().min(1),
    /** The position in the entries. */
    index: schema.number().int().min(0),
    /** The objects the path addresses, null for an entry opened by its path alone. */
    state: LocationState.nullable(),
    /** The entry behind it, null for the first. */
    previous: schema
        .object({
            /** The path below the app's view. */
            path: ViewPath,
            /** The objects the path addresses, null for an entry opened by its path alone. */
            state: LocationState.nullable(),
        })
        .nullable(),
    /** How the shell made it current: added, in place of the last, or stepped to. */
    type: schema.enum(["push", "replace", "traverse"]),
});
/** An entry of a framed app's history, as its shell keeps it. */
export type FrameEntry = schema.Infer<typeof FrameEntry>;

/** A location of an app: its installation and a path below its view. */
export const FrameLocation = schema.object({
    /** The name of the app's installation. */
    installation: schema.string().min(1),
    /** The path below the app's view. */
    path: ViewPath,
});
/** A location of an app: its installation and a path below its view. */
export type FrameLocation = schema.Infer<typeof FrameLocation>;

/** A box in a frame's own viewport, in CSS pixels, a point being a box without size. */
export const FrameRect = schema.object({
    /** The left edge. */
    x: schema.number(),
    /** The top edge. */
    y: schema.number(),
    /** The width. */
    width: schema.number().min(0),
    /** The height. */
    height: schema.number().min(0),
});
/** A box in a frame's own viewport. */
export type FrameRect = schema.Infer<typeof FrameRect>;

/** A question for the person before an action runs, as frames send it. */
export const FrameQuestion = schema.object({
    /** The action. */
    action: DeclarationReference,
    /** The values so far. */
    values: schema.jsonObject(),
    /** The title of its one target, null for several or none. */
    title: schema.union([schema.string(), Message]).nullable(),
    /** The names of the inputs the person still gives. */
    asked: schema.array(schema.string().min(1)),
    /** The box of the control the person pressed, in the asking frame's viewport, null for none. */
    anchor: FrameRect.nullable(),
    /** Whether it asks again once the last answer ran, as forms creating more do. */
    isAgain: schema.boolean(),
});
/** A question for the person before an action runs. */
export type FrameQuestion = schema.Infer<typeof FrameQuestion>;

/** A text of a toast: a person's own as written, or a message each page renders in its language. */
export const ToastText = schema.union([schema.string().min(1), Message]);
/** A text of a toast. */
export type ToastText = schema.Infer<typeof ToastText>;

/** The kind of a toast. */
export const ToastType = schema.enum(["default", "success", "error", "warning", "info", "loading"]);
/** The kind of a toast. */
export type ToastType = schema.Infer<typeof ToastType>;

/** A toast of a framed app, which its shell shows for it. */
export const FrameToast = schema.object({
    /** The id of the toast, which a later toast with the same id replaces. */
    id: schema.string().min(1),
    /** The kind of the toast. */
    type: ToastType,
    /** The icon of a toast of the default kind, null without one. */
    icon: IconName.nullable(),
    /** The main text. */
    title: ToastText,
    /** The text under the title, null without one. */
    description: ToastText.nullable(),
    /** The text of the button, null without one. */
    button: ToastText.nullable(),
    /** Whether it stays until dismissed. */
    isLasting: schema.boolean(),
});

/** A toast of a framed app. */
export type FrameToast = schema.Infer<typeof FrameToast>;

/** How a toast left: by its button, or without it. */
export const ToastOutcome = schema.enum(["pressed", "dismissed"]);
/** How a toast left. */
export type ToastOutcome = schema.Infer<typeof ToastOutcome>;

/** What a framed app shows, as a tab shows its page: a title, an icon and the object. */
export const FrameDocument = schema.object({
    /** The title: the shown object's, else the app's at its start, else the route's. */
    title: schema.string(),
    /** The icon, null for the app's own. */
    icon: Icon.nullable(),
    /** The innermost object the route shows, null for a route showing none. */
    object: ObjectReference.nullable(),
    /** The action creating an object there, null where the person creates none. */
    creation: ActionEntry.nullable(),
});
/** What a framed app shows. */
export type FrameDocument = schema.Infer<typeof FrameDocument>;

/** How the person's space presents the installation a frame shows. */
export const FrameAppearance = schema.object({
    /** The title, in the person's language. */
    title: schema.string().min(1),
    /** The icon: an emoji, a named icon, or the address of an image. */
    icon: schema.union([Glyph, schema.object({ source: schema.string().min(1) })]),
});
/** How a space presents the installation a frame shows. */
export type FrameAppearance = schema.Infer<typeof FrameAppearance>;

/** A surface a framed app asks its shell to draw over the window, anchored in the app. */
export const FrameOverlay = schema.union([
    schema.object({
        /** A menu of the app's actions on what the person points at. */
        kind: schema.literal("menu"),
        /** The menu's entries. */
        entries: schema.array(MenuEntry),
    }),
]);
/** A surface a framed app asks its shell to draw. */
export type FrameOverlay = schema.Infer<typeof FrameOverlay>;

/** How present a framed app is: shown and focused, shown, or hidden, as the Page Lifecycle API. */
export const FRAME_LIFECYCLES = ["active", "passive", "hidden"] as const;

/** How present a framed app is. */
export type FrameLifecycle = (typeof FRAME_LIFECYCLES)[number];

/** Where focus enters a frame: its page, as a tab opens, or its first or last element. */
export const FRAME_EDGES = ["page", "first", "last"] as const;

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
    /** The text the person wrote in it, empty for none. */
    text: schema.string(),
});
/** A change its home refused, titled by the app. */
export type FrameRefusal = schema.Infer<typeof FrameRefusal>;

/** A frame's sync, with each refused change titled by the app. */
export const FrameSync = ObjectSync.extend({
    /** The changes the frame pushes to their homes. */
    push: ObjectSync.shape.push.extend({
        /** The changes their homes refused, until dismissed. */
        refusals: schema.array(FrameRefusal),
        /** The change whose pushes keep failing, which the later ones wait for, null for none. */
        failing: FrameRefusal.nullable(),
    }),
});
/** A frame's sync. */
export type FrameSync = schema.Infer<typeof FrameSync>;

/** The room a shell's controls take from an app's header at each end, in CSS pixels. */
export const HeaderInset = schema.object({
    /** The room at its start. */
    start: schema.number().min(0),
    /** The room at its end. */
    end: schema.number().min(0),
});
/** The room a shell's controls take from an app's header. */
export type HeaderInset = schema.Infer<typeof HeaderInset>;

/** The CSS properties a mounted app reads the room from, in the frame the shell sets it. */
export const HEADER_INSET = {
    start: "--destack-header-start",
    end: "--destack-header-end",
} as const satisfies Record<keyof HeaderInset, string>;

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
    /** Show the setting values the shell previews, by their setting's name. */
    "setting.preview": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ values: schema.record(schema.string(), schema.json()) }),
    }),
    /** Set the window's size, bottom inset and inspector state. */
    "window.set": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            size: WindowSize,
            bottom: schema.number().min(0),
            isInspecting: schema.boolean(),
        }),
    }),
    /** Set the installation as the person's space presents it. */
    "installation.set": FrameMethod.define({ from: "shell", parameters: FrameAppearance }),
    /** Set the badges on the app's objects. */
    "badges.set": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ objects: schema.record(schema.string(), FrameBadge) }),
    }),
    /** Set how an object the app follows appears, null while the person cannot read it. */
    "appearance.set": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            object: ObjectReference,
            appearance: ObjectAppearance.schema.nullable(),
        }),
    }),
    /** Fail how an object the app follows appears, when the shell cannot read it. */
    "appearance.fail": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ object: ObjectReference, failure: Failure }),
    }),
    /** Set the entry the app shows. */
    "navigation.entry": FrameMethod.define({ from: "shell", parameters: FrameEntry }),
    /** Move focus into the app, to its page or its first or last element. */
    "focus.enter": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ edge: schema.enum(FRAME_EDGES) }),
    }),
    /** Type early keys into the app's focused field. */
    "focus.type": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ text: schema.string() }),
    }),
    /** Set how present the app is. */
    "lifecycle.set": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ state: schema.enum(FRAME_LIFECYCLES) }),
    }),
    /** Set the room the shell's controls take from the app's header. */
    "header.set": FrameMethod.define({
        from: "shell",
        parameters: HeaderInset,
    }),
    /** Follow the input of an entry of the app's open menu by a text, or stop at null. */
    "menu.follow": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            action: DeclarationReference,
            text: schema.string().nullable(),
        }),
    }),
    /** Run an entry of the app's open menu, with its input's value where it asks for one. */
    "menu.run": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            action: DeclarationReference,
            value: schema.json().exactOptional(),
        }),
    }),
    /** Show what an entry of the app's open menu would do with a value, or stop at null. */
    "menu.preview": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            action: DeclarationReference,
            value: schema.json().nullable(),
        }),
    }),
    /** Create an object with a title for an entry of the app's open menu, null once canceled. */
    "menu.create": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ action: DeclarationReference, title: schema.string() }),
        result: schema.json().nullable(),
    }),
    /** Write the command that runs an entry of the app's open menu, with its input's value. */
    "menu.command": FrameMethod.define({
        from: "shell",
        parameters: schema.object({
            action: DeclarationReference,
            value: schema.json().exactOptional(),
        }),
        result: schema.string(),
    }),
    /** Remove a refused or a failing change of the app once its person dismisses it. */
    "sync.dismiss": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ id: schema.string() }),
        result: schema.null(),
    }),
    /** Push a failing or a refused change of the app again. */
    "sync.retry": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ id: schema.string() }),
        result: schema.null(),
    }),

    // ================================================================================
    // Both ways
    // ================================================================================

    /** Start an action of the other side where the person is, as a click or a press does. */
    "action.run": FrameMethod.define({
        from: "both",
        parameters: schema.object({
            action: DeclarationReference,
            input: schema.jsonObject(),
        }),
        result: schema.null(),
    }),
    /** Preview an action's input on the page, null to stop. */
    "action.preview": FrameMethod.define({
        from: "both",
        parameters: schema.object({
            action: DeclarationReference,
            input: schema.jsonObject().nullable(),
        }),
    }),
    /** Follow whether the other side runs an action. */
    "action.follow": FrameMethod.define({
        from: "both",
        parameters: schema.object({ action: DeclarationReference }),
    }),
    /** Stop following whether the other side runs an action. */
    "action.unfollow": FrameMethod.define({
        from: "both",
        parameters: schema.object({ action: DeclarationReference }),
    }),
    /** Set what an action the other side follows does here. */
    "action.set": FrameMethod.define({
        from: "both",
        parameters: schema.object({ action: DeclarationReference, status: ActionStatus }),
    }),
    /** Prompt the person for an action's inputs where they work, null once they cancel. */
    "action.prompt": FrameMethod.define({
        from: "both",
        parameters: FrameQuestion,
        result: ActionAnswer.nullable(),
    }),

    // ================================================================================
    // Frame to shell
    // ================================================================================

    /** Ask to move the app to a path below its view, adding or replacing an entry. */
    "navigation.navigate": FrameMethod.define({
        from: "frame",
        parameters: schema.object({
            path: ViewPath,
            history: schema.enum(["push", "replace"]),
            state: LocationState.nullable(),
        }),
    }),
    /** Ask to replace fields of the state of the entry with a key, nothing for another entry. */
    "navigation.update": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ key: schema.string(), change: LocationChange }),
        result: schema.null(),
    }),
    /** Ask to step through the app's entries by a number at once, back for a negative one. */
    "navigation.traverse": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ delta: schema.number().int() }),
    }),
    /** Ask to leave the app for a URL, in a new or the current entry. */
    "navigation.leave": FrameMethod.define({
        from: "frame",
        parameters: schema.object({
            url: schema.url(),
            history: schema.enum(["push", "replace"]),
        }),
    }),
    /** Leave the top page for a request to its person, then return to it. */
    "confirmation.request": FrameMethod.define({
        from: "frame",
        parameters: schema.object({
            request: ConfirmationRequest.omit({ installation: true }),
        }),
    }),
    /** Return to the app with the confirmation of the top page's address, null for none. */
    "confirmation.return": FrameMethod.define({
        from: "shell",
        parameters: schema.object({ confirmation: schema.uuid().nullable() }),
    }),
    /** Set what the app shows. */
    "document.set": FrameMethod.define({ from: "frame", parameters: FrameDocument }),
    /** Open an object the app does not show, in its own app. */
    "object.open": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ object: ObjectReference, placement: FramePlacement }),
    }),
    /** Show a location of an app, such as another app's list, where the placement asks. */
    "location.show": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ location: FrameLocation, placement: FramePlacement }),
    }),
    /** Set the actions the app runs where the person is. */
    "actions.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ actions: schema.array(ActionEntry) }),
    }),
    /** Move focus out of the app, past its last or before its first element. */
    "focus.leave": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ direction: schema.enum(FRAME_DIRECTIONS) }),
    }),
    /** Forward keys typed in the app after it opened the palette. */
    "keys.forward": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ text: schema.string() }),
    }),
    /** Press Escape on the app in the shell, as nothing in the app took it. */
    "keys.escape": FrameMethod.define({ from: "frame", parameters: schema.object({}) }),
    /** Set whether a dialog or sheet of the app covers it, over which the shell shows nothing. */
    "cover.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ isCovered: schema.boolean() }),
    }),
    /** Set the height of the app's content, which an embedding frame takes. */
    "size.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ height: schema.number().min(0) }),
    }),
    /** Show a status of the app on its place in the shell, replacing its last entry. */
    "status.show": FrameMethod.define({ from: "frame", parameters: StatusEntry }),
    /** Stop showing a status of the app. */
    "status.hide": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ status: DeclarationReference }),
    }),
    /** Show a toast of the app where the person is, in the place of one with the same id. */
    "toast.show": FrameMethod.define({
        from: "frame",
        parameters: FrameToast,
        result: schema.object({ outcome: ToastOutcome }),
    }),
    /** Dismiss a toast of the app. */
    "toast.dismiss": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ id: schema.string().min(1) }),
    }),
    /** Set the app's sync. */
    "sync.set": FrameMethod.define({ from: "frame", parameters: FrameSync }),
    /** Show the app's content. */
    "content.show": FrameMethod.define({ from: "frame", parameters: schema.object({}) }),
    /** Show why the app's view failed, which the shell draws in its place. */
    "failure.show": FrameMethod.define({ from: "frame", parameters: Failure }),
    /** Read the actions the shell runs where the person is, and the objects they selected there. */
    "actions.read": FrameMethod.define({
        from: "frame",
        parameters: schema.object({}),
        result: schema.object({
            actions: schema.array(ActionEntry),
            objects: schema.array(ObjectReference),
        }),
    }),
    /** Read the principals the person may mention: the people of their spaces. */
    "principals.read": FrameMethod.define({
        from: "frame",
        parameters: schema.object({}),
        result: schema.object({ principals: schema.array(MenuChoice) }),
    }),
    /** Ask to add a package to the space, false when the person declines. */
    "installation.add": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ package: PackageId }),
        result: schema.object({ isAdded: schema.boolean() }),
    }),
    /** Send objects and content to an app the person chooses. */
    "transfer.send": FrameMethod.define({
        from: "frame",
        parameters: schema.object({
            /** The objects and the content. */
            transfer: Transfer,
            /** The box of what is sent, in the sending frame's viewport, null for none. */
            anchor: FrameRect.nullable(),
        }),
    }),
    /** Follow how objects appear to the person, the shell setting each change. */
    "appearance.follow": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ objects: schema.array(ObjectReference) }),
    }),
    /** Stop following how an object appears. */
    "appearance.unfollow": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ object: ObjectReference }),
    }),
    /** Start an action of the shell where the person is, once the app closes. */
    "action.start": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ action: DeclarationReference }),
    }),
    /** Close the app. */
    "frame.close": FrameMethod.define({ from: "frame", parameters: schema.object({}) }),
    /** Draw an overlay over the window at a box in the app, answering once the person closes it. */
    "overlay.show": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ anchor: FrameRect, overlay: FrameOverlay }),
        result: schema.null(),
    }),
    /** Set what the open overlay shows. */
    "overlay.set": FrameMethod.define({
        from: "frame",
        parameters: schema.object({ overlay: FrameOverlay }),
    }),
    /** Set the choices and values of a followed input of the open menu. */
    "menu.input": FrameMethod.define({
        from: "frame",
        parameters: schema.object({
            action: DeclarationReference,
            choices: schema.array(MenuChoice),
            values: schema.array(schema.json()),
        }),
    }),
};

/** The name of a method of the frame protocol. */
export type FrameMethodName = keyof typeof FRAME_METHODS;

/** The names of the methods a side calls. */
export type FrameMethodFrom<Side extends FrameSide> = {
    [Name in FrameMethodName]: (typeof FRAME_METHODS)[Name]["from"] extends Side | "both"
        ? Name
        : never;
}[FrameMethodName];

/** The parameters of a method. */
export type FrameParameters<Name extends FrameMethodName> =
    (typeof FRAME_METHODS)[Name] extends FrameMethod<FrameCaller, infer Parameters, unknown>
        ? Parameters
        : never;

/** The answer of a method, never for a notification. */
export type FrameResult<Name extends FrameMethodName> =
    (typeof FRAME_METHODS)[Name] extends FrameMethod<FrameCaller, unknown, infer Result>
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
        error: Failure,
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
