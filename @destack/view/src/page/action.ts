import type { Frame } from "../frame/frame.ts";
import type { FrameQuestion, FrameRect } from "../frame/method.ts";
import type { ActionEntry } from "../palette/entry.ts";
import { AccessError, Contact, principal } from "@destack/access";
import { OAuthError } from "@destack/account/authentication";
import { TaskGroup } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectPreview } from "./preview.ts";
import { type ActionRun, PageUndo } from "./undo.ts";
import { undo, redo, reload } from "../declare/action.ts";
import { isServer } from "@solidjs/web";
import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import {
    type Accessor,
    createMemo,
    createSignal,
    NotReadyError,
    onCleanup,
    runWithOwner,
    type Setter,
    type Signal,
    until,
    untrack,
    useContext,
} from "solid-js";
import { ObjectReference, ObjectTypeReference, Scope, Subject, SyncError } from "@destack/sync";
import { group, space } from "@destack/account/object";
import {
    argument,
    Keyboard,
    KeyPress,
    type Localization,
    Message,
    SOURCE_LOCALIZATION,
    type Shortcut,
    t,
} from "@destack/locale";
import {
    type ActionDescription,
    Casing,
    type Action,
    type ActionCall,
    type ActionContext,
    ActionInput,
    Keybinding,
    type KeybindingKey,
    type ActionInputs,
    type ActionResolution,
    type ActionType,
    type ActionWithin,
    Choice,
    creating,
    Flag,
    FlagSet,
    Merge,
    ObjectAppearance,
    EVERY_SCOPE,
    type MethodMessage,
    ObjectConnectionState,
    ObjectError,
    type ObjectPhase,
    type ObjectRow,
    type ObjectType,
    type PackageErrors,
    type PermissionCheck,
    Place,
    relationship,
    selected,
    Shareable,
    StateMachine,
    type ValuesOf,
    ValueType,
} from "@destack/object";
import {
    ElevatedError,
    type ElevatedMutation,
    Observable,
    type ObjectReplica,
    type Submission,
    Subscription,
    type UndoSelection,
} from "@destack/object/client";
import { FamilyError, Failure } from "@destack/error";
import { ViewError } from "../error/index.ts";
import { ObjectPath } from "../declare/address.ts";
import { ViewState } from "../declare/state.ts";
import { openLayerOf } from "../primitives/escape.ts";
import {
    canonicalize,
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
} from "@destack/schema";
import { DatabaseError, type JsonCondition, Moment, Search } from "@destack/db";
import { ActionRegistryContext, unmounted } from "./context.ts";
import { ShortcutSequence } from "./sequence.ts";
import type { MenuEntry, MenuEntryOrigin, MenuEntryState } from "./menu.ts";

/** What a person reads once they name someone on an object who cannot see it. */
const CANNOT_SEE = t.context("title")`${argument("name")} cannot see this`;

/** The states of a failed check that refuse the person, as the home answered it. */
const REFUSED_STATES: ReadonlySet<ViewState> = new Set(["forbidden", "not-found"]);

/** Why a person's creation does not start. */
const CANNOT_CREATE = t`You cannot create ${argument("objects")} here.`;

/** The principals a person shares an object with by naming them on it. */
const NAMED = [principal.user, principal.agent];

/** What a person who does not read an object says beside their name. */
const NO_ACCESS = t.context("label")`No access`;

/** The roles of widgets whose keys type text, after ARIA. */
const FIELD_ROLES: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox"]);

/** The elements Enter and Space activate. */
const PRESSED = "button, a[href], summary";

/** The most objects an input's choices list. */
const CHOICES = 200;

/** The principal types a person may mention or share with: people, agents and apps. */
export const PRINCIPALS = [
    principal.user.typeReference,
    principal.agent.typeReference,
    principal.installation.typeReference,
];

/** The relation of a group's members. */
const MEMBER = "member";

/** The kinds of input a menu takes in place, on a calendar or in a field. */
const ENTER_KINDS: ReadonlySet<ActionType["kind"]> = new Set([
    "date",
    "time",
    "text",
    "number",
    "duration",
    "url",
    "email",
    "phone",
]);

/** The elements that run actions where the person was before they reached them. */
const RUNNERS = "[data-action], [role=menu], [role=dialog]";

/** What the page reads of an app's frame: its place, its state, what it shows and its actions. */
type ActionFrame = Pick<Frame, "element" | "document" | "actions" | "run" | "isShown" | "failure">;

/** What covers the page: the focused app takes no keys pressed in it. */
const COVERS = "dialog, [role=menu], [role=dialog]";

/** The error families of every page. */
const BUILTIN_ERRORS: readonly PackageErrors[] = [
    ObjectError,
    AccessError,
    SyncError,
    DatabaseError,
    OAuthError,
    ViewError,
];

/** One run of a handled action: where the person was, and its inputs' values. */
export interface ActionEvent<Inputs extends ActionInputs = ActionInputs> {
    /** The element the person was at, null for the page itself. */
    readonly element: Element | null;
    /** The inputs' values, by name. */
    readonly values: ValuesOf<Inputs>;
}

/** What runs an action, and when it runs. */
export interface ActionHandler<Inputs extends ActionInputs = ActionInputs> {
    /** Run the action where the person was, with its inputs' values. */
    run(event: ActionEvent<Inputs>): Promise<void> | void;
    /** List the values a person picks an input from where they are, such as a board's columns. */
    readonly choices?: (input: string, element: Element | null) => readonly Choice[];
    /** Read the values an input has where the person is, which its list marks. */
    readonly current?: (input: string, element: Element | null) => readonly JsonValue[] | undefined;
    /** List the types an input of any type picks from, such as those that take a transfer. */
    readonly types?: (
        input: string,
        element: Element | null,
        values: JsonObject,
    ) => readonly ObjectTypeReference[];
    /** List the objects an input leaves out where the person is, such as a canvas on itself. */
    readonly excludes?: (
        input: string,
        element: Element | null,
        values: JsonObject,
    ) => readonly ObjectReference[];
    /** Title what it runs on where the person is, such as a tab, absent for the page's own. */
    readonly target?: (element: Element | null) => string | undefined;
    /** Report whether the handler runs where the person is, read reactively, as menus validate. */
    readonly isEnabled?: (element: Element | null) => boolean;
    /** Report whether it runs with some input values there, such as a direction a list moves in. */
    readonly accepts?: (values: Partial<ValuesOf<Inputs>>, element: Element | null) => boolean;
    /** Report whether what it turns on is on, absent for what turns nothing on. */
    readonly isOn?: (element: Element | null) => boolean | undefined;
    /** Show what it would do with some values, without doing it, until the returned stop. */
    readonly preview?: (values: Partial<ValuesOf<Inputs>>, element: Element | null) => () => void;
}

/** A run that moves some of the objects a person moves into a state. */
interface ActionMove {
    /** The action of the method, or the person's own for the objects no method moves. */
    readonly action: Action;
    /** The values the run starts with. */
    readonly given: JsonObject;
    /** Why the run asks for inputs. */
    readonly asking: Asking;
}

/** A control as a person pressed it. */
interface ActionPress {
    /** The control. */
    readonly trigger: Element;
    /** The box that questions stand beside. */
    readonly anchor: FrameRect;
}

/** A handler with the element it handles actions in, absent for the whole page. */
interface Handling {
    /** The handler. */
    readonly handler: ActionHandler;
    /** The element, which actions in it bubble to. */
    readonly element: Element | undefined;
}

/** Read the place where a person is in an element, such as the rows they selected. */
type PlaceAt = (element: Element | null) => Place;

/** What an element of a page, or the page itself, gives the actions in it, its places followed. */
class ActionElement {
    /** The element, absent for the page itself. */
    readonly element: Element | undefined;
    /** The handlers, by setting key, the latest last. */
    readonly handlers = new Map<string, Handling[]>();
    /** The places it gives, the latest last. */
    places: readonly PlaceAt[] = [];
    /** Count the changes to the places, which readers of the element follow. */
    readonly #revision: Accessor<number>;
    /** Replace the count of changes. */
    readonly #setRevision: Setter<number>;

    /** Start an element's actions without handlers or places. */
    constructor(element: Element | undefined) {
        // take the element, and count its changes
        this.element = element;
        const [revision, setRevision] = createSignal(0, { ownedWrite: true });
        this.#revision = revision;
        this.#setRevision = setRevision;
    }

    /** Read the object the element links, undefined for any other element. */
    linked(): ObjectReference | undefined {
        const path = this.element?.getAttribute(ObjectPath.attribute) ?? null;

        return path === null ? undefined : ObjectPath.from(path);
    }

    /** Whether the element has no places and no handlers. */
    get isEmpty(): boolean {
        return this.places.length === 0 && this.handlers.size === 0;
    }

    /** Follow the changes to the element's places. */
    follow(): void {
        this.#revision();
    }

    /** Tell the readers of the element's places they changed, except on a server. */
    changed(): void {
        if (!isServer) {
            this.#setRevision((count) => count + 1);
        }
    }
}

/** What actions act on at a place of a page, such as a list's rows. */
export interface ActionTarget {
    /** The element that gives it, absent for the page itself. */
    readonly element: Element | undefined;
    /** What it gives the actions on it. */
    readonly places: readonly Place[];
}

/** The fields of an action host. */
export type ActionHostOptions = Pick<
    ActionHost,
    "clients" | "open" | "scope" | "installation" | "person"
>;

/** What a page calls methods with: its clients, the space it is in, and its person. */
export class ActionHost {
    /** The clients of the scopes the page opens, by scope. */
    readonly clients: ReadonlyMap<string, ObjectReplica>;
    /** Open a scope the page has no client of, such as the universe its people live in. */
    readonly open: (scope: string, signal: AbortSignal) => Promise<ObjectReplica>;
    /** The space the page is in. */
    readonly scope: string;
    /** The installation serving the page. */
    readonly installation: string;
    /** The person the page runs actions for. */
    readonly person: ObjectReference;

    /** Take a page's clients, space and person. */
    constructor(options: ActionHostOptions) {
        // take the fields
        this.clients = options.clients;
        this.open = options.open;
        this.scope = options.scope;
        this.installation = options.installation;
        this.person = options.person;
    }

    /** Refuse to open a scope, for a page that only has the clients it starts with. */
    static readonly closed = async (scope: string): Promise<ObjectReplica> => {
        throw new TypeError(
            `cannot open scope '${scope}': the page only has the clients it starts with`,
        );
    };

    /** List the subjects of some kinds with a permission on an object, absent if hidden. */
    async subjects(
        object: ObjectReference,
        permission: string,
        kinds: readonly ObjectTypeReference[],
    ): Promise<ObjectReference[] | undefined> {
        const opening = new AbortController();
        try {
            // ask the scope that decides the object's access whether the person sees them
            const own = await this.client(this.scope, opening.signal);
            await own.$declare([object]);
            const type = own.$type(object);
            const client = await this.client(type.governingScope(object), opening.signal);
            const relationships = client.$collection(relationship);
            const { isAllowed } = await relationships.checkLookup({ object });
            if (!isAllowed) {
                return undefined;
            }

            // list each kind
            const pages = await Promise.all(
                kinds.map(
                    async (kind) =>
                        await relationships.lookup({
                            object,
                            permission,
                            type: kind,
                            limit: CHOICES,
                        }),
                ),
            );

            return pages.flatMap(({ items }) =>
                items.map((subject) => ObjectReference.parse(subject)),
            );
        } finally {
            opening.abort();
        }
    }

    /** Read the reference of the page's space. */
    async space(): Promise<ObjectReference> {
        const opening = new AbortController();
        try {
            // read the space's row in its own scope
            const own = await this.client(this.scope, opening.signal);
            await own.$declare([space.typeReference]);
            const [row] = await own.$collection(space).findMany({
                scope: EVERY_SCOPE,
                where: { id: schema.identifier("space").parse(this.scope) },
            });
            const found = present(row, `the space '${this.scope}'`);

            return space.reference(found.scope, found.id);
        } finally {
            opening.abort();
        }
    }

    /** List the regular spaces the person reads. */
    async spaces(): Promise<ObjectReference[]> {
        const opening = new AbortController();
        try {
            const universe = await this.#universe(opening.signal);
            await universe.$declare([space.typeReference]);
            const rows = await universe.$collection(space).findMany({
                scope: EVERY_SCOPE,
                permission: "read",
                where: { role: "regular" },
            });

            return rows.map((row) => space.reference(row.scope, row.id));
        } finally {
            opening.abort();
        }
    }

    /** List the principals of every space the person reads, each once. */
    async principals(): Promise<ObjectReference[]> {
        // ask each space in its own scope who reads it
        //  NOTE #Performance: opens one scope per space; a universe query would answer at once
        const spaces = await this.spaces();
        const found = await Promise.all(
            spaces.map(
                async (reference) => (await this.subjects(reference, "read", PRINCIPALS)) ?? [],
            ),
        );

        // list each principal once
        const principals = found.flat().map((each) => [ObjectReference.key(each), each] as const);

        return [...new Map(principals).values()];
    }

    /** List the groups the person reads, each as the set of its members, titled. */
    async groups(localization: Localization): Promise<Choice[]> {
        const opening = new AbortController();
        try {
            // read the groups in the universe, which stores every account's
            const universe = await this.#universe(opening.signal);
            await universe.$declare([group.typeReference]);
            const rows = await universe.$collection(group).findMany({
                scope: EVERY_SCOPE,
                permission: "read",
            });

            return rows.map((row) => ({
                value: { ...group.reference(row.scope, row.id), relation: MEMBER },
                ...group.appearance(row, universe.$context(), localization),
            }));
        } finally {
            opening.abort();
        }
    }

    /** Title each subject by its row in its own scope. */
    async choices(
        subjects: readonly ObjectReference[],
        localization: Localization,
    ): Promise<Choice[]> {
        const opening = new AbortController();
        try {
            return await Promise.all(
                subjects.map(async (subject) => {
                    // read the subject in its own scope
                    const own = await this.client(subject.scope, opening.signal);
                    await own.$declare([subject]);
                    const type = own.$type(subject);
                    const [found] = await own.$collection(type).getMany([subject]);
                    const row = JsonValue.object(
                        present(found, `the row of subject '${subject.id}'`),
                    );

                    return Choice.object(
                        subject,
                        type.appearance(row, own.$context(), localization),
                    );
                }),
            );
        } finally {
            opening.abort();
        }
    }

    /** Take the client of a scope, opening it when the page has none. */
    async client(scope: string, signal: AbortSignal): Promise<ObjectReplica> {
        return this.clients.get(scope) ?? (await this.open(scope, signal));
    }

    /** Follow whether the person passes a check. */
    async *permits(check: PermissionCheck, signal: AbortSignal): AsyncGenerator<boolean> {
        // ask an open scope for its own access, else the scope the object is in
        const { packageId, type: name, scope, id, permission, child, method, field } = check;
        const type = { packageId, type: name };
        const types = child === undefined ? [type] : [type, child];
        const isOpen = id !== null && this.clients.has(id);
        const client = await this.client(isOpen ? id : scope, signal);
        await client.$declare(types);
        const object = client.$type(type);

        // ask the scope that decides it, opening one the page has not
        const governing = id === null ? scope : object.governingScope({ ...type, scope, id });
        const isHere = isOpen || governing === scope;
        const decider = isHere ? client : await this.client(governing, signal);
        await decider.$declare(types);
        if (id === null && child !== undefined) {
            yield* ActionHost.#hasParent(decider, object, permission, signal);

            return;
        }

        // allow a child and a method only in the phases that do
        const { lifecycle } = object;
        const isFit = (phase: ObjectPhase): boolean =>
            (child === undefined || lifecycle.allowsChild(phase)) &&
            (method === undefined || lifecycle.allows(object.method(method), phase));

        // read it off the object's permissions and phase, and off what its manager leaves to people
        const change =
            field === undefined ? (method === undefined ? undefined : { method }) : { field };
        const live = Subscription.map(
            decider.$source.permissions(object, { ...type, scope, id }),
            ({ permissions, phase, manager }) =>
                permissions.includes(permission) &&
                isFit(phase) &&
                (change === undefined || object.isChangeable(manager ?? {}, change)),
        );
        try {
            yield* Subscription.values(live, signal);
        } finally {
            await live.close();
        }
    }

    /** Follow whether the person has a parent of a type to add to, or may create one. */
    static async *#hasParent(
        client: ObjectReplica,
        parent: ObjectType,
        permission: string,
        signal: AbortSignal,
    ): AsyncGenerator<boolean> {
        // read one they may add to, as an open query starts at its earlier result
        const query = client.$collection(parent).findMany({ permission, limit: 1 });
        const found = await query;
        if (found.length > 0) {
            yield true;
        }
        const having = Subscription.map(query.subscribe(), (rows) => rows.length > 0);

        // follow the creation of one, which another parent needs first
        const isFree = parent.parent === undefined || parent.parent.optional;
        const { permission: create, ...target } = parent.creationCheck(client.$scope);
        const others =
            isFree && parent.creation() !== undefined
                ? [
                      Subscription.map(
                          client.$source.permissions(parent, target),
                          ({ permissions }) => permissions.includes(create),
                      ),
                  ]
                : [];

        // give a yes at once, and a no once it is complete
        const answers = [having, ...others];
        try {
            const combined = Observable.latest(
                answers.map((live) => Subscription.watch(live, signal)),
                (each) => ({
                    isPossible: each.some(({ value }) => value),
                    isComplete: each.every(({ isComplete }) => isComplete),
                }),
            );
            for await (const { isPossible, isComplete } of combined) {
                if (isPossible || isComplete) {
                    yield isPossible;
                }
            }
        } finally {
            await Promise.all(answers.map((live) => live.close()));
        }
    }

    /** Take the client of the universe the page's people live in. */
    async #universe(signal: AbortSignal): Promise<ObjectReplica> {
        return await this.client(Scope.universe.id, signal);
    }
}

/** Two objects an action takes fields of, with the fields they differ in. */
export interface ActionDifference {
    /** The type of both. */
    readonly object: ObjectType;
    /** The row of the object the action is on. */
    readonly kept: ObjectRow;
    /** The row of the picked object. */
    readonly other: ObjectRow;
    /** The fields with different values. */
    readonly fields: readonly string[];
}

/** The creation of the first parent a new object can go in. */
export interface ActionParent {
    /** The input the parent answers. */
    readonly input: ActionInput;
    /** The action creating the parent. */
    readonly creation: Action;
    /** The values the parent starts with. */
    readonly values: JsonObject;
}

/** What a person is asked before an action runs: the inputs left, and to confirm it. */
export interface ActionQuestion {
    /** The action. */
    readonly action: Action;
    /** The values so far. */
    readonly values: JsonObject;
    /** The objects the inputs start at, which a server may still look up. */
    readonly initial: Promise<JsonObject>;
    /** The title of its one target, null for several or none. */
    readonly title: string | Message | null;
    /** The inputs the person still gives. */
    readonly asked: readonly ActionInput[];
    /** Where the person was. */
    readonly element: Element | null;
    /** The box of the control the person pressed, in the page's viewport, null from a key. */
    readonly anchor: FrameRect | null;
    /** Whether it asks again once the last answer ran, as forms creating more do. */
    readonly isAgain: boolean;
}

/** What a person is asked before an action runs. */
export const ActionQuestion = {
    /** Report whether a question stands beside its control: a pick, or a form creating nothing. */
    isBeside(question: ActionQuestion): boolean {
        // read whether it is one input to pick from a list, and whether it creates
        const [first, ...others] = question.asked;
        const isPick = others.length === 0 && first?.isPicked === true;
        const isCreation = question.action.call?.isCreation === true;

        return question.anchor !== null && (isPick || !isCreation);
    },
};

/** What a prompt answers with, carrying its close callback when it stays open until dispatch. */
export type ActionPromptAnswer = ActionAnswer & {
    /** Close the prompt once the action leaves or fails. */
    readonly close?: () => void;
};

/** Ask a person before an action runs, answering what they give, absent once they cancel. */
export type ActionPrompt = (question: ActionQuestion) => Promise<ActionPromptAnswer | undefined>;

/** The questions a prompt answers: all, those beside a control, or those of one action. */
export type ActionQuestions = "all" | "beside" | Action;

/** The page around a panel. */
export interface ActionPage {
    /** Read what an action does on the page now. */
    readonly status: (action: DeclarationReference) => ActionStatus;
    /** Run an action with an input on the page. */
    readonly run: (action: DeclarationReference, input: JsonObject) => void;
    /** Preview an action's input on the page, null to stop. */
    readonly setPreview: (action: DeclarationReference, input: JsonObject | null) => void;
}

/** What a person answers a question with. */
export const ActionAnswer = schema.object({
    /** The values they give. */
    values: schema.jsonObject(),
    /** The values the next question starts from once the action runs, null to ask no more. */
    again: schema.jsonObject().nullable(),
});
/** What a person answers a question with. */
export type ActionAnswer = schema.Infer<typeof ActionAnswer>;

/** What an action does on a page, as the page tells its panels. */
export const ActionStatus = Object.assign(
    schema.object({
        /** Whether the page runs it. */
        isEnabled: schema.boolean(),
        /** Whether what it turns on is on, null for nothing. */
        isOn: schema.boolean().nullable(),
        /** The values its handler tells of each input, by the input's name. */
        values: schema.record(schema.string(), schema.array(schema.json())),
    }),
    {
        /** The status of an action that a page does not run. */
        none: { isEnabled: false, isOn: null, values: {} },
    },
);
/** What an action does on a page, as the page tells its panels. */
export type ActionStatus = schema.Infer<typeof ActionStatus>;

/** A change a person made, as they read it. */
export interface ActionChange {
    /** The key a later result of the same change replaces this one's by. */
    readonly key: string;
    /** Read a message of the change, such as its failure. */
    readonly message: (which: MethodMessage) => Message;
}

/** How a change a person made ended: failed, succeeded, or left an object unshared. */
export type ActionResult = ActionChange &
    (
        | {
              readonly kind: "failed";
              /** The text people read for the failure's reason, null when it declares none. */
              readonly description: Message | null;
              /** The failure's data, which the description renders with. */
              readonly arguments: Readonly<Record<string, JsonValue>>;
          }
        | {
              readonly kind: "succeeded";
              /** The run that made it, which undo takes back while it is the newest. */
              readonly run: ActionRun;
              /** The object the person goes on to, made by their own unasked creation. */
              readonly next: ObjectReference | null;
          }
        | {
              readonly kind: "unshared";
              /** The object. */
              readonly object: ObjectReference;
              /** The principal named on it who cannot see it. */
              readonly subject: Subject;
              /** Whether the person may share the object with them. */
              readonly isSharer: boolean;
          }
    );

/** Tell a person how a change they made ended. */
export type ActionReport = (result: ActionResult) => void;

/** The keys a page's registry binds, beside the actions' own. */
export interface ActionRegistryOptions {
    /** The element the view is mounted in, absent for the page's own. */
    readonly element?: HTMLElement;
    /** The person's shortcuts by binding, null for an unbound one. */
    readonly shortcuts?: Accessor<Readonly<Record<KeybindingKey, Shortcut | null>>>;
    /** The keys the view binds to actions, by declaration key. */
    readonly keys?: Readonly<Record<DeclarationKey, readonly Keybinding[]>>;
    /** The page's environment, whose display paints each run's result, absent off a page. */
    readonly environment?: BrowserEnvironment;
    /** Ask the page's person to lift a refusal, answering whether the page left for it. */
    readonly consent?: (refusal: Failure, sending?: ElevatedMutation) => boolean;
    /** The error families of the packages the view calls, beside the builtin ones. */
    readonly errors?: readonly PackageErrors[];
}

/** Why a run asks for inputs: missing values, every value, another object, or a refusal. */
type Asking = "missing" | "every" | "again" | "refused";

/** Where a creation leaves the person: at the new object, or on the page. */
type Destination = "object" | "page";

/** The actions a running page's components handle, and the objects the person selects in it. */
export class ActionRegistry {
    /** The handled actions, by setting key. */
    readonly #actions = new Map<string, Action>();
    /** The number of handlers of each action, by setting key. */
    readonly #counts = new Map<string, number>();
    /** The count of times each action's handlers changed, which readers of one action follow. */
    readonly #versions = new Map<string, Signal<number>>();
    /** The number of changes to the handlers of all actions. */
    readonly #listing = createSignal(0, { ownedWrite: true });
    /** What the page itself gives the actions. */
    readonly #page = new ActionElement(undefined);
    /** What each element of the page that gives actions anything gives them. */
    readonly #elements = new WeakMap<Element, ActionElement>();
    /** The roots of detached elements whose readers wait for them to join the page. */
    readonly #waiting = new Set<WeakRef<ActionElement>>();
    /** The roots waiting now, so each waits once. */
    readonly #waits = new WeakSet<ActionElement>();
    /** The observer of the document while any root waits. */
    #joins: MutationObserver | undefined;
    /** The actions calling methods that the page offers, by setting key. */
    readonly #offers = new Map<string, Action>();
    /** The element the view is mounted in, undefined for the page's own. */
    readonly element: HTMLElement | undefined;
    /** The registries of the views the page mounts. */
    readonly #adopted = new Set<ActionRegistry>();
    /** Read the frame of the focused app, the one the person last used, null for none. */
    #frame: Accessor<ActionFrame | null | undefined> = () => null;
    /** What the page calls methods with, absent until the page attaches its clients. */
    #host: ActionHost | undefined;
    /** Count the hosts attached, which readers of the host follow. */
    readonly #attachments: Accessor<number>;
    /** Replace the count of hosts attached. */
    readonly #setAttachments: Setter<number>;
    /** The undo across the attached clients' scopes, none before they attach or on a server. */
    #undo: PageUndo | undefined;
    /** The controller that ends the current attachment's undo and its handlers. */
    #attachment: AbortController;
    /** Where the person last was, null for the page itself. */
    readonly last: Accessor<Element | null>;
    /** Replace where the person last was. */
    readonly #setLast: Setter<Element | null>;
    /** What the pointer rests on now, null off the page, for the keys of this event. */
    #pointer: Element | null = null;
    /** What the pointer rests on, null off the page, as followers read it after the flush. */
    readonly pointed: Accessor<Element | null>;
    /** Replace what the pointer rests on. */
    readonly #setPointed: Setter<Element | null>;
    /** Whether the person holds Option, which turns actions into their commands. */
    #isAlternate: Accessor<boolean>;
    /** Replace whether the person holds Option. */
    readonly #setAlternate: Setter<boolean>;
    /** The parts of the page prompting the person, the latest last. */
    #prompts: readonly { readonly prompt: ActionPrompt; readonly questions: ActionQuestions }[] =
        [];
    /** The parts of the page reporting failures to the person, the latest last. */
    #reports: readonly ActionReport[] = [];
    /** The questions the registry's runs wait on, which make the runs started meanwhile nested. */
    readonly #questions: Accessor<number>;
    /** Replace the count of open questions. */
    readonly #setQuestions: Setter<number>;
    /** The controls whose actions run. */
    readonly #running: Accessor<ReadonlySet<Element>>;
    /** Replace the controls whose actions run. */
    readonly #setRunning: Setter<ReadonlySet<Element>>;
    /** Read the person's shortcuts by binding, null for an unbound one. */
    #shortcuts: Accessor<Readonly<Record<KeybindingKey, Shortcut | null>>>;
    /** The keys the view binds to actions, by action name, over the actions' own. */
    readonly #keys: Readonly<Record<DeclarationKey, readonly Keybinding[]>>;
    /** The page's environment, which spans each run, absent off a page. */
    readonly #environment: BrowserEnvironment | undefined;
    /** The page's telemetry scope, absent off a page. */
    readonly #telemetry: TelemetryScope | undefined;
    /** Ask the page's person to lift a refusal, absent off a page. */
    readonly #consent: ActionRegistryOptions["consent"];
    /** The strokes a person types of shortcuts pressed after one another. */
    readonly sequence = new ShortcutSequence();
    /** Another page's keybindings, which this page runs there after its own. */
    #forwarded:
        | {
              readonly keybindings: Accessor<readonly Keybinding[]>;
              readonly run: (keybinding: Keybinding) => void;
          }
        | undefined;
    /** The page around a panel, undefined on a page itself. */
    #around: ActionPage | undefined;
    /** Stop the preview of a panel's action, undefined without one. */
    #stopPreview: (() => void) | undefined;
    /** The values previewed on the page around a panel, undefined without any. */
    #sent: JsonObject | undefined;
    /** The previewed field values. */
    readonly previews = new ObjectPreview();
    /** Whether the page accepts no more changes, as a later build serves its device. */
    readonly isEnded: Accessor<boolean>;
    /** Set whether the page accepts no more changes. */
    readonly #setEnded: Setter<boolean>;
    /** The person's keyboard, Control's until keys are listened to, so a server's render agrees. */
    readonly keyboard: Accessor<Keyboard>;
    /** Replace the person's keyboard. */
    readonly #setKeyboard: Setter<Keyboard>;
    /** Count the changes to the handlers, which readers of the actions follow. */
    readonly #revision: Accessor<number>;
    /** Replace the count of changes. */
    readonly #setRevision: Setter<number>;
    /** The error families whose descriptions the person reads. */
    readonly #errors: readonly PackageErrors[];

    /** Create a page's registry without handlers, the person's keys over the view's. */
    constructor(options: ActionRegistryOptions = {}) {
        // follow the changes to the handlers, binding the view's keys over the actions' own
        this.element = options.element;
        this.#shortcuts = options.shortcuts ?? (() => ({}));
        this.#keys = options.keys ?? {};
        this.#environment = options.environment;
        this.#telemetry =
            options.environment === undefined
                ? undefined
                : TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.#consent = options.consent;
        this.#errors = [...BUILTIN_ERRORS, ...(options.errors ?? [])];
        this.#attachment = new AbortController();
        const [revision, setRevision] = createSignal(0, { ownedWrite: true });
        this.#revision = revision;
        this.#setRevision = setRevision;

        // follow the host apart from the handlers, which change far more
        const [attachments, setAttachments] = createSignal(0, { ownedWrite: true });
        this.#attachments = attachments;
        this.#setAttachments = setAttachments;

        // follow the controls whose actions run
        const [running, setRunning] = createSignal<ReadonlySet<Element>>(new Set(), {
            ownedWrite: true,
        });
        this.#running = running;
        this.#setRunning = setRunning;
        const [questions, setQuestions] = createSignal(0, { ownedWrite: true });
        this.#questions = questions;
        this.#setQuestions = setQuestions;

        // follow the end of the page's changes
        const [isEnded, setEnded] = createSignal(false, { ownedWrite: true });
        this.isEnded = isEnded;
        this.#setEnded = setEnded;

        // follow where the person is
        const [last, setLast] = createSignal<Element | null>(null, { ownedWrite: true });
        this.last = last;
        this.#setLast = setLast;

        // follow what the pointer rests on
        const [pointed, setPointed] = createSignal<Element | null>(null, { ownedWrite: true });
        this.pointed = pointed;
        this.#setPointed = setPointed;

        // follow whether the person holds Option
        const [isAlternate, setAlternate] = createSignal(false, { ownedWrite: true });
        this.#isAlternate = isAlternate;
        this.#setAlternate = setAlternate;

        // label and match keys as Control's keyboard does until the page reads the person's
        const [keyboard, setKeyboard] = createSignal(new Keyboard({ isCommand: false }), {
            ownedWrite: true,
        });
        this.keyboard = keyboard;
        this.#setKeyboard = setKeyboard;
    }

    /** Handle an action in an element, else the whole page, and return what stops handling it. */
    handle<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        handler: ActionHandler<Inputs>,
        element?: Element,
    ): () => void {
        // add the handler to the action's, its values read by the action's inputs
        const key = DeclarationReference.key(action.reference);
        const stored: Handling = {
            element,
            handler: {
                ...handler,
                run: ({ element: origin, values }) =>
                    handler.run({
                        element: origin,
                        values: mapValues<JsonObject, ValuesOf<Inputs>>(values, (value) => value),
                    }),
                accepts: (values, origin) =>
                    handler.accepts?.(
                        mapValues<JsonObject, ValuesOf<Inputs>>(values, (value) => value),
                        origin,
                    ) ?? true,
                preview: (values, origin) =>
                    handler.preview?.(
                        mapValues<JsonObject, ValuesOf<Inputs>>(values, (value) => value),
                        origin,
                    ) ?? (() => undefined),
            },
        };
        const given = this.#upsert(element);
        given.handlers.set(key, [...(given.handlers.get(key) ?? []), stored]);
        this.#count(key, action, 1);

        return () => {
            // take it off, and the action off the page's once none handles it
            const left = (given.handlers.get(key) ?? []).filter((each) => each !== stored);
            if (left.length === 0) {
                given.handlers.delete(key);
            } else {
                given.handlers.set(key, left);
            }
            this.#count(key, action, -1);
        };
    }

    /** Report whether an action runs: handled at the focus, else calling a type the page opens. */
    has(action: Action, focus: Element | null, given: JsonObject = {}): boolean {
        // take a handled action, else one calling a method on a type of an open or opening scope
        const key = DeclarationReference.key(action.reference);
        const places = () => this.places(focus);
        this.#revision();
        if (this.isRefused(action)) {
            return false;
        }

        return (
            (this.#handling(key, focus) !== undefined && isGiven(action, places, given)) ||
            (action.call !== undefined &&
                this.#isCallable(action.call) &&
                isGiven(action, places, given))
        );
    }

    /** Report whether an action changes objects of a page that accepts no more changes. */
    isRefused({ call }: Action): boolean {
        return this.isEnded() && call?.object.method(call.method).mutates === true;
    }

    /** Report whether an action runs with all its objects given. */
    isComplete(reference: DeclarationReference, given: JsonObject): boolean {
        // wait for a part that asks for the other values
        this.#revision();
        const action = this.find(reference);
        const isWhole = action?.inputs.every(
            (input) => input.objects === undefined || given[input.name] !== undefined,
        );

        return (
            action !== undefined &&
            isWhole === true &&
            this.#prompts.length > 0 &&
            this.has(action, this.last(), given)
        );
    }

    /** List the actions that run for a focus, the innermost first, then those on what is around. */
    actions(focus: Element | null): Action[] {
        // put an element's handled actions before those of the elements around it, the page's last
        const places = this.places(focus);
        const path = this.#focusPath(focus);
        this.#revision();
        const [listing] = this.#listing;
        listing();
        const handled = [...this.#actions].flatMap(([key, action]) => {
            const handling = this.#find(key, focus, path);

            return handling === undefined ||
                this.isRefused(action) ||
                !isGiven(action, () => places, {})
                ? []
                : [{ action, depth: depthOf(handling.element) }];
        });
        const ordered = handled.toSorted((one, other) => other.depth - one.depth);

        // add the calls of methods on objects around, and those on the page's space
        const offered = [...this.#offers.values()].filter(
            (action) =>
                action.call !== undefined &&
                !this.isRefused(action) &&
                this.#client(action.call) !== undefined &&
                isGiven(action, () => places, {}),
        );

        // put creations last, those a nearer place starts its type's objects in first,
        //  so a key bound to several creates what the list or route around shows
        const nearness = (action: Action) =>
            action.call?.isCreation === true && action.call.parent === undefined
                ? (creating(action.call.object).nearest(places) ?? places.length)
                : undefined;
        const others = offered.filter((action) => nearness(action) === undefined);
        const creations = offered
            .flatMap((action) => {
                const nearest = nearness(action);

                return nearest === undefined ? [] : [{ action, nearest }];
            })
            .toSorted((one, other) => one.nearest - other.nearest)
            .map(({ action }) => action);

        return [...ordered.map(({ action }) => action), ...others, ...creations];
    }

    /** List every action at an element, with the titled methods of the objects around it. */
    async at(element: Element | null): Promise<Action[]> {
        // list them once what decides them loads
        const { running, places } = await this.#loaded(() => ({
            running: this.actions(element),
            places: this.places(element),
        }));

        return await this.#allowed(running, element, places);
    }

    /** Read a value at once, else once it loads, also when an effect asks. */
    async #loaded<Value extends object>(read: () => Value): Promise<Value> {
        // read what has loaded, as the page stands now
        try {
            return untrack(read);
        } catch (error) {
            if (!(error instanceof NotReadyError)) {
                throw error;
            }
        }

        // leave the effect, which may start no reader
        await Promise.resolve();

        return await until(read);
    }

    /** Decide an action's checks once, undefined where one cannot be read. */
    async isPermitted(
        action: Action,
        element: Element | null,
        given: JsonObject = {},
    ): Promise<boolean | undefined> {
        // read the checks once the values around the action load
        const { checks } = await this.#loaded(() => ({
            checks: this.checks(action, element, given),
        }));

        // refuse without checks
        if (checks === undefined || checks === false) {
            return false;
        }

        // take the first answer
        const deciding = new AbortController();
        try {
            for await (const isPermitted of this.decide(checks, deciding.signal)) {
                return isPermitted;
            }

            return undefined;
        } finally {
            deciding.abort();
        }
    }

    /** List the actions on what is nearest around an element, before its rows are read. */
    actionsOn(element: Element | null): Action[] {
        const places = this.targetAt(element)?.places ?? [];

        return this.actions(element).filter(({ target }) => target?.shown(places) !== undefined);
    }

    /** List the actions on the nearest target around an element, as its rows allow. */
    async on(element: Element | null): Promise<Action[]> {
        // read the running ones once what decides them loads
        const { running, places } = await this.#loaded(() => ({
            running: this.actionsOn(element),
            places: this.targetAt(element)?.places ?? [],
        }));

        return await this.#allowed(running, element, places);
    }

    /** Follow whether an action has an object to pick under some others. */
    async *isPickable(
        action: Action,
        parents: readonly ObjectReference[],
        signal: AbortSignal,
    ): AsyncGenerator<boolean> {
        try {
            // follow the ones on this device, which their home adds to
            const input = present(action.child, `the input of '${action.name}'`);
            const followed = await this.#follow(input, parents);
            if (followed === undefined) {
                return;
            }
            try {
                for await (const rows of Subscription.values(followed.live, signal)) {
                    yield rows.length > 0;
                }
            } finally {
                await followed.live.close();
            }
        } catch (error) {
            // leave the one action disabled, and report why
            if (!signal.aborted) {
                reportError(error);
            }
        }
    }

    /** Find the nearest target of actions around an element, undefined for none. */
    targetAt(element: Element | null): ActionTarget | undefined {
        // look from the innermost element around, the page last
        const running = this.actions(element);

        return this.#targets(element).find(
            ({ places }) =>
                Place.selection(places).length > 0 ||
                running.some(({ target }) => target?.shown(places) !== undefined),
        );
    }

    /** List running actions as an element's rows and access allow, and those rows' methods. */
    async #allowed(
        running: readonly Action[],
        element: Element | null,
        places: readonly Place[],
    ): Promise<Action[]> {
        // list only what calls no method on an ended page
        if (this.isEnded()) {
            return running.filter((action) => action.call === undefined);
        }

        // read the rows of the nearest objects of each type the page opens, all types at once
        const read = await Promise.all(
            [...this.#types()].map(async (type) => await this.#allowedOn(type, running, places)),
        );
        const listed = read.flatMap((each) => each ?? []);
        const refused = new Set(listed.flatMap((each) => each.refused));

        // put the rest of the running actions first, without those named for a refused method
        const allowedOn = new Set(listed.flatMap((each) => each.allowed));
        const others = running.filter(
            (action) =>
                !refused.has(action) &&
                !allowedOn.has(action) &&
                (action.call?.target === undefined ||
                    !listed.some(({ type }) => type.same(action.call?.object))),
        );

        // leave out the creations and attachments' methods the person may not run,
        //  as the rows leave out the calls on them
        const allowed = [...others, ...allowedOn];
        const isPermitted = await Promise.all(
            allowed.map(
                async (action) =>
                    (action.call?.isCreation !== true && action.call?.parent === undefined) ||
                    (await this.isPermitted(action, element)),
            ),
        );

        return allowed.filter((_action, index) => isPermitted[index] === true);
    }

    /** List the actions that one type's rows at some places allow, and those they refuse. */
    async #allowedOn(
        type: ObjectType,
        running: readonly Action[],
        places: readonly Place[],
    ): Promise<
        | {
              readonly type: ObjectType;
              readonly allowed: readonly Action[];
              readonly refused: readonly Action[];
          }
        | undefined
    > {
        // read each scope's referenced rows at once on its client, the page's clients sharing one moment
        const references = selected(type).read(places);
        const held = [...Map.groupBy(references, ({ scope }) => scope)].flatMap(
            ([scope, inScope]) => {
                const client = this.#host?.clients.get(scope);

                return client === undefined ? [] : inScope.map(({ id }) => ({ client, scope, id }));
            },
        );
        const rows = await Promise.all(
            [...Map.groupBy(held, ({ client }) => client)].map(async ([client, inScope]) =>
                client.$collection(type).getMany(inScope),
            ),
        );

        // read nothing where no row is known
        const known = rows.flat().map((row) => JsonValue.object(row));
        const [first] = held;
        if (first === undefined || known.length === 0) {
            return undefined;
        }

        // list the actions the rows allow and the caller may run on every one of them
        const actions = type.actions(known, running, first.client.$context());
        const named = running.filter(
            (action) => action.call === undefined && type.methodOf(action) !== undefined,
        );
        const isAllowed = await permitted(type, [...actions, ...named], held);

        return {
            type,
            allowed: actions.filter((action) => isAllowed(action)),
            refused: named.filter((action) => !isAllowed(action)),
        };
    }

    /** Report whether what an action turns on is on at an element, absent for nothing. */
    isOn(action: Action, element: Element | null): boolean | undefined {
        const key = DeclarationReference.key(action.reference);

        return this.#handling(key, element)?.handler.isOn?.(element);
    }

    /** List the inputs an action still asks for at an element, beside those given. */
    asked<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
    ): readonly ActionInput[] {
        return this.#resolve(action, element, JsonValue.object(given)).asked;
    }

    /** Read the one input a menu asks for, none where it asks for several. */
    single<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
    ): ActionInput | undefined {
        const [first, ...others] = this.asked(action, element, given);

        return others.length === 0 ? first : undefined;
    }

    /**
     * Describe an action as a menu lists it at an element, undefined where it does not run.
     *
     * One that picks an object under those here is disabled until `isPickable` finds one.
     */
    entry<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        localization: Localization,
        given: Partial<ValuesOf<Inputs>> = {},
    ): MenuEntry | undefined {
        // list nothing for an action that does not run
        if (!this.has(action, element, JsonValue.object(given))) {
            return undefined;
        }

        return {
            action: action.reference,
            title: this.sentence(action, element, localization, given),
            icon: action.icon ?? null,
            shortcut: this.shortcut(action, given) ?? null,
            isDestructive: action.isDestructive,
            isRemoval: action.isRemoval,
            isRestoration: action.call?.isRestoration === true,
            isMain: false,
            origin: ActionRegistry.#origin(action, localization),
            isEnabled: action.child === undefined,
            state: this.#state(action, element, localization, given),
        };
    }

    /** Read where an action comes from, with a property's label and place. */
    static #origin(action: Action, localization: Localization): MenuEntryOrigin {
        // read the property of the type
        const { call, origin } = action;
        const field = call?.field;
        if (origin !== "property" || call === undefined || field === undefined) {
            return { kind: origin === "app" ? "app" : "engine" };
        }
        const label = present(call.object.label(field), `the label of property '${field}'`);

        return {
            kind: "property",
            label: localization.capitalize(localization.render(label)),
            index: call.object.properties.indexOf(field),
        };
    }

    /** Write an action's title with some input values, as adding inside for a nested creation. */
    title<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        localization: Localization,
        given: Partial<ValuesOf<Inputs>> = {},
    ): string {
        // title a creation inside its own type
        const { call } = action;

        return call !== undefined && ActionRegistry.#isInside(call, given)
            ? localization.render(t.context("action")`Add ${argument("type")} inside`, {
                  type: localization.render(call.object.declared.title, { count: 1 }),
              })
            : localization.capitalize(localization.render(action.title));
    }

    /** Read what a menu does with an action: pick or enter its one input, turn it on, or run it. */
    #state<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        localization: Localization,
        given: Partial<ValuesOf<Inputs>>,
    ): MenuEntryState {
        // read the one input left, and whether what it turns on is on
        const single = this.single(action, element, given);
        const isOn = this.isOn(action, element);

        // pick a listed input from its choices
        if (single !== undefined && this.isListed(action, single, element)) {
            const creation = this.creation(action, single, element, JsonValue.object(given));

            return {
                kind: "pick",
                input: single.describe(),
                isRepeated: action.isRepeated,
                creation:
                    creation === undefined || !this.has(creation, element)
                        ? null
                        : localization.render(creation.title),
            };
        }
        // enter a day or field in place
        else if (single !== undefined && ENTER_KINDS.has(single.type.kind)) {
            return { kind: "enter", input: single.describe() };
        }
        // turn on or off
        else if (isOn !== undefined) {
            return { kind: "check", isOn };
        }
        // run as it is
        else {
            return { kind: "run" };
        }
    }

    /** Write what an action does at an element: its sentence, its title while an input is asked. */
    sentence<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        localization: Localization,
        given: Partial<ValuesOf<Inputs>> = {},
    ): string {
        // write the title without a sentence
        const { summary } = action;
        if (summary === undefined) {
            return this.title(action, localization, given);
        }

        // write the title while an input is missing
        const { values, asked } = this.#resolve(action, element, JsonValue.object(given));
        if (asked.some(({ presence }) => presence === "required")) {
            return this.title(action, localization, given);
        }

        // write each value by its kind
        const handler = this.#handling(
            DeclarationReference.key(action.reference),
            element,
        )?.handler;
        const written = action.inputs.map((input): [string, string | number] => {
            // title a value the handler lists, else a declared choice, and count objects
            const value = values[input.name];
            const listed = handler
                ?.choices?.(input.name, element)
                .find(
                    (each) =>
                        value !== undefined && canonicalize(each.value) === canonicalize(value),
                );
            if (listed !== undefined) {
                return [input.name, listed.title];
            } else if (input.type.kind === "object") {
                return [input.name, Array.isArray(value) ? value.length : 1];
            } else if (input.type.kind === "choice" && !Message.selects(summary, input.name)) {
                const choice = input.type.choices.find((each) => each.value === value);

                return [
                    input.name,
                    choice === undefined ? "" : Choice.of(choice, localization).title,
                ];
            }

            return [
                input.name,
                typeof value === "string" || typeof value === "number" ? value : "",
            ];
        });

        return localization.render(summary, Object.fromEntries(written));
    }

    /** Report whether the handler at an element runs an action with some input values. */
    accepts<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>>,
    ): boolean {
        const handler = this.#handling(
            DeclarationReference.key(action.reference),
            element,
        )?.handler;

        return handler?.accepts?.(given, element) ?? true;
    }

    /** Read the types of the objects an input takes, for a parent of any type the hosts. */
    objectTypes(
        action: Action,
        input: ActionInput,
        element: Element | null,
        given: JsonObject,
    ): readonly ObjectTypeReference[] | "any" {
        // take the types the input lists
        const types = input.objectTypes(given);
        const client = this.clientOf(action, input, element);
        const object = action.call?.object;
        const isParent = ActionRegistry.isParent(action, input);
        if (types !== "any") {
            return types;
        }

        // take the types the handler lists, else every type an object goes under
        const handler = this.#handling(
            DeclarationReference.key(action.reference),
            element,
        )?.handler;
        const choices = handler?.types?.(input.name, element, given);
        if (choices !== undefined) {
            return choices;
        } else if (!isParent || client === undefined || object === undefined) {
            return types;
        }

        return object.parents(client.$objects.value).map((each) => each.typeReference);
    }

    /** Find the action creating what an input picks: an object of its one type, by a title. */
    creation(
        action: Action,
        input: ActionInput,
        element: Element | null,
        given: JsonObject,
    ): Action | undefined {
        // take the one type the input lists
        if (input.type.kind !== "object") {
            return undefined;
        }
        const types = this.objectTypes(action, input, element, given);
        const [only, ...others] = types === "any" ? [] : types;
        const client = this.clientOf(action, input, element);
        if (only === undefined || others.length > 0 || client === undefined) {
            return undefined;
        }

        // take its creation where a title is among the inputs
        const creation = client.$objects.value.find((each) => each.isTypeOf(only))?.creation();

        return creation?.call?.title === undefined ? undefined : creation;
    }

    /** Run a creation and stay on the page, answering the object with its row unless canceled. */
    async create(
        creation: Action,
        element: Element | null,
        values: JsonObject,
    ): Promise<{ readonly reference: ObjectReference; readonly row: JsonObject } | undefined> {
        // run it
        const results = await this.#run(creation, element, values, "missing", null, "page");
        const [created] = results ?? [];
        if (created === undefined) {
            return undefined;
        }

        // read what it made
        const row = schema.jsonObject().parse(created);
        const [reference] = present(creation.call, "the creation's call").created([row]);

        return { reference: present(reference, "the created object"), row };
    }

    /** Report whether a person picks an input from a list at an element. */
    isListed(action: Action, input: ActionInput, element: Element | null): boolean {
        const { kind } = input.type;

        return (
            kind === "object" ||
            kind === "choice" ||
            (input.type.kind === "variant" && isKindOnly(input.type)) ||
            kind === "person" ||
            this.#isHandled(action, input, element)
        );
    }

    /** Report whether a handler lists an input's choices, a list that fails or loads included. */
    #isHandled(action: Action, input: ActionInput, element: Element | null): boolean {
        try {
            return this.handled(action, input, element).length > 0;
        } catch {
            // leave the failure to the list, which shows it in its own place
            return true;
        }
    }

    /** List the values a person picks an input from, narrowed by the values given. */
    choices(
        action: Action,
        input: ActionInput,
        element: Element | null,
        given: JsonObject,
        text: string,
        localization: Localization,
    ): Promise<readonly Choice[]> {
        // list them at once off a page, else as a task the page waits on
        const list = () => this.#choices(action, input, element, given, text, localization);
        const environment = this.#environment;

        return environment === undefined ? list() : environment.scheduler.task(list);
    }

    /** List the values a person picks an input from, those a text finds where it has words. */
    async #choices(
        action: Action,
        input: ActionInput,
        element: Element | null,
        given: JsonObject,
        text: string,
        localization: Localization,
    ): Promise<readonly Choice[]> {
        // offer none first where the search finds it
        const search = Search.of(text);
        const none = this.none(action, input, element, localization);
        const first =
            none !== undefined && (search.isEmpty || search.isIn([none.title])) ? [none] : [];

        // take what the handler lists
        const handling = this.#handling(DeclarationReference.key(action.reference), element);
        const handled = handling?.handler.choices?.(input.name, element) ?? [];
        const taken = input.type;

        // search the objects in the action's scope by the given values
        if (handled.length === 0 && taken.kind === "object" && taken.under === undefined) {
            const scope = this.#scopeAt(action, element);
            const types = this.objectTypes(action, input, element, given);
            const where = await this.where(action, input, element, given);

            const found = await this.search({ ...taken, types, where }, text, scope, localization);

            return [...first, ...found];
        }

        // else find the text in the titles and descriptions of the listed ones
        const listed =
            handled.length > 0
                ? handled
                : await this.#candidates(action, input, element, localization);
        const found = search.isEmpty
            ? listed
            : listed.filter((choice) => search.isIn([choice.title, choice.description ?? ""]));

        return [...first, ...found];
    }

    /** Read the choice of no value for an input, absent where the action takes none there. */
    none(
        action: Action,
        input: ActionInput,
        element: Element | null,
        localization: Localization,
    ): Choice | undefined {
        const isTaken = this.accepts(action, element, { [input.name]: null });

        return isTaken ? input.noneChoice(localization) : undefined;
    }

    /** List the values an input declares: its active choices, the people, or related objects. */
    async #candidates(
        action: Action,
        input: ActionInput,
        element: Element | null,
        localization: Localization,
    ): Promise<readonly Choice[]> {
        // take the active choices the input declares
        const taken = input.type;
        if (taken.kind === "choice") {
            const states = await this.#next(action, input, element);

            return taken.choices
                .filter(
                    (each) =>
                        Choice.isOffered(each) &&
                        (states === undefined || states.has(String(each.value))) &&
                        this.accepts(action, element, { [input.name]: each.value }),
                )
                .map((each) => Choice.of(each, localization));
        }
        // else a variant's kinds, each the value of its tag, where none asks for more
        else if (taken.kind === "variant" && isKindOnly(taken)) {
            return taken.kinds
                .filter((each) => Choice.isOffered(each))
                .map((each) => ({
                    ...Choice.of(each, localization),
                    value: { [taken.tag]: each.value },
                }));
        }
        // else the people who may read the object
        else if (taken.kind === "person") {
            return this.#people(action, input, element, localization);
        }
        // else the objects under those the action is on, such as a task's tags
        else if (taken.kind === "object" && taken.under !== undefined) {
            return this.#under(action, input, element, localization);
        }

        return [];
    }

    /** List the states all objects an action is on move to, undefined where nothing limits them. */
    async #next(
        action: Action,
        input: ActionInput,
        element: Element | null,
    ): Promise<ReadonlySet<string> | undefined> {
        // find the machine of the field the input writes, and the objects the action is on
        const { call } = action;
        const field = call?.template.fieldOf(input.name);
        const machine = field === undefined ? undefined : call?.object.fields[field]?.machine;
        if (call === undefined || field === undefined || machine === undefined) {
            return undefined;
        }

        // start a created object in the initial state or one reached from it, on its hosts
        if (call.object.methods[call.method]?.kind === "create") {
            return new Set(StateMachine.next(machine, machine.initial));
        }

        // leave the states open without objects
        const on = this.objectsOf(action, element);
        const [first] = on;
        if (first === undefined) {
            return undefined;
        }

        // read the objects' states from their space
        const client = present(
            this.#host?.clients.get(first.scope),
            `the client of scope '${first.scope}'`,
        );
        const rows = await client.$collection(call.object).getMany(on);
        const states = rows.map((row) => schema.string().parse(row[field]));

        // offer the states every object moves to
        const [own, ...others] = states.map((from) => new Set(StateMachine.next(machine, from)));
        const offered = present(own, `the state of ${action.name}'s first object`);

        return others.reduce((shared, each) => shared.intersection(each), offered);
    }

    /** List the people a person input takes: who reads the object, then the space's others. */
    async #people(
        action: Action,
        input: ActionInput,
        element: Element | null,
        localization: Localization,
    ): Promise<Choice[]> {
        // find the kinds the input's field takes, people for none given and for a variant's member
        const { call } = action;
        const field = call?.template.fieldOf(input.name);
        const declared = field === undefined ? undefined : call?.object.fields[field];
        const kinds = (declared?.principals ?? [principal.user]).map((kind) => kind.typeReference);
        const reading = call?.object.reading;
        if (call === undefined || field === undefined || reading === undefined) {
            throw new TypeError(`input '${input.name}' of '${action.name}' writes no person field`);
        }

        // follow the object the action is on, then list who reads the space, for a new object
        const [target] = this.objectsOf(action, element);
        const host = present(this.#host, `the host of ${action.name}`);
        const members = (await host.subjects(await host.space(), "read", kinds)) ?? [];
        const readers =
            target === undefined ? undefined : await host.subjects(target, reading.name, kinds);

        // list the space's people alone for a new object, and where the person may not see who reads it
        if (readers === undefined) {
            return await host.choices(members, localization);
        }

        // list who reads the first object the action is on, then the space's others without access
        const keys = new Set(readers.map((reader) => ObjectReference.key(reader)));
        const others = members.filter((member) => !keys.has(ObjectReference.key(member)));
        const [offered, denied] = await Promise.all([
            host.choices(readers, localization),
            host.choices(others, localization),
        ]);
        const description = localization.render(NO_ACCESS);

        return [...offered, ...denied.map((choice) => ({ ...choice, description }))];
    }

    /** List the objects under those an action is on, each titled as its type presents it. */
    async #under(
        action: Action,
        input: ActionInput,
        element: Element | null,
        localization: Localization,
    ): Promise<Choice[]> {
        // read them, then title each by itself, or by the object titling it
        const followed = await this.#follow(input, this.objectsOf(action, element));
        if (followed === undefined) {
            return [];
        }
        const { type, client, live } = followed;
        const rows = await this.#read(live, client.$source.connection);
        const context = client.$context();

        return Promise.all(
            rows.map(async (found) => {
                // refer to the row, and read the object titling it if its type has one
                const row = JsonValue.object(found);
                const scope = schema.string().parse(row["scope"]);
                const reference = type.reference(scope, schema.string().parse(row["id"]));
                const by = type.titleReference(row);
                const titling = by === undefined ? undefined : await this.#object(by);

                return titling === undefined
                    ? Choice.object(reference, type.appearance(row, context, localization))
                    : Choice.object(
                          reference,
                          titling.type.appearance(titling.row, context, localization),
                      );
            }),
        );
    }

    /** Follow the objects to pick for an input under some others, undefined for none. */
    async #follow(
        input: ActionInput,
        parents: readonly ObjectReference[],
    ): Promise<FollowedChildren | undefined> {
        // find their type and the replica of the space of those they are under
        const taken = input.type;
        const [reference] = taken.kind !== "object" || taken.types === "any" ? [] : taken.types;
        const under = taken.kind === "object" ? taken.under : undefined;
        const [first] = parents;
        if (reference === undefined || under === undefined || first === undefined) {
            return undefined;
        }
        const client = present(
            this.#host?.clients.get(first.scope),
            `the client of scope '${first.scope}'`,
        );
        await client.$declare([reference]);
        const type = client.$type(reference);

        // follow those referring to them
        const ids = parents.map(({ id }) => id);
        const live: Subscription<readonly object[]> = client
            .$collection(type)
            .findMany({ where: { [under]: { id: { in: ids } } } })
            .subscribe();

        return { type, client, live };
    }

    /** List the objects an action is on: its targets, or the objects it attaches under. */
    objectsOf(action: Action, element: Element | null): ObjectReference[] {
        // read the input naming them
        const name = action.call?.target ?? action.call?.parent;
        if (name === undefined) {
            return [];
        }
        const given = this.#resolve(action, element, {}).values[name];

        return given === undefined ? [] : schema.array(ObjectReference).parse([given].flat());
    }

    /** Read an object a reference refers to through the page's replicas, none outside them. */
    async #object(
        value: JsonValue | undefined,
        client = this.#host?.clients.get(ObjectReference.parse(value).scope),
    ): Promise<{ readonly type: ObjectType; readonly row: JsonObject } | undefined> {
        // read it in the replica of its scope
        if (client === undefined) {
            return undefined;
        }
        const reference = ObjectReference.parse(value);
        await client.$declare([reference]);
        const type = client.$type(reference);
        const [row] = await client.$collection(type).getMany([reference]);

        return row === undefined ? undefined : { type, row: JsonValue.object(row) };
    }

    /** Read the condition of the objects an input offers, besides those other inputs have. */
    async where(
        action: Action,
        input: ActionInput,
        element: Element | null,
        values: JsonObject,
    ): Promise<JsonCondition> {
        // refuse an input of a value
        const taken = input.type;
        if (taken.kind !== "object") {
            throw new TypeError(`input '${input.name}' takes no objects`);
        }

        // leave out the action's targets, the objects other inputs have, such as a link's parent,
        //  and what its handler leaves out
        const others = action.inputs
            .filter((other) => other.name !== input.name && other.type.kind === "object")
            .flatMap((other) => [values[other.name] ?? []].flat())
            .map((each) => ObjectReference.parse(each));
        const key = DeclarationReference.key(action.reference);
        const handler = this.#handling(key, element)?.handler;
        const refused = handler?.excludes?.(input.name, element, values) ?? [];
        const excluded = [...this.targets(action, element), ...others, ...refused].map(
            ({ id }) => id,
        );

        // meet the input's own condition, and share a field with every target where it says so
        const conditions: JsonCondition[] = taken.where === undefined ? [] : [taken.where];
        if (taken.within !== undefined) {
            const shared = await this.#within(action, taken.within, element);
            conditions.push(shared ?? { id: { in: [] } });
        }
        if (excluded.length > 0) {
            conditions.push({ id: { notIn: excluded } });
        }

        return { AND: conditions };
    }

    /** Compare the object an action is on with the one an input takes fields from. */
    async difference(
        action: Action,
        input: ActionInput,
        element: Element | null,
        values: JsonObject,
    ): Promise<ActionDifference | undefined> {
        // read the two objects where the person picked the other
        const { call } = action;
        const { type } = input;
        const [target] = this.targets(action, element);
        const given = type.kind === "fields" ? values[type.from] : undefined;
        const client = target === undefined ? undefined : this.#host?.clients.get(target.scope);
        if (
            call === undefined ||
            target === undefined ||
            given === undefined ||
            client === undefined
        ) {
            return undefined;
        }
        const other = ObjectReference.parse(given);
        const live = client
            .$collection(call.object)
            .findMany({ where: { id: { in: [target.id, other.id] } } })
            .subscribe();
        const rows = await this.#read(live, client.$source.connection);
        const kept = rows.find((row) => row["id"] === target.id);
        const from = rows.find((row) => row["id"] === other.id);

        // list the fields they differ in
        return kept === undefined || from === undefined
            ? undefined
            : {
                  object: call.object,
                  kept: { ...kept, id: target.id, scope: target.scope },
                  other: { ...from, id: other.id, scope: other.scope },
                  fields: Merge.differing(call.object, kept, from),
              };
    }

    /** Report whether the objects an input takes fields of differ. */
    async #isDiffering(
        action: Action,
        element: Element | null,
        values: JsonObject,
        input: ActionInput,
    ): Promise<boolean> {
        const difference = await this.difference(action, input, element, values);

        return difference !== undefined && difference.fields.length > 0;
    }

    /** Read the condition of sharing a field's value with every target, absent for none. */
    async #within(
        action: Action,
        shared: ActionWithin,
        element: Element | null,
    ): Promise<JsonCondition | undefined> {
        // read the targets' rows in their space
        const { call } = action;
        const targets = this.targets(action, element);
        const [first] = targets;
        const client = first === undefined ? undefined : this.#host?.clients.get(first.scope);
        if (call === undefined || client === undefined) {
            return undefined;
        }
        const live = client
            .$collection(call.object)
            .findMany({ where: { id: { in: targets.map(({ id }) => id) } } })
            .subscribe();
        const rows = await this.#read(live, client.$source.connection);

        // take the one value they all share, none where any lacks it or they differ
        const ids = new Set(
            rows.map((row) => ObjectReference.safeParse(row[shared.field]).data?.id),
        );
        const [id] = ids;

        return ids.size === 1 && id !== undefined && rows.length === targets.length
            ? { [shared.as]: { id } }
            : undefined;
    }

    /** Read a live query once its replica has it, or at once offline, and close it. */
    async #read<Value>(
        live: Subscription<Value>,
        connection: Observable<ObjectConnectionState>,
    ): Promise<Value> {
        // wait until the replica has the query, unless its remote is offline
        const settled = new AbortController();
        const offline = connection
            .until((state) => ObjectConnectionState.isOffline(state), settled.signal)
            .then(
                () => undefined,
                (error: unknown) => {
                    // end once settled
                    if (error !== settled.signal.reason) {
                        throw error;
                    }
                },
            );
        try {
            await Promise.race([live.ready, offline]);

            return await live.read();
        } finally {
            settled.abort();
            await live.close();
        }
    }

    /** Find the objects a person picks for a value: its type's, meeting its condition and text. */
    async search(
        objects: Extract<ActionType, { readonly kind: "object" }>,
        text: string,
        scope: string | undefined,
        localization: Localization,
    ): Promise<Choice[]> {
        // search the types' objects in the scope, else in the page's space, any type it has for any
        const { types, where, permission } = objects;
        const client = this.#clientOf(types === "any" ? undefined : types[0], scope);
        if (client === undefined) {
            return [];
        }

        // read the page's context before the search waits
        const context = client.$context();
        await client.$declare(types === "any" ? [] : types);
        const live = client.$search(text, {
            ...(types === "any" ? {} : { types: types.map((type) => client.$type(type)) }),
            ...(where === undefined ? {} : { where }),
            ...(permission === undefined ? {} : { permission }),
            limit: CHOICES,
        });
        const { hits } = await this.#read(live, client.$source.connection);

        return hits.map((hit) =>
            Choice.hit(client.$type(hit.reference), hit, context, localization),
        );
    }

    /** Find the replica of an input's objects: the one its action is on, else the page's. */
    clientOf(
        action: Action,
        input: ActionInput,
        element: Element | null,
    ): ObjectReplica | undefined {
        return input.type.kind === "object"
            ? this.#clientOf(
                  input.type.types === "any" ? undefined : input.type.types[0],
                  this.#scopeAt(action, element),
              )
            : undefined;
    }

    /** List the choices the handler at an element gives an input, none where it gives none. */
    handled(action: Action, input: ActionInput, element: Element | null): readonly Choice[] {
        const key = DeclarationReference.key(action.reference);

        return this.#handling(key, element)?.handler.choices?.(input.name, element) ?? [];
    }

    /** Read an input's value as a choice. */
    choice(
        action: Action,
        input: ActionInput,
        value: JsonValue,
        handled: readonly Choice[],
        localization: Localization,
        moment: Moment,
    ): Choice | Promise<Choice> {
        // find the handler's choice, or write the value
        const listed = handled.find((each) => JSON.stringify(each.value) === JSON.stringify(value));
        const { kind } = input.type;
        if (listed !== undefined) {
            return listed;
        } else if (kind !== "object" && kind !== "person") {
            return action.choice(input, value, localization, moment);
        } else {
            return this.#objectChoice(ValueType.reference(input.type, value), localization);
        }
    }

    /** Title an object by its row. */
    async #objectChoice(reference: ObjectReference, localization: Localization): Promise<Choice> {
        // open its scope's replica
        // NOTE #Performance: titling a reference outside an open scope opens and drops its replica per value
        const host = present(this.#host, "the page's host");
        const opening = new AbortController();
        try {
            const client =
                host.clients.get(reference.scope) ??
                (await host.open(reference.scope, opening.signal));
            const { type, row } = present(
                await this.#object(reference, client),
                `the row of '${reference.id}'`,
            );

            return Choice.object(reference, type.appearance(row, client.$context(), localization));
        } finally {
            opening.abort();
        }
    }

    /** List the values an input has as the action's handler tells, absent where it tells none. */
    current(
        action: Action,
        input: ActionInput,
        element: Element | null,
    ): readonly JsonValue[] | undefined {
        const key = DeclarationReference.key(action.reference);

        return this.#handling(key, element)?.handler.current?.(input.name, element);
    }

    /** List the objects an action runs on at an element, following the places that give them. */
    targets(action: Action, element: Element | null): ObjectReference[] {
        return this.#references(action, element, action.call?.target);
    }

    /** Read the objects an action shows: its targets, else its parents. */
    objects(action: Action, element: Element | null): ObjectReference[] {
        const { call } = action;

        return this.#references(action, element, call?.target ?? call?.parent);
    }

    /** Read the one type a call's parents input takes. */
    static #parentType(call: ActionCall): ObjectTypeReference {
        // refuse a call without a parents input of one type
        const types = call.inputs.find((each) => each.name === call.parent)?.objects?.types;
        if (types === undefined || types === "any" || types.length !== 1) {
            throw new TypeError(
                `action call '${call.object.name}.${call.method}' takes no parents of one type`,
            );
        }

        return present(types[0], "the parents input's type");
    }

    /** Read an input's objects from the places around the element. */
    #references(
        action: Action,
        element: Element | null,
        input: string | undefined,
    ): ObjectReference[] {
        // read none without a given input
        const given =
            input === undefined ? undefined : this.#resolve(action, element, {}).values[input];

        // refuse a value that is no reference
        return given === undefined
            ? []
            : schema.array(ObjectReference).parse(Array.isArray(given) ? given : [given]);
    }

    /** Follow the rows of the objects an action shows. */
    follow(
        action: Action,
        input: ActionInput,
        objects: readonly ObjectReference[],
        notify: (values: readonly JsonValue[]) => void,
    ): () => void {
        // log the follow
        const { call } = action;
        this.#telemetry?.log.debug("destack.action.follow", {
            "destack.action.key": DeclarationReference.key(action.reference),
            "destack.action.objects": objects.map((object) => object.id).join(" "),
        });

        // report no values without a call or objects
        const closing = new AbortController();
        if (call === undefined || objects.length === 0) {
            notify([]);

            return () => closing.abort();
        }

        // follow those of each space, telling once every space's are read
        const spaces = Map.groupBy(objects, ({ scope }) => scope);
        const read = new Map<string, readonly JsonObject[]>();
        const watch = async (
            scope: string,
            references: readonly ObjectReference[],
            stopping: AbortSignal,
        ) => {
            // open the scope, such as the universe's of a predefined role
            const host = present(this.#host, "the page's host");
            const client = host.clients.get(scope) ?? (await host.open(scope, stopping));
            await client.$declare([call.object.typeReference]);

            // pick the targets' type or that of the parents' pairs, else the parents' type
            const isPairing = call.isPairing(input);
            const type =
                call.target === undefined && !isPairing
                    ? client.$type(ActionRegistry.#parentType(call))
                    : call.object;
            const some = { id: { in: references.map(({ id }) => id) } };
            const where = isPairing ? { parent: some } : some;
            const query = { where, ...type.scopeRead(scope) };
            const followed = client.$collection(type).findMany(query).subscribe();

            // wait until every object is read, or the whole query of pairs
            const whole = Subscription.whole(
                followed,
                (rows) => !isPairing && rows.length === references.length,
            );
            const live = Subscription.counted(whole, client.$environment.scheduler);
            try {
                for await (const rows of Subscription.values(live, stopping)) {
                    read.set(
                        scope,
                        rows.map((row) => JsonValue.object(row)),
                    );
                    if (read.size === spaces.size) {
                        // read each value once, in the order the rows have them
                        const values = call.values(input, [...read.values()].flat(), type) ?? [];

                        // log and tell the values
                        this.#telemetry?.log.debug("destack.action.notify", {
                            "destack.action.key": DeclarationReference.key(action.reference),
                            "destack.action.objects": objects.length,
                            "destack.action.values": values.length,
                        });
                        notify(values);
                    }
                }
            } finally {
                await live.close();
            }
        };
        const tasks = TaskGroup.detached(closing.signal);
        for (const [scope, references] of spaces) {
            tasks.run((stopping) => watch(scope, references, stopping));
        }

        return () => closing.abort();
    }

    /** List an action's checks, false for a refusal, undefined before the page has a host. */
    checks(
        action: Action,
        element: Element | null,
        given: JsonObject = {},
    ): readonly PermissionCheck[] | false | undefined {
        // check the action it requires
        const { call, requires } = action;
        if (requires !== undefined) {
            return this.checks(requires, element);
        }

        // check nothing for a page's own action, or a type without access rows
        this.#revision();
        if (call === undefined || call.object.storage !== "durable") {
            return [];
        }
        // know nothing before the page has a host
        else if (this.#host === undefined) {
            return undefined;
        }

        // follow whether the page around a panel creates it
        this.#creator(action, element);

        // check the method's permission on each target whose access a scope of the page decides
        const { object } = call;
        if (call.target !== undefined) {
            // read the places around only without given targets
            const targets =
                given[call.target] ?? this.#resolve(action, element, given).values[call.target];
            const { permission } = object.method(call.method);
            const change = {
                method: call.method,
                ...(call.field === undefined ? {} : { field: call.field }),
            };

            return this.#opened(ActionRegistry.#referencesOf(targets))
                .filter((target) => this.#host?.clients.has(object.governingScope(target)) === true)
                .map((target) => ({ ...target, permission, ...change }));
        }

        // check adding to each parent an attachment or a nested object goes under
        const { values } = this.#resolve(action, element, given);
        const parent = call.parent ?? (object.parent === undefined ? undefined : "parent");
        const references = parent === undefined ? [] : ActionRegistry.#referencesOf(values[parent]);
        const isAdding = call.parent !== undefined || call.isCreation;
        const isAttaching = isAdding && object.isAttachment;
        const parents = this.#opened(references);

        // refuse a new object on a locked page
        if (call.isCreation && this.places(element).some(({ isLocked }) => isLocked)) {
            return false;
        }
        // refuse a parent without the attachment
        else if (isAttaching && !references.every((each) => this.#attaches(each, object))) {
            return false;
        } else if (isAdding && parents.length > 0) {
            return parents.map((each) =>
                object.parent === undefined
                    ? this.#hostCheck(object, each)
                    : object.creationCheck(each.scope, each),
            );
        }
        // check nothing for another method on the scope
        const isCreating = call.isCreation || object.method(call.method).authorization === "create";
        if (!isCreating) {
            return [];
        }
        // check creating it in the space, the page's own for a type that no client has
        const client = this.#clientOf(object.typeReference, this.#host.scope);
        const scope = client?.$scope ?? this.#host.scope;
        if (object.parent === undefined || object.parent.optional) {
            return [object.creationCheck(scope, undefined, call.method)];
        }

        // check having a parent of its one type, while the person has not chosen one
        const [possible, ...others] = object.parents(client?.$objects.value ?? []);

        return possible === undefined || others.length > 0
            ? []
            : [
                  {
                      ...possible.typeReference,
                      scope,
                      id: null,
                      permission: object.parent.add,
                      child: object.typeReference,
                  },
              ];
    }

    /** Report whether the type of an object takes an attachment. */
    #attaches(parent: ObjectReference, attachment: ObjectType): boolean {
        const client = this.#clientOf(parent, parent.scope);
        const type = client?.$objects.value.find((each) => each.isTypeOf(parent));

        return type?.attaches(attachment) === true;
    }

    /** Read what a method of an attachment without a parent takes: the host's permission for it. */
    #hostCheck(attachment: ObjectType, host: ObjectReference): PermissionCheck {
        // find how the host takes the attachment
        const client = present(this.#host?.clients.get(host.scope), "the host's client");
        const { attachments } = client.$type(host);
        const hosted = attachments.find(({ object }) => object.same(attachment));
        const { by } = present(hosted, "the host's attachment");

        return { ...host, permission: by, child: attachment.typeReference };
    }

    /** Read the references in an input's value. */
    static #referencesOf(value: JsonValue | undefined): ObjectReference[] {
        return [value].flat().flatMap((each) => {
            const { data } = ObjectReference.safeParse(each);

            return data === undefined ? [] : [data];
        });
    }

    /** Select the references whose scope the page opens. */
    #opened(references: readonly ObjectReference[]): ObjectReference[] {
        return references.filter(({ scope }) => this.#host?.clients.has(scope) === true);
    }

    /** Follow whether the person passes every one of some checks, as their access changes. */
    permits(checks: readonly PermissionCheck[], signal: AbortSignal): AsyncGenerator<boolean> {
        const host = this.#host;

        return Observable.latest(
            checks.map((check) => present(host, "the page's host").permits(check, signal)),
            (answers) => answers.every(Boolean),
        );
    }

    /** Follow whether the person passes some checks, undefined where one cannot be read. */
    async *decide(
        checks: readonly PermissionCheck[],
        signal: AbortSignal,
    ): AsyncGenerator<boolean | undefined> {
        // read permits again after a passing outage
        while (!signal.aborted) {
            // watch the connection before permits starts
            const recovery = this.#watchRecovery(checks, signal);
            try {
                yield* this.permits(checks, signal);

                return;
            } catch (error: unknown) {
                // end with its reader
                if (signal.aborted) {
                    return;
                }

                // log why it ended
                const failure = Failure.of(error);
                const environment = this.#environment;
                if (environment !== undefined) {
                    TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.warn(
                        "destack.action.undecided",
                        Failure.attributes(failure),
                    );
                }

                // refuse permanently where the home refuses
                if (REFUSED_STATES.has(ViewState.of(failure))) {
                    yield false;

                    return;
                }

                // report no decision, then wait for online
                yield undefined;
                if (!(await recovery.wait())) {
                    return;
                }
            } finally {
                recovery.stop();
            }
        }
    }

    /** Watch a check's connection from before a read starts so recovery to online wakes it. */
    #watchRecovery(
        checks: readonly PermissionCheck[],
        signal: AbortSignal,
    ): { readonly wait: () => Promise<boolean>; readonly stop: () => void } {
        // collect open clients serving the checks
        const clients = this.#host?.clients;
        if (clients === undefined || clients.size === 0) {
            return { wait: () => Promise.resolve(false), stop: () => undefined };
        }
        const scoped = checks
            .map((check) => clients.get(check.scope))
            .filter((client): client is ObjectReplica => client !== undefined);
        const watched = scoped.length > 0 ? [...new Set(scoped)] : [...clients.values()];

        // track leaving online and returning online
        const recovered = Promise.withResolvers<boolean>();
        let isDone = false;
        const stops: (() => void)[] = [];
        const finish = (isRecovered: boolean) => {
            if (isDone) {
                return;
            }
            isDone = true;
            signal.removeEventListener("abort", onAbort);
            for (const stop of stops) {
                stop();
            }
            recovered.resolve(isRecovered);
        };
        const onAbort = () => finish(false);
        signal.addEventListener("abort", onAbort, { once: true });

        // listen before permits starts
        for (const client of watched) {
            let wasAway = client.$sync.value.connection.status !== "online";
            stops.push(
                client.$sync.listen((sync) => {
                    const isOnline = sync.connection.status === "online";
                    if (!isOnline) {
                        wasAway = true;
                    } else if (wasAway) {
                        finish(true);
                    }
                }),
            );
        }

        return {
            wait: () => recovered.promise,
            stop: () => finish(false),
        };
    }

    /** Write the command that runs an action with values, a line for each target or parent. */
    async command(
        action: Action,
        element: Element | null,
        values: JsonObject,
        localization: Localization,
    ): Promise<string> {
        // take the flags of the call's inputs but its target, its parent and files
        const call = present(action.call, `the call of action '${action.name}'`);
        const inputs = call.inputs.filter(
            ({ name }) => name !== call.target && name !== call.parent,
        );
        const flags = FlagSet.of(call.object, inputs, "each").flags.filter((flag) => !flag.isFile);
        const set = new FlagSet(call.object, flags, "each");
        const me = this.#host?.person.id;

        // note the objects in the values, beside the targets or parents
        const references = this.objects(action, element);
        const objects = [...references];
        set.format(values, {
            me,
            timeZone: localization.timeZone,
            word: (subject, type) => {
                // note an object, and write people and mentions by their identifier
                if (type !== "mention" && type.kind === "object") {
                    objects.push(ObjectReference.parse(subject));
                }

                return subject.id;
            },
        });

        // read the word each object is found by, such as its key
        const found = await Promise.all(
            objects.map(async (object) => [Subject.key(object), await this.#word(object)] as const),
        );
        const words = new Map(found);
        const word = (subject: Subject): string =>
            present(words.get(Subject.key(subject)), `the word of object '${subject.id}'`);

        // write the values
        const written = set.format(values, {
            me,
            timeZone: localization.timeZone,
            word: (subject, type) =>
                type !== "mention" && type.kind === "object" ? word(subject) : subject.id,
        });
        const { object } = call;
        const line = (start: readonly string[]) =>
            ["destack", object.name, ...start, ...written]
                .map((each) => Flag.quote(each))
                .join(" ");

        // write a line for each target
        if (call.target !== undefined) {
            return references.map((each) => line([word(each), action.verb])).join("\n");
        }
        // write a line under each parent
        else if (call.parent !== undefined) {
            const host = `--${Casing.kebab(object.host)}`;

            return references.map((each) => line([action.verb, host, word(each)])).join("\n");
        }

        return line([action.verb]);
    }

    /** Read the word a command finds an object by, its identifier where it is out of reach. */
    async #word(object: ObjectReference): Promise<string> {
        const found = await this.#object(object);

        return found === undefined ? object.id : ObjectAppearance.word(found.type, found.row);
    }

    /** Title what an action runs on at an element, undefined where nothing says so. */
    async targetTitle(
        action: Action,
        element: Element | null,
        localization: Localization,
    ): Promise<string | undefined> {
        // take the handler's, for an action of the page's own
        const key = DeclarationReference.key(action.reference);
        const handled = this.#handling(key, element)?.handler.target?.(element);
        const { target } = action;
        if (handled !== undefined || target?.type.kind !== "object") {
            return handled;
        }

        // read the objects the target shows, one or several
        const shown = target.shown(this.places(element));
        const several = schema.array(ObjectReference).safeParse(shown).data;
        const lone = ObjectReference.safeParse(shown).data ?? several?.[0];
        const client = lone === undefined ? undefined : this.#host?.clients.get(lone.scope);
        if (lone === undefined || client === undefined) {
            return undefined;
        }

        // count several of one type by its title
        if (several !== undefined && several.length !== 1) {
            const isOneType = several.every(
                (each) => each.packageId === lone.packageId && each.type === lone.type,
            );
            await client.$declare(isOneType ? [lone] : []);
            const type = isOneType ? client.$type(lone) : undefined;
            const count = localization.number(several.length);

            return type === undefined
                ? undefined
                : `${count} ${localization.render(type.title, { count: several.length })}`;
        }
        // title a lone object as its type presents it
        else {
            const found = await this.#object(lone, client);

            return found?.type.appearance(found.row, client.$context(), localization).title;
        }
    }

    /** Find where an action runs with values: at an element, else where the person last was. */
    placeOf(action: Action, element: Element, given: JsonObject = {}): Element | null {
        // run it there, following where the person last was only when it does not apply there
        if (this.has(action, element, given)) {
            return element;
        }
        const last = this.last();

        return last?.isConnected === true ? last : null;
    }

    /** Offer an action calling a method wherever it applies, until it stops. */
    offer(action: Action): () => void {
        // offer it until it stops
        const key = DeclarationReference.key(action.reference);
        this.#offers.set(key, action);
        this.#changed();

        return () => {
            this.#offers.delete(key);
            this.#changed();
        };
    }

    /** Run a page's methods and undo through its clients until the signal aborts. */
    attach(options: ActionHostOptions, signal: AbortSignal): void {
        // take the host, and tell the readers
        const host = new ActionHost(options);
        this.#host = host;
        this.#changed();
        if (!isServer) {
            // end the attachment before, then follow the undo across the clients' stacks
            this.#attachment.abort();
            this.#attachment = new AbortController();
            const lifetime = AbortSignal.any([signal, this.#attachment.signal]);
            this.#setAttachments((count) => count + 1);
            const pageUndo = new PageUndo(
                [...host.clients.values()].map((client) => client.$undoStack),
            );
            this.#undo = pageUndo;
            pageUndo.listen(lifetime);

            // end the changes with the first client that ends
            const ends = [...host.clients.values()].map((client) => client.$end);
            const end = () => this.#setEnded(true);
            this.#setEnded(ends.some((each) => each.aborted));
            ends.forEach((each) => each.addEventListener("abort", end, { signal: lifetime }));

            // offer the actions on types views declare later
            for (const client of host.clients.values()) {
                const stop = client.$objects.listen(() => this.#changed());
                lifetime.addEventListener("abort", stop, { once: true });
            }

            // run undo and redo through it until the page ends
            const stops = [
                this.handle(undo, {
                    run: async () => void (await pageUndo.undo()),
                    isEnabled: () => !this.isEnded() && pageUndo.canUndo(),
                }),
                this.handle(redo, {
                    run: async () => void (await pageUndo.redo()),
                    isEnabled: () => !this.isEnded() && pageUndo.canRedo(),
                }),
                this.handle(reload, {
                    run: async () => {
                        present(this.#environment, "the page's environment").navigation.reload();
                    },
                }),
            ];
            lifetime.addEventListener("abort", () => stops.forEach((stop) => stop()), {
                once: true,
            });
        }
    }

    /** Read where actions run now: for the person, in the page's space. */
    context(environment: BrowserEnvironment): ActionContext {
        // read the host, which every page attaches before it renders
        this.#attachments();
        const host = this.#host ?? unmounted();
        const { packageId, type, scope, id } = host.person;

        return {
            subject: { packageId, type, scope, id },
            scope: host.scope,
            installation: host.installation,
            moment: Moment.of(environment),
        };
    }

    /** Read the undo across the attached clients' scopes, refusing it before they attach. */
    undo(): PageUndo {
        return present(this.#undo, "the page's undo before its clients attach");
    }

    /** Run an edit whose undo restores a selection, once the page's clients attach. */
    select<Value>(selection: UndoSelection, edit: () => Value): Value {
        return this.#undo === undefined ? edit() : this.#undo.select(selection, edit);
    }

    /** List the clients of the scopes the page opens. */
    clients(): readonly ObjectReplica[] {
        this.#attachments();

        return [...(this.#host?.clients.values() ?? [])];
    }

    /**
     * Prompt the person for missing inputs through a part of the page until it stops.
     *
     * An action's own form opens for missing inputs only: a run with every value given skips it.
     */
    prompt(prompt: ActionPrompt, questions: ActionQuestions = "all"): () => void {
        // add it as the latest
        const entry = { prompt, questions };
        this.#prompts = [...this.#prompts, entry];
        this.#changed();

        return () => {
            this.#prompts = this.#prompts.filter((each) => each !== entry);
            this.#changed();
        };
    }

    /** Find the latest prompt of an action's own. */
    #form(action: Action): ActionPrompt | undefined {
        // compare the references
        const key = DeclarationReference.key(action.reference);

        return this.#prompts.findLast(
            ({ questions }) =>
                typeof questions === "object" &&
                DeclarationReference.key(questions.reference) === key,
        )?.prompt;
    }

    /** Answer a question through the page's latest prompt, refusing without a part that prompts. */
    async answer(question: ActionQuestion): Promise<ActionPromptAnswer | undefined> {
        // prompt through the action's own part, else the latest part that answers it
        const [missing] = question.asked;
        const isBeside = ActionQuestion.isBeside(question);
        const shared = this.#prompts.findLast(
            ({ questions }) => questions === "all" || (questions === "beside" && isBeside),
        );
        const prompt = this.#form(question.action) ?? shared?.prompt;
        if (prompt === undefined) {
            const key = DeclarationReference.key(question.action.reference);
            throw new TypeError(
                missing === undefined
                    ? `action '${key}' removes for good, and no part of the page asks to confirm it`
                    : `input '${missing.name}' of action '${key}' is missing, and no part of the page asks for it`,
            );
        }

        // count the question open while it waits, so runs started inside it are nested
        this.#setQuestions((count) => count + 1);
        try {
            return await prompt(question);
        } finally {
            this.#setQuestions((count) => count - 1);
        }
    }

    /** Answer a frame's question where the person last was, null once they cancel. */
    async ask(question: FrameQuestion): Promise<ActionAnswer | null> {
        // read the action and the inputs the question asks for
        const action = this.require(question.action);
        const asked = question.asked.map((name) =>
            present(
                action.inputs.find((input) => input.name === name),
                `the input '${name}' of the action '${action.name}'`,
            ),
        );

        // prompt where the person last was, beside the control they pressed
        const answer = await this.answer({
            action,
            values: question.values,
            initial: Promise.resolve({}),
            title: question.title,
            asked,
            element: this.last(),
            anchor: question.anchor,
            isAgain: question.isAgain,
        });

        // return nothing once the person cancels
        if (answer === undefined) {
            return null;
        }

        // close the prompt, as the frame runs the action
        answer.close?.();

        return { values: answer.values, again: answer.again };
    }

    /** Report results to the person through a part of the page until it stops. */
    report(report: ActionReport): () => void {
        this.#reports = [...this.#reports, report];

        return () => {
            this.#reports = this.#reports.filter((each) => each !== report);
        };
    }

    /** Find an action of the page or of the types it opens, absent for another. */
    find(reference: DeclarationReference): Action | undefined {
        const key = DeclarationReference.key(reference);
        this.#revision();

        return (
            this.#action(key) ??
            this.#offers.get(key) ??
            [...this.#types()]
                .map((type) => type.actionOf(reference))
                .find((action) => action !== undefined)
        );
    }

    /** List the types the page's clients open, each once. */
    #types(): ReadonlySet<ObjectType> {
        return new Set(
            [...(this.#host?.clients.values() ?? [])].flatMap(
                ({ $objects: objects }) => objects.value,
            ),
        );
    }

    /** Read an action by its reference, failing for one the view lacks. */
    require(reference: DeclarationReference): Action {
        return present(this.find(reference), `the action '${DeclarationReference.key(reference)}'`);
    }

    /** Give a place to the actions in an element, else the whole page, until it stops. */
    place(at: PlaceAt, element?: Element): () => void {
        // add it, until it stops
        const given = this.#upsert(element);
        given.places = [...given.places, at];
        given.changed();

        return () => {
            given.places = given.places.filter((each) => each !== at);
            given.changed();
        };
    }

    /** List the places around an element, the nearest first, the page's own last. */
    places(element: Element | null): Place[] {
        return this.#targets(element).flatMap(({ places }) => places);
    }

    /** List what the elements around an element give, the innermost first, the page last. */
    #targets(element: Element | null): ActionTarget[] {
        // follow the places of each element, and leave out those that give none
        const giving = this.#path(element).filter((given) => {
            given.follow();

            return given.places.length > 0 || given.linked() !== undefined;
        });

        // take a later place of an element before an earlier one
        const path = giving.map((given) => ({
            element: given.element,
            places: given.places.toReversed().map((at) => at(element)),
            linked: given.linked(),
        }));

        // add the object of each link, unless a selection around the link has it
        return path.map(({ element: around, places, linked }, index) => {
            const isSelected = path
                .slice(index + 1)
                .some((outer) => Place.selection(outer.places).some(({ id }) => id === linked?.id));
            const isAdded = linked !== undefined && !isSelected;

            return {
                element: around,
                places: isAdded ? [...places, Place.current(linked)] : places,
            };
        });
    }

    /** List the element and those around it, innermost first, page last. */
    #path(element: Element | null): ActionElement[] {
        // list each element up to the page
        const path: ActionElement[] = [];
        for (let each = element; each !== null; each = each.parentElement) {
            path.push(this.#upsert(each));
        }

        // read the path anew once a detached element joins the page
        const root = path.at(-1);
        if (element !== null && !element.isConnected && root !== undefined) {
            root.follow();
            this.#wait(root);
        }

        return [...path, this.#page];
    }

    /** Tell the readers of a detached root once it joins the page. */
    #wait(root: ActionElement): void {
        // watch the document's tree while a root waits
        const element = root.element;
        if (isServer || element === undefined || this.#waits.has(root)) {
            return;
        }
        this.#waits.add(root);
        this.#waiting.add(new WeakRef(root));
        this.#joins ??= new MutationObserver(() => this.#join());
        this.#joins.observe(element.ownerDocument, { childList: true, subtree: true });
    }

    /** Tell the readers of each root that joined the page. */
    #join(): void {
        for (const waiting of this.#waiting) {
            const root = waiting.deref();

            // drop a root the page discarded
            if (root === undefined) {
                this.#waiting.delete(waiting);
            }
            // tell the readers of a root that joined
            else if (root.element?.isConnected === true) {
                this.#waiting.delete(waiting);
                this.#waits.delete(root);
                root.changed();
            }
        }

        // stop watching once none waits
        if (this.#waiting.size === 0) {
            this.#joins?.disconnect();
        }
    }

    /** Read what an element gives the actions, empty at first, the page's for none. */
    #upsert(element: Element | undefined): ActionElement {
        // take the page's, else the element's, else start the element's, which its readers follow
        if (element === undefined) {
            return this.#page;
        }
        const found = this.#elements.get(element);
        if (found !== undefined) {
            return found;
        }
        const started = new ActionElement(element);
        this.#elements.set(element, started);

        return started;
    }

    /** Count the handlers of an action, adding it with the first and dropping it with the last. */
    #count(key: string, action: Action, step: 1 | -1): void {
        // drop the action with its last handler
        const count = (this.#counts.get(key) ?? 0) + step;
        if (count === 0) {
            this.#counts.delete(key);
            this.#actions.delete(key);
        }
        // add it with its first handler
        else if (count === 1 && step === 1) {
            this.#counts.set(key, count);
            this.#actions.set(key, action);
        }
        // count another handler
        else {
            this.#counts.set(key, count);
        }

        // tell the readers
        this.#invalidate(key);
    }

    /** Read the action under a key, following its handlers. */
    #action(key: string): Action | undefined {
        // follow the key's count of handler changes
        const [version] = this.#version(key);
        version();

        return this.#actions.get(key);
    }

    /** Read the count of handler changes of an action, zero at first. */
    #version(key: string): Signal<number> {
        // take the key's count, else start it apart from the reader, which it outlives
        const found = this.#versions.get(key);
        if (found !== undefined) {
            return found;
        }
        const version = runWithOwner(null, () => createSignal(0, { ownedWrite: true }));
        this.#versions.set(key, version);

        return version;
    }

    /** Notify the readers of an action and of the listing. */
    #invalidate(key: string): void {
        // write no signal on a server, which renders once
        if (isServer) {
            return;
        }
        const [, setVersion] = this.#version(key);
        setVersion((count) => count + 1);
        const [, setListed] = this.#listing;
        setListed((count) => count + 1);
    }

    /** List the key combinations that run an action: the person's, else the view's or its own. */
    keybindings(action: Action): Keybinding[] {
        const viewed = this.#keys[DeclarationReference.key(action.reference)];
        const declared = viewed ?? action.keybindings;

        return Keybinding.choose(action.reference, action.focus, declared, this.#shortcuts());
    }

    /** Read the key combination menus show for an action with some input values. */
    shortcut<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        given: Partial<ValuesOf<Inputs>> = {},
    ): Shortcut | undefined {
        const input = JsonValue.object(given);
        const found = this.keybindings(action).find((each) => Keybinding.isFor(each, input));

        return found === undefined ? undefined : Keybinding.on(found, this.keyboard())[0];
    }

    /** Describe an action at an element as the palette offers it to the person. */
    paletteEntry(action: Action, element: Element | null, localization: Localization): ActionEntry {
        // take the first keys of each binding's input values
        const { category, call } = action;
        const inputs = new Map(
            this.keybindings(action).map(({ input }) => [canonicalize(input), input]),
        );
        const keybindings = [...inputs.values()].flatMap((input) => {
            const title = this.sentence(action, element, localization, input);
            const shortcut = this.shortcut(action, input);

            return shortcut === undefined ? [] : [{ input, title, shortcut }];
        });

        // show a creation by its own icon, else by its type's
        const icon =
            call?.title === undefined
                ? action.icon
                : (call.object.method(call.method).icon ??
                  call.object.declared.icon ??
                  action.icon);

        // title no object that reads as its time, such as a backup
        const isTitled = call?.title !== undefined && call.object.titleTime === undefined;

        return {
            packageId: action.package.id,
            name: action.reference.name,
            title: localization.render(action.title),
            icon: icon ?? null,
            category: category === undefined ? null : localization.render(category),
            keybindings,
            creates: isTitled
                ? {
                      type: call.object.typeReference,
                      title: call.title,
                      isAttached: call.parent !== undefined,
                  }
                : null,
        };
    }

    /** Read the key combination menus show for another app's action, as the person chose it. */
    shortcutOf(action: ActionDescription): Shortcut | undefined {
        // take the person's combination over the declared one
        const reference = DeclarationReference.of(action);
        const declared = action.keybindings ?? [];
        const [found] = Keybinding.choose(reference, action.focus, declared, this.#shortcuts());

        return found === undefined ? undefined : Keybinding.on(found, this.keyboard())[0];
    }

    /** Read the element a key press acts on: its target, else what the pointer rests on. */
    target(event: KeyboardEvent): Element | null {
        // take the target or the element under the pointer
        const { target } = event;
        const pressed = isLooseTarget(target)
            ? this.#pointer
            : target instanceof Element
              ? target
              : null;

        // take what is around a plain link, whose object only a menu acts on
        const link = pressed?.closest(`[${ObjectPath.attribute}]`) ?? null;
        const isPlain = link !== null && this.#upsert(link).isEmpty;

        return isPlain ? link.parentElement : pressed;
    }

    /** Report whether a press may run an action, a destroying one with the focus in the view. */
    allows(action: Action, event: KeyboardEvent): boolean {
        // read whether the focus is in the view, or only the pointer
        const focus = this.target(event);
        const isPointed = isLooseTarget(event.target) && focus !== null;
        const isOutside = this.element?.contains(focus) === false;

        // guard what undo cannot take back, and a removal the view handles
        const isGuarded = action.isDestructive || (action.call === undefined && action.isRemoval);

        return !isGuarded || (!isPointed && !isOutside);
    }

    /** Run the innermost action a key press binds, of a part where one asks. */
    press(event: KeyboardEvent, part?: Element): boolean {
        // bind the actions at the focus
        const focus = this.target(event);
        const path = this.#focusPath(focus);
        const isField = isTextField(event.target);

        // leave Escape in an open layer to it
        const isEscape = event.key === "Escape" && focus !== null;
        const layer = isEscape ? openLayerOf(focus) : undefined;
        const around = [part, layer].filter((each) => each !== undefined);
        const offered = this.actions(focus);

        // bind the methods of the objects with the focus, but of none the pointer only rests on
        const methods = isLooseTarget(event.target) ? [] : this.#methods(focus, offered);
        const bound = [...offered, ...methods];
        const bindings = bound.flatMap((action) => {
            // take one handled in the part, where its focus may be
            const key = DeclarationReference.key(action.reference);
            const handler = this.#find(key, focus, path)?.element;
            const isOwn = around.every((each) => handler !== undefined && each.contains(handler));
            const isBound =
                isOwn && (action.focus === "any" || !isField) && this.allows(action, event);

            return !isBound
                ? []
                : this.keybindings(action).filter((each) =>
                      this.accepts(action, focus, each.input),
                  );
        });

        // bind the forwarded keybindings after them, where focus allows
        const forwarded = this.#forwarded;
        const forwarding = (forwarded?.keybindings() ?? []).filter(
            ({ focus: allowed }) => around.length === 0 && (allowed === "any" || !isField),
        );

        // run what the press completes: an own action, else a forwarded one on its page
        const isTaken = this.type(event, [...bindings, ...forwarding], part, (completed) => {
            const [binding] = completed;
            const own = completed.filter((each) => !forwarding.includes(each));
            if (own.length > 0) {
                this.startBindings(own, focus, bound);
            } else if (binding !== undefined) {
                forwarded?.run(binding);
            }
        });

        // log a modified press nothing took, with what was bound
        const isModified = event.metaKey || event.ctrlKey || event.altKey;
        if (isModified && !isTaken && !KeyPress.isModifier(event)) {
            this.#telemetry?.log.debug("destack.view.press.miss", {
                "destack.key": KeyPress.name(event),
                "destack.view.field": isField,
                "destack.view.part": part !== undefined,
                "destack.action.count": bindings.length,
                "destack.action.forwarded": forwarding.length,
            });
        }

        return isTaken;
    }

    /** Take a press for the shortcuts of some bindings, running what it completes. */
    type(
        event: KeyboardEvent,
        bindings: readonly Keybinding[],
        part: Element | undefined,
        run: (completed: readonly Keybinding[]) => void,
    ): boolean {
        // leave what something took, and a button's own
        if (event.defaultPrevented || isPressing(event)) {
            return false;
        }

        // forget the strokes another key breaks off, which Escape does alone
        const isTyping = this.sequence.isTyping();
        const pressed = this.sequence.press(event, bindings, this.keyboard());
        const isBroken =
            isTyping && !pressed.isTaken && part === undefined && !KeyPress.isModifier(event);
        if (isBroken) {
            this.sequence.cancel();
        }

        // read any other key that breaks them off anew
        const isEscaped = isBroken && event.key === "Escape";
        const { bindings: completed, isTaken } =
            isBroken && !isEscaped
                ? this.sequence.press(event, bindings, this.keyboard())
                : pressed;
        if (!isTaken && !isEscaped) {
            return false;
        }

        // take the press, and run what it completes
        event.preventDefault();
        if (completed.length > 0) {
            run(completed);
        }

        return true;
    }

    /** List the methods with keys of the objects selected at an element, none offered already. */
    #methods(element: Element | null, offered: readonly Action[]): Action[] {
        // take the types of the selected objects, as a menu lists their methods,
        //  but no current one, such as the object of an open page
        const references = Place.selection(this.places(element));
        const clients = [...(this.#host?.clients.values() ?? [])];
        const types = new Map(
            clients.flatMap((client) =>
                client.$objects.value
                    .filter((type) => references.some((each) => type.isTypeOf(each)))
                    .map((type) => [ObjectTypeReference.key(type.typeReference), { type, client }]),
            ),
        );

        // leave out what the page offers already, and every change on an ended page
        return [...types.values()].flatMap(({ type, client }) =>
            type
                .actions([], offered, client.$context())
                .filter(
                    (action) =>
                        action.keybindings.length > 0 &&
                        !offered.includes(action) &&
                        !this.isRefused(action),
                ),
        );
    }

    /** Start the first of the actions on one key that applies to the objects at an element. */
    startBindings(
        bindings: readonly Keybinding[],
        element: Element | null,
        actions: readonly Action[],
    ): void {
        // take the actions, the innermost first
        const bound = bindings.flatMap((binding) => {
            const key = DeclarationReference.key(binding.action);
            const action = actions.find(
                ({ reference }) => DeclarationReference.key(reference) === key,
            );

            return action === undefined ? [] : [{ action, input: binding.input }];
        });
        const [first, ...others] = bound;
        if (first === undefined) {
            return;
        }

        // start one alone at once, and one that runs on no object
        if (others.length === 0 || first.action.call?.target === undefined) {
            this.start(first.action, element, first.input);
        }
        // read which apply, and start the first of the key where none does, which tells why
        else {
            void this.at(element).then(
                (listed) => {
                    const { action, input } =
                        bound.find((each) =>
                            listed.some(({ name }) => name === each.action.name),
                        ) ?? first;
                    this.start(action, element, input);
                },
                (error: unknown) =>
                    this.fail(ActionRegistry.change(first.action, first.input, null), error),
            );
        }
    }

    /** Run another page's keybindings on that page, after this page's own, until aborted. */
    forward(
        keybindings: Accessor<readonly Keybinding[]>,
        run: (keybinding: Keybinding) => void,
        signal: AbortSignal,
    ): void {
        // forward them until aborted, unless another page's took their place
        const forwarded = { keybindings, run };
        this.#forwarded = forwarded;
        signal.addEventListener(
            "abort",
            () => {
                if (this.#forwarded === forwarded) {
                    this.#forwarded = undefined;
                }
            },
            { once: true },
        );
    }

    /** Read what an action does where the person last was, for the page's panels. */
    status(action: DeclarationReference): ActionStatus {
        // read whether the page runs it
        const key = DeclarationReference.key(action);
        this.#revision();
        const element = this.last();
        const handler = this.#handling(key, element)?.handler;
        if (handler === undefined) {
            return { ...ActionStatus.none, isEnabled: this.#isCalled(key) };
        }

        // read the values its handler tells
        const values: Record<string, JsonValue[]> = {};
        for (const { name } of this.#actions.get(key)?.inputs ?? []) {
            const current = handler.current?.(name, element);
            if (current !== undefined) {
                values[name] = [...current];
            }
        }

        return { isEnabled: true, isOn: handler.isOn?.(element) ?? null, values };
    }

    /** Run the actions a panel lacks on the page around it, until aborted. */
    relay(page: ActionPage, signal: AbortSignal): void {
        this.#around = page;
        signal.addEventListener("abort", () => (this.#around = undefined), { once: true });
    }

    /** Create the registry of a view mounted in an element until aborted. */
    adopt(
        element: HTMLElement,
        options: Pick<ActionRegistryOptions, "keys" | "environment" | "consent" | "errors">,
        signal: AbortSignal,
    ): ActionRegistry {
        // give the view's registry the person's keys
        const adopted = new ActionRegistry({
            ...options,
            element,
            shortcuts: () => this.#shortcuts(),
        });
        adopted.setKeyboard(this.keyboard());
        adopted.#isAlternate = () => this.isAlternate();
        this.#adopted.add(adopted);
        signal.addEventListener("abort", () => this.#adopted.delete(adopted), { once: true });

        return adopted;
    }

    /** Find the registry of the innermost view mounted around a target, else this one. */
    nearest(target: EventTarget | null): ActionRegistry {
        return this.#mounted(target)?.nearest(target) ?? this;
    }

    /** Report whether a target is in the registry's own view, outside the views mounted in it. */
    isIn(target: Element): boolean {
        const isInside = this.element?.contains(target) ?? true;

        return isInside && this.#mounted(target) === undefined;
    }

    /** List the registries acting at a target: its views', else the focused app's, this last. */
    around(target: EventTarget | null): readonly ActionRegistry[] {
        // act in the focused app outside every view, unless something covers it
        const mounted = this.#mounted(target);
        const focused = this.#frameAt(target)?.element ?? null;
        const adopted = mounted ?? this.#mounted(focused);

        return adopted === undefined ? [this] : [...adopted.around(focused ?? target), this];
    }

    /** Read the focused app's frame acting at a target from a page of its own, null for none. */
    frame(target: EventTarget | null): ActionFrame | null {
        const frame = this.#frameAt(target);

        return this.#mounted(frame?.element ?? null) === undefined ? frame : null;
    }

    /** Read the focused app's frame acting at a target, null for none, undefined until known. */
    acting(target: EventTarget | null): ActionFrame | null | undefined {
        const frame = this.#frame();
        const isInside = target instanceof Node && frame?.element?.contains(target) === true;

        return isInside || this.#isUncovered(target) ? frame : null;
    }

    /** Read the focused app's frame for a target outside every view and cover, null for none. */
    #frameAt(target: EventTarget | null): ActionFrame | null {
        return this.#isUncovered(target) ? (this.#frame() ?? null) : null;
    }

    /** Report whether a target is outside every view and every cover. */
    #isUncovered(target: EventTarget | null): boolean {
        // read no element on the server, which has none
        const isCovered =
            target !== null && target instanceof Element && target.closest(COVERS) !== null;

        return !isCovered && this.#mounted(target) === undefined;
    }

    /** Find the registry of the view the page mounts around a target. */
    #mounted(target: EventTarget | null): ActionRegistry | undefined {
        return [...this.#adopted].find(
            ({ element }) => target instanceof Node && element?.contains(target) === true,
        );
    }

    /** Follow the focused app's frame, undefined until known, acting outside every view. */
    setFrame(frame: Accessor<ActionFrame | null | undefined>): void {
        this.#frame = frame;
    }

    /** Replace the person's keyboard, once the page can read it. */
    setKeyboard(keyboard: Keyboard): void {
        this.#setKeyboard(keyboard);
    }

    /** Follow the person's shortcuts by binding, null for an unbound one. */
    setShortcuts(shortcuts: Accessor<Readonly<Record<KeybindingKey, Shortcut | null>>>): void {
        this.#shortcuts = shortcuts;
    }

    /** Read the person's shortcuts by binding, null for an unbound one. */
    shortcuts(): Readonly<Record<KeybindingKey, Shortcut | null>> {
        return this.#shortcuts();
    }

    /** Report whether the person holds Option, which turns actions into their commands. */
    isAlternate(): boolean {
        return this.#isAlternate();
    }

    /** Run the actions key presses bind anywhere on the page until aborted. */
    listen(signal: AbortSignal): void {
        // run each key press in the view it acts in
        this.setKeyboard(Keyboard.of(navigator.userAgent));
        window.addEventListener(
            "keydown",
            (event) => void this.around(this.target(event)).some((each) => each.press(event)),
            { signal },
        );
        this.track(signal);
    }

    /** Remember what the person points at and where they last were until aborted. */
    track(signal: AbortSignal): void {
        // remember what the pointer rests on
        window.addEventListener(
            "pointerover",
            ({ target }) => {
                // keep it for the keys of this event
                const pointed = target instanceof Element ? target : null;
                this.#pointer = pointed;
                this.nearest(target).#pointer = pointed;

                // show it to followers after the flush
                this.#setPointed(pointed);
                this.nearest(target).#setPointed(pointed);
            },
            { signal, passive: true },
        );
        document.documentElement.addEventListener(
            "pointerleave",
            () => {
                this.#pointer = null;
                this.#setPointed(null);
            },
            { signal, passive: true },
        );

        // follow Option from each key and pointer event, which tell it held from before
        const follow = (event: KeyboardEvent | PointerEvent): void => {
            this.#setAlternate(event.altKey);
        };
        for (const type of ["keydown", "keyup", "pointerdown", "pointerover"] as const) {
            window.addEventListener(type, follow, { signal, passive: true });
        }
        window.addEventListener("blur", () => this.#setAlternate(false), { signal });

        // remember where the person last was, apart from the buttons and menus running actions there
        const origins = new WeakMap<Element, Element | null>();
        window.addEventListener(
            "focusin",
            ({ target, relatedTarget }) => {
                // leave a focus on the page itself
                if (!(target instanceof Element)) {
                    return;
                }
                const actions = this.nearest(target);

                // read where they were, before a dialog where it gives the focus back
                const from =
                    relatedTarget instanceof Element ? relatedTarget.closest("dialog") : null;
                const isReturn = from !== null && !from.contains(target);
                const last = isReturn ? (origins.get(from) ?? null) : untrack(actions.last);

                // note where they were outside a dialog that takes the focus
                const into = target.closest("dialog");
                if (into !== null && !into.contains(last)) {
                    origins.set(into, last);
                }

                // stay there on an element that runs actions itself
                actions.#setLast(target.closest(RUNNERS) === null ? target : last);
            },
            { signal },
        );
    }

    /** Show what an action would do with some values, until the stop, absent where none shows. */
    preview<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>>,
    ): (() => void) | undefined {
        // leave a handled action to its handler
        const key = DeclarationReference.key(action.reference);
        const handling = this.#handling(key, element);
        const { call } = action;
        if (handling !== undefined || call?.target === undefined) {
            return handling?.handler.preview?.(given, element);
        }

        // read the targets of a call that writes fields
        const { target, object } = call;
        const { values } = this.#resolve(action, element, JsonValue.object(given));
        const found = values[target];
        const references = schema.array(ObjectReference).safeParse([found ?? []].flat());
        if (!references.success || references.data.length === 0) {
            return undefined;
        }

        // show the values here and on the page around a panel
        const ids = references.data.map(({ id }) => id);
        const stop = this.previews.show(object, ids, values);
        const page = this.#around;
        page?.setPreview(action.reference, values);
        this.#sent = values;

        return () => {
            // keep a later preview on the page
            stop();
            if (this.#sent === values) {
                page?.setPreview(action.reference, null);
                this.#sent = undefined;
            }
        };
    }

    /** Replace the preview a panel asked for by an action's input, null to stop. */
    setPreview(action: DeclarationReference, input: JsonObject | null): void {
        // stop the last preview
        this.#stopPreview?.();
        this.#stopPreview = undefined;

        // show the new one, nothing for an action the page lacks, such as of a custom property
        const found = this.find(action);
        if (found !== undefined && input !== null) {
            this.#stopPreview = this.preview(found, null, input);
        }
    }

    /** Run an action with its values previewed meanwhile. */
    async apply<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>>,
    ): Promise<void> {
        const stop = this.preview(action, element, given);
        await this.attempt(action, element, given).finally(stop);
    }

    /** Run an action as a person does from a control, showing them where it fails. */
    start<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
        trigger: Element | null = null,
    ): void {
        this.attempt(action, element, given, trigger).catch((error: unknown) =>
            globalThis.reportError(error),
        );
    }

    /**
     * Run an action from a control with a next step, showing the person where it fails.
     *
     * Return the result of each call, absent once it fails or the person cancels.
     */
    async attempt<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
        trigger: Element | null = null,
    ): Promise<readonly unknown[] | undefined> {
        try {
            return await this.run(action, element, given, trigger);
        } catch (error: unknown) {
            this.fail(ActionRegistry.change(action, JsonValue.object(given), null), error);

            return undefined;
        }
    }

    /**
     * Run an action where a person is, asking for what neither places nor the given values supply.
     *
     * A caller that gives values has decided, so it is asked only for required values it lacks.
     * A creation is asked only for required values too, as its object is complete without the rest.
     *
     * Return the result of each call, none for a handled action, absent once the person cancels.
     */
    run<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
        trigger: Element | null = null,
    ): Promise<readonly unknown[] | undefined> {
        // refuse a value the action does not take
        const values = JsonValue.object(given);
        const unknown = Object.keys(values).find((name) =>
            action.inputs.every((input) => input.name !== name),
        );
        if (unknown !== undefined) {
            const key = DeclarationReference.key(action.reference);

            return Promise.reject(
                new TypeError(`value '${unknown}' of action '${key}' is unknown`),
            );
        }

        // place a question beside the control as it stood when pressed
        const press = trigger === null ? null : { trigger, anchor: ActionRegistry.#box(trigger) };

        // mark the control at once, before the run waits for anything
        const settle = this.#begin(press);
        const ran = this.#run(action, element, values, "missing", press, "object");
        void ran.then(settle, settle);

        return ran;
    }

    /** Run an action where a person is, asking again after an answer that creates more. */
    async #run(
        action: Action,
        element: Element | null,
        given: JsonObject,
        asking: Asking,
        press: ActionPress | null,
        destination: Destination,
    ): Promise<readonly unknown[] | undefined> {
        // find the handler the element chooses, else the client calling the method
        const key = DeclarationReference.key(action.reference);
        const handler = this.#handling(key, element)?.handler;
        const { call } = action;
        const host = this.#host;
        if (handler === undefined && call !== undefined && host?.clients.size === 0) {
            // wait for the page's space, which attaches the clients
            const waiting = new AbortController();
            await host.client(host.scope, waiting.signal).finally(() => waiting.abort());

            // drop a press whose control left meanwhile
            if (press?.trigger.isConnected === false) {
                return undefined;
            }
        }
        const client = call === undefined ? undefined : this.#client(call);
        if (handler === undefined && (call === undefined || client === undefined)) {
            throw new TypeError(`the page runs no action '${key}' now`);
        }

        // create on the page around a panel, whose list gives the values the panel lacks
        const page = Object.keys(given).length === 0 ? this.#creator(action, element) : undefined;
        if (page !== undefined) {
            page.run(action.reference, {});

            return undefined;
        }

        // log the start with what runs it
        this.#telemetry?.log.info("destack.action.started", {
            "destack.action.key": key,
            "destack.action.runner": handler === undefined ? "call" : "handler",
        });

        // tell a person who may not create there, before asking them for anything
        const isCreating = handler === undefined && call?.isCreation === true;
        if (isCreating && (await this.isPermitted(action, element, given)) === false) {
            const objects: Message = { ...call.object.source.title, values: { count: 2 } };
            this.#reports.at(-1)?.({
                ...ActionRegistry.change(action, given, null),
                kind: "failed",
                description: { ...CANNOT_CREATE, values: { objects } },
                arguments: {},
            });

            return undefined;
        }

        // resolve the inputs, and ask for those left, while creating more, or before a call
        //  removes for good
        const resolve = (values: JsonObject) => this.#resolve(action, element, values);
        const first = handler === undefined ? await until(() => resolve(given)) : resolve(given);
        const asked =
            first.asked.length === 0
                ? first.asked
                : await this.#writable(action, first.values, first.asked);

        // ask a bare run for every value, a decided run or a creation for required ones
        const isBare =
            asking === "every" || (Object.keys(given).length === 0 && call?.isCreation !== true);
        const isFirst = asking === "missing" || asking === "every";
        const fields = asked.find(({ type }) => type.kind === "fields");
        const isLacking = isBare
            ? asked.length > 0
            : asked.some((input) => input.presence === "required") ||
              (fields !== undefined &&
                  (await this.#isDiffering(action, element, first.values, fields)));
        const isAsked =
            !isFirst || isLacking || (handler === undefined && call?.isDestructive === true);
        const isNested = untrack(this.#questions) > 0;

        // start an asked run or a creation at the picked objects, then at the one target's values
        const isStarting =
            (isAsked || isCreating) &&
            asked.some(
                (input) =>
                    input.objects?.initial !== undefined || ActionRegistry.isParent(action, input),
            );
        const starting = isStarting ? this.#initial(action, element, asked) : undefined;

        // open the form of a creation at once, and wait for the objects before any other
        const isOpening = isAsked && isCreating;
        const initial = starting === undefined || isOpening ? {} : await starting;
        const current = isAsked ? await this.#current(action, first.values, asked) : {};
        const timed =
            isCreating && isAsked && client !== undefined
                ? ActionRegistry.#timed(call, asked, client.$context().moment)
                : {};
        const values = { ...timed, ...current, ...initial, ...first.values };
        const answer = isAsked
            ? await this.answer({
                  action,
                  values,
                  initial:
                      starting === undefined || !isOpening
                          ? Promise.resolve({})
                          : starting.catch((error: unknown) => {
                                this.fail(ActionRegistry.change(action, values, null), error);

                                return {};
                            }),
                  title: call === undefined ? null : await this.#title(call, values),
                  asked,
                  element,
                  anchor: press?.anchor ?? null,
                  isAgain:
                      asking === "again" ||
                      (asking === "missing" &&
                          call !== undefined &&
                          ActionRegistry.#isInside(call, given)),
              })
            : { values: initial, again: null };
        if (answer === undefined) {
            return undefined;
        }

        // close the prompt once the action leaves or any step before it throws
        let isClosed = false;
        const close = () => {
            if (!isClosed) {
                isClosed = true;
                answer.close?.();
            }
        };
        try {
            const answered = { ...given, ...answer.values };
            const resolved =
                handler === undefined ? await until(() => resolve(answered)) : resolve(answered);

            // ask which fields to take once the answer picked the object
            const opened = resolved.asked.find(
                (input) =>
                    input.type.kind === "fields" && !asked.some((each) => each.name === input.name),
            );
            if (
                isAsked &&
                opened !== undefined &&
                (await this.#isDiffering(action, element, resolved.values, opened))
            ) {
                close();

                return await this.#run(action, element, answered, asking, press, destination);
            }

            // move the objects through the methods of their moves
            const moves = handler === undefined ? await this.#moves(action, resolved.values) : [];
            if (moves.length > 0) {
                close();

                // stop at the first the person cancels
                const results: unknown[] = [];
                for (const move of moves) {
                    const moved = await this.#run(
                        move.action,
                        element,
                        move.given,
                        move.asking,
                        press,
                        destination,
                    );
                    if (moved === undefined) {
                        return undefined;
                    }
                    results.push(...moved);
                }

                return results;
            }

            // prepare the form for a refusal
            const change = ActionRegistry.change(action, resolved.values, null);
            const reopen =
                isAsked && isCreating
                    ? () =>
                          this.#run(
                              action,
                              element,
                              answered,
                              answer.again === null ? "refused" : "again",
                              press,
                              destination,
                          )
                    : undefined;

            // span the run from its settled inputs to the frame painting its result
            const ran = this.#span(key);
            const settle = this.#begin(press);
            try {
                // mark the run, so undo assigns its changes and focuses where it ran
                const run: ActionRun = { action, place: element };
                this.#undo?.act(run);

                // call its method in the space of each target, telling the change by its one target's title
                let results: readonly unknown[];
                if (handler === undefined) {
                    const called = present(call, "the call of an action without a handler");
                    const read = async () => {
                        const title = await this.#title(called, resolved.values);

                        return ActionRegistry.change(action, resolved.values, title);
                    };
                    let told = called.isRemoval ? await read() : change;
                    let isRefused = false;
                    results = await this.#perform(
                        action,
                        called,
                        present(client, "the client of an action without a handler"),
                        resolved,
                        () => told,
                        (error) => {
                            isRefused = true;
                            if (ActionRegistry.#isAnswerable(error)) {
                                void reopen?.().catch((again: unknown) => this.fail(change, again));
                            }
                        },
                        close,
                    );

                    // read the title of what is still there, telling a refusal without it before then
                    const titling = called.isRemoval
                        ? Promise.resolve(told)
                        : read().then((titled) => (told = titled));

                    // enter a plain object, never a link or an attachment
                    const isEntered =
                        called.object.titledBy === undefined && !called.object.isAttachment;

                    // offer to share the object with a principal it set who cannot see it
                    this.#checkAccess(called, resolved.values, results).catch((error: unknown) =>
                        globalThis.reportError(error),
                    );

                    // tell the person what it did, and the one object their own unasked creation made
                    const [made, ...others] = called.created(results);
                    const isOne = !isAsked && !isNested && others.length === 0 && isEntered;
                    const next = isOne && destination === "object" ? (made ?? null) : null;
                    void this.#succeed(titling, run, next, () => isRefused).catch(
                        (error: unknown) => globalThis.reportError(error),
                    );
                }
                // hand the handler what its inputs take
                else {
                    const running = this.#hand(action, handler, element, resolved);
                    close();
                    results = await running;
                }

                // ask again at the same place from the values the person goes on with, as when creating more
                const { again } = answer;
                if (again !== null) {
                    void this.#run(
                        action,
                        element,
                        { ...given, ...again },
                        "again",
                        press,
                        destination,
                    ).catch((error: unknown) =>
                        this.fail(ActionRegistry.change(action, again, null), error),
                    );
                }

                return results;
            } catch (error: unknown) {
                // show the refusal and ask again
                close();
                settle();
                ran?.reject(error);
                if (reopen !== undefined && ActionRegistry.#isAnswerable(error)) {
                    this.fail(change, error);

                    return await reopen();
                }

                throw error;
            } finally {
                settle();
                ran?.resolve();
            }
        } finally {
            close();
        }
    }

    /** List the runs moving objects into a state by its methods, none where no method does. */
    async #moves(action: Action, values: JsonObject): Promise<readonly ActionMove[]> {
        // find the state an update or a move of objects sets
        const { call } = action;
        const isMove = call?.object.method(call.method).kind === "move";
        const [field, machine] =
            Object.entries(call?.object.fields ?? {})
                .map(([name, declared]) => [name, declared.machine] as const)
                .find(
                    ([name, each]) =>
                        each !== undefined &&
                        (isMove
                            ? call?.template.inputAt(name) !== undefined
                            : call?.field === name),
                ) ?? [];
        if (call?.target === undefined || field === undefined || machine === undefined) {
            return [];
        }

        // leave a state that no method moves to
        const to = values[call.template.inputAt(field) ?? field];
        const isMoved = Object.values(machine.transitions).some(
            (transition) => transition.to === to && transition.method !== undefined,
        );
        if (typeof to !== "string" || !isMoved) {
            return [];
        }

        // find the method of each object's move from the state it is in
        const given = schema.array(ObjectReference).parse([values[call.target] ?? []].flat());
        const found = await Promise.all(
            given.map(async (reference) => {
                const from = (await this.#object(reference))?.row[field];
                const method =
                    typeof from === "string" ? StateMachine.method(machine, from, to) : undefined;

                return { reference, method };
            }),
        );

        // run each method on its objects, then the action on the others
        const groups = Map.groupBy(found, ({ method }) => method);
        const moves = [...groups].flatMap(([method, each]): ActionMove[] => {
            if (method === undefined) {
                return [];
            }
            const moving = call.object.action(method);
            const on = moving.on(each.map(({ reference }) => reference));

            return [{ action: moving, given: on, asking: "every" }];
        });
        const others = groups.get(undefined);
        if (moves.length === 0 || others === undefined) {
            return moves;
        }
        const rest = { ...values, ...action.on(others.map(({ reference }) => reference)) };

        return [...moves, { action, given: rest, asking: "missing" }];
    }

    /** Report whether an action runs from an element or a control inside. */
    isRunning(element: Element): boolean {
        return [...this.#running()].some((trigger) => element.contains(trigger));
    }

    /** Report whether an action from an element works, with no choice open. */
    isBusy(element: Element): boolean {
        return this.isRunning(element) && this.#questions() === 0;
    }

    /** Mark a control while an action runs, until the returned end. */
    #begin(press: ActionPress | null): () => void {
        // mark nothing without a control
        if (press === null) {
            return () => {};
        }

        // mark the control, and remove the mark once
        const { trigger } = press;
        this.#setRunning((running) => new Set([...running, trigger]));

        return () => {
            this.#setRunning((running) =>
                running.has(trigger)
                    ? new Set([...running].filter((each) => each !== trigger))
                    : running,
            );
        };
    }

    /** Report whether a call creates an object under one of its own type, such as a sub-task. */
    static #isInside(call: ActionCall, given: Readonly<Record<string, unknown>>): boolean {
        return call.isCreation && call.object.parent?.object === call.object && "parent" in given;
    }

    /** Start each asked input at the one target's field of its name, a title at its title. */
    async #current(
        action: Action,
        values: JsonObject,
        asked: readonly ActionInput[],
    ): Promise<JsonObject> {
        // read the one target, none for an action on nothing or on several
        const { call } = action;
        const given = call?.target === undefined ? undefined : values[call.target];
        const references = schema.array(ObjectReference).safeParse([given ?? []].flat()).data ?? [];
        const [reference] = references;
        if (asked.length === 0 || reference === undefined || references.length > 1) {
            return {};
        }

        // read the target, none once gone
        const found = await this.#object(reference);
        if (found === undefined) {
            return {};
        }

        // take each input's field of its name, or the title for a title
        const { type, row } = found;
        const started = asked.flatMap((input): [string, JsonValue][] => {
            // read the field's value, a title only when written
            const isTitle = input.name === "title";
            const field = isTitle ? (type.presentation.title ?? input.name) : input.name;
            const value = Object.hasOwn(type.fields, field) ? row[field] : undefined;
            const isTaken = isTitle
                ? typeof value === "string" && value !== ""
                : value !== undefined && value !== null;

            return isTaken && value !== undefined ? [[input.name, value]] : [];
        });

        return Object.fromEntries(started);
    }

    /** Give a new object that needs a time the next one its type declares. */
    static #timed(call: ActionCall, asked: readonly ActionInput[], moment: Moment): JsonObject {
        // leave a time the person may leave out
        const required = asked.filter(({ presence }) => presence === "required");
        const names = new Set(required.map(({ name }) => name));
        const next = call.object.timed?.next(moment) ?? {};

        return Object.fromEntries(Object.entries(next).filter(([name]) => names.has(name)));
    }

    /** Report whether an input takes the parent a creation needs. */
    static isParent({ call }: Action, { name, presence }: ActionInput): boolean {
        return call?.isCreation === true && name === "parent" && presence === "required";
    }

    /** Pick the object each asked input starts at: a declared one, or the only possible parent. */
    async #initial(
        action: Action,
        element: Element | null,
        asked: readonly ActionInput[],
    ): Promise<JsonObject> {
        const picked = await Promise.all(
            asked.map(async (input): Promise<[string, JsonValue][]> => {
                // read the input's one type in the replica of the objects the action is on
                const objects = input.objects;
                const client = this.clientOf(action, input, element);
                const types =
                    objects === undefined ? [] : this.objectTypes(action, input, element, {});
                const [reference, ...others] = types === "any" ? [] : types;
                const isDeclared = objects?.initial !== undefined;
                const isOneType = reference !== undefined && others.length === 0;
                const isParent = isOneType && ActionRegistry.isParent(action, input);
                if (objects === undefined || client === undefined || !(isDeclared || isParent)) {
                    return [];
                }
                if (reference === undefined || others.length > 0) {
                    throw new TypeError(
                        `input '${input.name}' starts at an object of exactly one type`,
                    );
                }
                await client.$declare([reference]);
                const type = client.$type(reference);

                // read the object meeting the initial condition, or the possible parents up to a second
                const { where, initial, permission } = objects;
                const live = client
                    .$collection(type)
                    .findMany({
                        where: { ...where, ...initial },
                        limit: isDeclared ? 1 : 2,
                        ...(permission === undefined ? {} : { permission }),
                    })
                    .subscribe();
                const rows = await this.#read(live, client.$source.connection);
                const [id, second] = rows.map((row) => schema.string().parse(row["id"]));

                // start at the one possible object
                return id === undefined || second !== undefined
                    ? []
                    : [[input.name, type.reference(client.$scope, id)]];
            }),
        );

        return Object.fromEntries(picked.flat());
    }

    /** Find how to create the parent of a question's new object, once none is possible. */
    async firstParent(
        { action, asked, element, values }: ActionQuestion,
        localization: Localization,
    ): Promise<ActionParent | undefined> {
        // read the one type of parent, where the question leaves it open
        const input = asked.find((each) => ActionRegistry.isParent(action, each));
        const client = input === undefined ? undefined : this.clientOf(action, input, element);
        if (input === undefined || client === undefined || values[input.name] !== undefined) {
            return undefined;
        }
        const types = this.objectTypes(action, input, element, values);
        const [reference, ...others] = types === "any" ? [] : types;
        if (reference === undefined || others.length > 0) {
            return undefined;
        }

        // title it by its type, in the person's time zone, leaving a creation that asks for more
        await client.$declare([reference]);
        const type = client.$type(reference);
        const creation = type.creation();
        const title = creation?.call?.title;
        if (creation === undefined || title === undefined) {
            return undefined;
        }
        const name = localization.capitalize(
            localization.render(type.declared.title, { count: 1 }),
        );
        const required = creation.inputs.filter(({ presence }) => presence === "required");
        const zones = required.filter((each) => each.type.kind === "zone");
        const started: JsonObject = {
            ...Object.fromEntries(zones.map((each) => [each.name, localization.timeZone])),
            [title]: name,
        };
        if (required.some((each) => started[each.name] === undefined)) {
            return undefined;
        }

        // follow the possible parents until the replica has the first of them, or is offline
        const permission = input.objects?.permission;
        const query = client
            .$collection(type)
            .findMany({ limit: 1, ...(permission === undefined ? {} : { permission }) });
        const live = query.subscribe();
        const found = await this.#read(live, client.$source.connection);

        // read again before a no, as a query opened again starts at its earlier result
        const isNone = found.length === 0 && live.latest()?.isComplete === true;
        const isFirst = isNone && (await query).length === 0;

        return isFirst && (await this.isPermitted(creation, element, started)) === true
            ? { input, creation, values: started }
            : undefined;
    }

    /** Keep the inputs a person may write on every object an action acts on. */
    async #writable(
        action: Action,
        values: JsonObject,
        asked: readonly ActionInput[],
    ): Promise<readonly ActionInput[]> {
        // read the objects it acts on, none for an action on nothing
        const { call } = action;
        const target = call?.target === undefined ? undefined : values[call.target];
        if (call === undefined || target === undefined) {
            return asked;
        }
        const references = schema.array(ObjectReference).parse([target].flat());

        // check each guarded input's write permission on every object, as their home decides
        const host = present(this.#host, "the page's host");
        const checking = new AbortController();
        const kept = await Promise.all(
            asked.map(async (input) => {
                const guard = call.object.fields[input.name]?.access?.write;
                const checks =
                    guard === undefined
                        ? []
                        : references.map(async ({ scope, id }) => {
                              const client = await host.client(scope, checking.signal);

                              return await Subscription.read(client.$check(call.object, id, guard));
                          });

                return (await Promise.all(checks)).every(Boolean);
            }),
        ).finally(() => checking.abort());

        return asked.filter((_input, index) => kept[index] === true);
    }

    /** Hand a handler the values of an action's inputs, refusing values the inputs do not take. */
    #hand(
        action: Action,
        handler: ActionHandler,
        element: Element | null,
        resolved: ActionResolution,
    ): Promise<readonly unknown[]> {
        // refuse a value its input does not take
        const refused = action.inputs.find((input) => {
            const value = resolved.values[input.name];

            return value !== undefined && !input.accepts(value);
        });
        if (refused !== undefined) {
            const key = DeclarationReference.key(action.reference);
            throw new TypeError(`input '${refused.name}' of action '${key}' is invalid`);
        }
        const ran = handler.run({ element, values: resolved.values });

        return Promise.resolve(ran).then(() => []);
    }

    /** Span a run until its caller settles it and the next frame paints, none off a page. */
    #span(key: string): PromiseWithResolvers<void> | undefined {
        // span nothing off a page
        const environment = this.#environment;
        if (environment === undefined) {
            return undefined;
        }

        // end the span on the frame after the run
        const ran = Promise.withResolvers<void>();
        const attributes = { "destack.action.key": key };
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const spanned = scope.span("destack.view.action", attributes, async () => {
            await ran.promise;
            await environment.display.frame();
        });

        // report failures besides the run's, which its caller handles
        const failure = ran.promise.then(
            () => undefined,
            (error: unknown) => error,
        );
        spanned.catch(async (error: unknown) => {
            if (error !== (await failure)) {
                scope.captureException(error);
            }
        });

        return ran;
    }

    /** Resolve an action's inputs at an element from what is given and the places around. */
    #resolve(action: Action, element: Element | null, given: JsonObject): ActionResolution {
        const places = this.places(element);

        return action.call === undefined
            ? resolveInputs(action.inputs, places, given)
            : action.call.resolve(places, given);
    }

    /** Call an action's method for the targets of each space, with that space's client. */
    async #perform(
        action: Action,
        call: ActionCall,
        client: ObjectReplica,
        resolved: ActionResolution,
        change: () => ActionChange,
        onRefused: (error: unknown) => void,
        onDispatched?: () => void,
    ): Promise<readonly unknown[]> {
        // call a method on a scope at once
        const { target } = call;
        if (target === undefined) {
            const submission = client.$perform(action, resolved);
            onDispatched?.();

            return this.#predicted(action, submission, change, onRefused);
        }

        // call it for each space's targets together
        const given = resolved.values[target];
        const references = schema
            .array(ObjectReference)
            .parse(Array.isArray(given) ? given : [given]);
        const spaces = Map.groupBy(references, (reference) => reference.scope);
        const results = await Promise.all(
            [...spaces].map(async ([scope, targets]) => {
                // take the space's client, opening it until the change settles
                const settling = new AbortController();
                const host = present(this.#host, "the page's host");
                const own = await host.client(scope, settling.signal);

                // give one target as one, several as a list
                const values = {
                    ...resolved.values,
                    [target]: Array.isArray(given) ? targets : present(targets[0], "the target"),
                };

                // perform it, then let go of the client whatever the home answered
                const submission = own.$perform(action, { ...resolved, values });
                onDispatched?.();
                const settle = () => settling.abort();
                void Promise.resolve(submission).then(settle, settle);

                return await this.#predicted(action, submission, change, onRefused);
            }),
        );

        return results.flat();
    }

    /** Report whether other values can fix a refusal. */
    static #isAnswerable(error: unknown): boolean {
        const state = ViewState.of(Failure.of(error));

        return (
            Failure.isRefusal(error) &&
            !["unauthorized", "unconfirmed", "ungranted"].includes(state)
        );
    }

    /** Answer a submission's prediction if any, and tell the person once it is refused. */
    #predicted(
        action: Action,
        submission: Submission<readonly unknown[]>,
        change: () => ActionChange,
        onRefused: (error: unknown) => void,
    ): Promise<readonly unknown[]> {
        // wait for the home's answer of a call only the home decides
        const { call } = action;
        if (call?.object.method(call.method).isPredicted === false) {
            return Promise.resolve(submission);
        }

        // tell of a refusal after the prediction, whose own failure the caller takes
        const { predicted } = submission;
        const refuse = (error: unknown): void => {
            // ask the person to lift a refusal of their own change, else tell it
            if (!this.#request(error)) {
                this.refuse(change(), error);
            }
            onRefused(error);
        };
        void predicted.then(
            () => Promise.resolve(submission).catch(refuse),
            () => undefined,
        );

        return predicted;
    }

    /** Tell the person a call succeeded once its frame paints, unless its home refused it. */
    async #succeed(
        titling: Promise<ActionChange>,
        run: ActionRun,
        next: ObjectReference | null,
        isRefused: () => boolean,
    ): Promise<void> {
        // log the success with the object it enters
        this.#telemetry?.log.info("destack.action.succeeded", {
            "destack.action.key": DeclarationReference.key(run.action.reference),
            "destack.action.next": next === null ? "" : ObjectReference.key(next),
            "destack.action.reports": this.#reports.length,
        });

        // tell it at once off a page
        const change = await titling;
        const report = () => {
            if (!isRefused()) {
                this.#reports.at(-1)?.({ ...change, kind: "succeeded", run, next });
            }
        };
        const environment = this.#environment;
        if (environment === undefined) {
            report();
        }
        // else tell it once the frame paints
        else {
            await environment.scheduler.task(async () => {
                await environment.display.frame();
                report();
            });
        }
    }

    /** Offer to share an object with a principal named on it who cannot see it. */
    async offerShare(object: ObjectReference, subject: Subject, title: string): Promise<void> {
        // check whether the person may share the object, which its type's roles decide
        const host = present(this.#host, "the host of the named principal");
        const opening = new AbortController();
        let isSharer = false;
        try {
            const client = await host.client(object.scope, opening.signal);
            const type = client.$type(object);
            const permission = type.policy.definition.grantedBy;
            isSharer =
                Shareable.of(type.declared) !== undefined &&
                permission !== undefined &&
                (await Subscription.read(client.$check(type, object.id, permission)));
        } finally {
            opening.abort();
        }

        // report the offer
        this.#reports.at(-1)?.({
            key: `unshared-${ObjectReference.key(object)}`,
            message: () => ({ ...CANNOT_SEE, values: { name: title } }),
            kind: "unshared",
            object,
            subject,
            isSharer,
        });
    }

    /** Offer to share the one object a call sets a person or agent on, where they cannot see it. */
    async #checkAccess(
        call: ActionCall,
        values: JsonObject,
        results: readonly unknown[],
    ): Promise<void> {
        // find the principal the call sets in a field
        const subject = Object.entries(values).flatMap(([input, value]) => {
            const field = call.template.fieldOf(input);
            const isSubject = field !== undefined && call.object.fields[field]?.type === "subject";

            return isSubject ? (Subject.safeParse(value).data ?? []) : [];
        })[0];

        // leave out other principals, and types nobody shares by role
        const isNamed = NAMED.some((kind) => subject !== undefined && kind.is(subject));
        if (subject === undefined || !isNamed || Shareable.of(call.object.declared) === undefined) {
            return;
        }

        // find the one object the call created or changed
        const given = call.target === undefined ? undefined : values[call.target];
        const [object, ...others] =
            call.target === undefined
                ? call.created(results)
                : (schema.array(ObjectReference).safeParse([given].flat()).data ?? []);
        if (object === undefined || others.length > 0) {
            return;
        }

        // offer it for one who does not read it, where the person sees who does
        const host = present(this.#host, "the host of the named principal");
        const kinds = NAMED.map((kind) => kind.typeReference);
        const readers = await host.subjects(object, "read", kinds);
        if (readers?.some((reader) => reader.id === subject.id) === false) {
            const named = [Subject.object(subject)];
            const [choice] = await host.choices(named, SOURCE_LOCALIZATION);
            await this.offerShare(object, subject, present(choice, "the named principal").title);
        }
    }

    /** Tell the person a change failed, and report a failure nothing declares. */
    fail(change: ActionChange, error: unknown): void {
        // leave a change a closing client still queues
        if (Failure.isAbort(error)) {
            return;
        }

        // log it with its declared reason, none for an undeclared one
        const reason = error instanceof FamilyError ? error.message : undefined;
        const environment = this.#environment;
        const attributes = {
            "destack.action.key": change.key,
            "destack.action.reason": reason ?? "",
        };
        if (environment !== undefined) {
            TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.warn(
                "destack.action.failed",
                attributes,
            );
        }

        // ask the person to lift a refusal
        if (this.#request(error)) {
            return;
        }

        // leave a failure that the page shows to the page
        if (this.#isShownByPage(error)) {
            return;
        }

        // report it through the latest part
        const report = this.#reports.at(-1);
        const described = this.describe(Failure.of(error), []);
        report?.({ ...change, kind: "failed", ...described });

        // leave a declared failure its caller heard of
        if (report !== undefined && reason !== undefined) {
            return;
        }

        // report the rest by its action
        if (environment !== undefined) {
            TelemetryScope.of(import.meta.destack.package, environment.telemetry).captureException(
                error,
                { attributes },
            );
        }
        // report it to the page without telemetry
        else {
            globalThis.reportError(error);
        }
    }

    /** Tell the person of a predicted change its home refused, without leaving the page. */
    refuse(change: ActionChange, error: unknown): void {
        // leave a refusal that the page shows to the page
        if (this.#isShownByPage(error)) {
            return;
        }

        // tell a refusal through the latest part
        if (Failure.isRefusal(error)) {
            const described = this.describe(Failure.of(error), []);
            this.#reports.at(-1)?.({ ...change, kind: "failed", ...described });
        }
        // fail anything else
        else {
            this.fail(change, error);
        }
    }

    /** Read a failure's description and the arguments it renders with. */
    describe(
        failure: Failure,
        families: readonly PackageErrors[],
    ): {
        readonly description: Message | null;
        readonly arguments: Readonly<Record<string, JsonValue>>;
    } {
        // read the description its family declares
        const declared = [...this.#errors, ...families]
            .map((family) => family.description(failure))
            .find((description) => description !== undefined);

        // render it with the failure's data
        const { data } = failure;

        return {
            description: declared === undefined ? null : Message.parse(declared),
            arguments:
                data !== undefined && JsonValue.isObject(data)
                    ? Object.fromEntries(JsonValue.entries(data))
                    : {},
        };
    }

    /** Report whether the page shows a failure itself: a page-wide one, or its own end. */
    #isShownByPage(error: unknown): boolean {
        const state = ViewState.of(Failure.of(error));

        return ViewState.isPageWide(state) || (state === "outdated" && untrack(this.isEnded));
    }

    /** Request what lifts a refusal, answering whether the page left for it. */
    #request(error: unknown): boolean {
        return this.#consent?.(Failure.of(error), ElevatedError.mutation(error)) ?? false;
    }

    /** Read an action as the change it makes over some values, by title for one titled object. */
    static change(
        action: Action,
        values: JsonObject,
        title: string | Message | null,
    ): ActionChange {
        return {
            key: `action-${action.package.id}/${action.name}`,
            message: (which) => action.message(which, values, title),
        };
    }

    /** Read the box of the control a person pressed, in its page's viewport. */
    static #box(trigger: Element): FrameRect {
        const { x, y, width, height } = trigger.getBoundingClientRect();

        return { x, y, width, height };
    }

    /** Read the title of a call's one target, null for several or none. */
    async #title(call: ActionCall, values: JsonObject): Promise<string | Message | null> {
        // take the one target, else the one value referring to an object of the call's type
        const { object } = call;
        const own = ObjectTypeReference.key(object.typeReference);
        const isOwn = (value: JsonValue | undefined) => {
            const reference = ObjectReference.safeParse(value).data;

            return reference !== undefined && ObjectTypeReference.key(reference) === own;
        };
        const given =
            call.target === undefined ? Object.values(values).filter(isOwn) : values[call.target];
        const references = schema.array(ObjectReference).safeParse([given].flat()).data ?? [];
        const [reference] = references;
        if (reference === undefined || references.length > 1) {
            return null;
        }

        return await this.#titled(reference);
    }

    /** Read the title of an object, or of the one that titles it, null for none. */
    async #titled(reference: ObjectReference): Promise<string | Message | null> {
        // read an email contact by its address
        if (principal.contact.is(reference)) {
            return Contact.read(reference.id).address;
        }

        // read the titling object's own title
        const found = await this.#object(reference);
        const titling = found?.type.titleReference(found.row);
        if (titling !== undefined) {
            return await this.#titled(titling);
        }

        // read a text or a message
        const title = found?.type.presentation.title;
        const value = title === undefined ? undefined : found?.row[title];
        const message = Message.safeParse(value);
        if (message.success) {
            return message.data;
        }

        return typeof value === "string" && value !== "" ? value : null;
    }

    /** Find the client with the type an action calls: the page's space's, else another's. */
    #client(call: ActionCall): ObjectReplica | undefined {
        return this.#clientOf(call.object.typeReference, this.#host?.scope);
    }

    /** Report whether a client of the page has the type a call is on, or the page has none yet. */
    #isCallable(call: ActionCall): boolean {
        return this.#host?.clients.size === 0 || this.#client(call) !== undefined;
    }

    /** Find the client with a type, or any: a scope's, else the page's space's, else another's. */
    #clientOf(
        type: ObjectTypeReference | undefined,
        scope: string | undefined,
    ): ObjectReplica | undefined {
        const { clients = new Map<string, ObjectReplica>(), scope: own } = this.#host ?? {};
        const ordered = [clients.get(scope ?? ""), clients.get(own ?? ""), ...clients.values()];

        return ordered.find(
            (client) =>
                client !== undefined &&
                (type === undefined || client.$objects.value.some((each) => each.isTypeOf(type))),
        );
    }

    /** Read the scope of the nearest object an action acts on at an element, absent for none. */
    #scopeAt({ call }: Action, element: Element | null): string | undefined {
        // take the first of several
        const target = call?.inputs.find(({ name }) => name === call.target);
        const shown = target?.shown(this.places(element));
        const several = schema.array(ObjectReference).safeParse(shown).data;

        return (several?.[0] ?? ObjectReference.safeParse(shown).data)?.scope;
    }

    /** List the objects selected at an element, the nearest of each type. */
    selection(element: Element | null): ObjectReference[] {
        return Place.selection(this.places(element));
    }

    /** Read the object an element acts on. */
    object(element: Element | null): ObjectReference | undefined {
        return Place.one(this.places(element));
    }

    /** Tell readers of the actions that the handlers or places changed. */
    #changed(): void {
        // write no signal on a server, which renders once
        if (!isServer) {
            this.#setRevision((count) => count + 1);
        }
    }

    /** List what may handle actions: around the focus, the focused app's frame, then the page. */
    #focusPath(focus: Element | null): ActionElement[] {
        // look around the focused app's frame too for a focus outside every view
        const frame = this.#frameAt(focus)?.element ?? null;
        const around = frame === null ? [] : this.#path(frame);
        const own = this.#path(focus).filter((given) => !around.includes(given));

        return [...own, ...around];
    }

    /** Choose who handles an action, following its handlers. */
    #handling(key: string, focus: Element | null): Handling | undefined {
        const [version] = this.#version(key);
        version();

        return this.#find(key, focus);
    }

    /** Choose who handles an action, the innermost on the path first. */
    #find(key: string, focus: Element | null, path = this.#focusPath(focus)): Handling | undefined {
        // take the innermost enabled handler
        for (const given of path) {
            const enabled = (given.handlers.get(key) ?? []).filter(
                ({ handler }) => handler.isEnabled?.(focus) ?? true,
            );
            const handling = given === this.#page ? enabled.at(-1) : enabled[0];
            if (handling !== undefined) {
                return handling;
            }
        }

        // run it on the page around a panel
        const page = this.#around;
        const action = DeclarationReference.ofKey(key);

        return page === undefined || this.#isCalled(key) || !page.status(action).isEnabled
            ? undefined
            : {
                  element: undefined,
                  handler: {
                      run: ({ values }) => page.run(action, JsonValue.object(values)),
                      current: (input) => page.status(action).values[input],
                      isOn: () => page.status(action).isOn ?? undefined,
                  },
              };
    }

    /** Find the page around a panel that runs a creation, none where an element gives it values. */
    #creator(action: Action, element: Element | null): ActionPage | undefined {
        // stay in the panel for an action on an object, or at an element with places
        const page = this.#around;
        if (page === undefined || action.call?.isCreation !== true) {
            return undefined;
        }
        const isPlaced = this.places(element).length > this.places(null).length;

        return !isPlaced && page.status(action.reference).isEnabled ? page : undefined;
    }

    /** Report whether an action calls a method on a type that a scope of the page opens. */
    #isCalled(key: string): boolean {
        const call = this.#offers.get(key)?.call;

        return call !== undefined && this.#isCallable(call);
    }
}

/** Report whether the given values or the places give what an action acts on. */
function isGiven({ target }: Action, places: () => readonly Place[], given: JsonObject): boolean {
    return (
        target === undefined ||
        target.presence !== "required" ||
        given[target.name] !== undefined ||
        target.shown(places()) !== undefined
    );
}

/** Resolve a page's own action's inputs from what is given, the places around, and defaults. */
function resolveInputs(
    inputs: readonly ActionInput[],
    places: readonly Place[],
    given: JsonObject,
): ActionResolution {
    const values: Record<string, JsonValue> = {};
    for (const input of inputs) {
        const value = input.filled(
            Object.hasOwn(given, input.name) ? given[input.name] : input.shown(places),
        );
        if (value !== undefined) {
            values[input.name] = value;
        }
    }

    return { values, initial: {}, asked: ActionInput.asked(inputs, values) };
}

/** Measure how deep an element lies in its document, below every element for the page itself. */
function depthOf(element: Element | undefined): number {
    // count the elements around it
    let depth = -1;
    for (let each: Element | null = element ?? null; each !== null; each = each.parentElement) {
        depth += 1;
    }

    return depth;
}

/** Report whether a key press activates the button or link it is on. */
function isPressing(event: KeyboardEvent): boolean {
    const isPlain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

    return (
        isPlain &&
        (event.key === "Enter" || event.key === " ") &&
        event.target instanceof Element &&
        event.target.matches(PRESSED)
    );
}

/** Report whether a key press targets the page itself. */
function isLooseTarget(target: EventTarget | null): boolean {
    return target === null || target === document.body || target === document.documentElement;
}

/** Report whether a target is a field, which handles keys such as undo itself. */
export function isTextField(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement &&
            (target.isContentEditable || FIELD_ROLES.has(target.getAttribute("role") ?? "")))
    );
}

/** Give the place of a part to the actions in the element this is the `ref` of. */
export function place(at: () => Place): (element: Element) => void {
    // follow the part's place as the page shows the part
    const current = createMemo(at);

    return attached((actions, element) => actions.place(current, element));
}

/** Give the place at each element inside the element this is the `ref` of, from local state. */
export function placeAt(at: PlaceAt): (element: Element) => void {
    return attached((actions, element) => actions.place(at, element));
}

/** Read the actions the running page's components handle. */
export function useActions(): ActionRegistry {
    return useContext(ActionRegistryContext);
}

/** Handle an action in the element this is the `ref` of while it is mounted. */
export function handle<Inputs extends ActionInputs>(
    action: Action<Inputs>,
    handler: ActionHandler<Inputs>,
): (element: Element) => void {
    return attached((actions, element) => actions.handle(action, handler, element));
}

/** Attach something to the element a `ref` gets until its owner goes. */
function attached(
    attach: (actions: ActionRegistry, element: Element) => () => void,
): (element: Element) => void {
    // read the page's actions, and stop with the component that has the ref
    const actions = useContext(ActionRegistryContext);
    let stop: (() => void) | undefined;
    let current: Element | undefined;
    onCleanup(() => stop?.());

    // attach once per element, as a binding may pass the same one again
    return (element) => {
        if (element === current) {
            return;
        }
        stop?.();
        current = element;
        stop = attach(actions, element);
    };
}

/** The objects an action picks from under those it is on, as the page follows them. */
interface FollowedChildren {
    /** Their type. */
    readonly type: ObjectType;
    /** The replica of their space. */
    readonly client: ObjectReplica;
    /** Their rows. */
    readonly live: Subscription<readonly object[]>;
}

/** Decide which actions the caller may run on all of some objects, one check per permission. */
async function permitted(
    type: ObjectType,
    actions: readonly Action[],
    held: readonly { readonly client: ObjectReplica; readonly id: string }[],
): Promise<(action: Action) => boolean> {
    // name the permission each action on the objects needs, and the guard of each field it writes,
    //  null for a field without one
    const needs = (action: Action) => {
        // need nothing for an action on no object of the type
        const { call } = action;
        const method = type.methodOf(action);
        if (method === undefined) {
            return { permission: undefined, guards: [] };
        }

        // need the method's permission, and the guard of each field but the target
        const guards = (call?.inputs ?? [])
            .filter(({ name }) => name !== call?.target)
            .map(({ name }) => type.fields[name]?.access?.write ?? null);

        return { permission: method.permission, guards };
    };
    // read what the caller may do on every object, one decision each
    const decided = await Promise.all(
        held.map(async ({ client, id }) => {
            const target = { ...type.typeReference, scope: client.$scope, id };

            return await Subscription.read(client.$source.permissions(type, target));
        }),
    );
    const isGranted = (permission: string) =>
        decided.every(({ permissions }) => permissions.includes(permission));

    // allow an action whose method the caller may call, writing at least one of its fields if any
    return (action) => {
        // allow the call, and the writing of an unguarded field or of a guarded one the caller may
        const { permission, guards } = needs(action);
        const isCalled = permission === undefined || isGranted(permission);
        const isWritten =
            guards.length === 0 || guards.some((guard) => guard === null || isGranted(guard));

        return isCalled && isWritten;
    };
}

/** Report whether a variant's kind says it all, as no kind has members people set. */
function isKindOnly({ kinds }: Extract<ActionType, { readonly kind: "variant" }>): boolean {
    return kinds.every(({ members }) => members.every(({ isHidden }) => isHidden));
}
