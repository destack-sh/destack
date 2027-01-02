import {
    type Action,
    type ActionInput,
    type ActionInputs,
    Choice,
    type ObjectType,
    type PermissionCheck,
    type ValuesOf,
} from "@destack/object";
import { Moment } from "@destack/db";
import type { Clock } from "@destack/environment";
import { canonicalize, JsonValue, mapValues } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createDeferred,
    createMemo,
    createSignal,
    createStream,
    onCleanup,
    untrack,
} from "../solid/reactive.ts";
import { createEffect } from "../solid/effect.ts";
import { LOADING_DELAY } from "../solid/loading.ts";
import { type ActionRegistry, useActions } from "./action.ts";
import { useEnvironment } from "./context.ts";
import { useLocale } from "./locale.ts";

/** Compute a value only while something reads it. */
const LAZY = { lazy: true } as const;

/** An action, and where it runs. */
export interface ActionPlace<Inputs extends ActionInputs = ActionInputs> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** Where it runs, the page when absent. */
    readonly element?: Element | null;
    /** The control the person presses to run it, which its questions stand beside. */
    readonly trigger?: Element | null;
    /** The values given, the rest from where it runs. */
    readonly given?: Partial<ValuesOf<Inputs>> | undefined;
    /** The values its input has where the place shows them, those of its objects by default. */
    readonly values?: readonly JsonValue[];
    /** Whether its choices and values are followed, as they are by default. */
    readonly isFollowed?: boolean;
    /** The text a person searches its choices by, empty for all of them, absent to list none. */
    readonly text?: string;
}

/** What an action does at its place now, which buttons and menus draw. */
export interface ActionState {
    /** Report whether it runs. */
    readonly isEnabled: Accessor<boolean>;
    /** Report whether the person may run it, undefined without a place or a decision in time. */
    readonly isPermitted: Accessor<boolean | undefined>;
    /** Report whether what it turns on is on, undefined for nothing. */
    readonly isOn: Accessor<boolean | undefined>;
    /** Report whether an action a person ran from the control goes on, asking nothing. */
    readonly isRunning: Accessor<boolean>;
    /** Read the one input left, undefined for none or several. */
    readonly input: Accessor<ActionInput | undefined>;
    /** Report whether a person picks the input from a list. */
    readonly isListed: Accessor<boolean>;
    /** List what the place's text finds to pick the input from, none without a text. */
    readonly choices: Accessor<readonly Choice[]>;
    /** List the values the input has: its handler's, else each value its rows have, once. */
    readonly values: Accessor<readonly JsonValue[]>;
    /** The current values as titled choices. */
    readonly current: Accessor<readonly Choice[]>;
    /** Report whether the current values are read and titled. */
    readonly isLoaded: Accessor<boolean>;
    /** Report whether a choice is one of those values. */
    readonly isChosen: (choice: Choice) => boolean;
    /** Run it as a person does, with the input's value where it is given one. */
    readonly start: (value?: JsonValue) => void;
}

/** Follow what an action does at a place, nothing while there is none. */
export function useAction<Inputs extends ActionInputs>(
    read: () => ActionPlace<Inputs> | undefined,
): ActionState {
    // run it on the page without an element
    const actions = useActions();
    const locale = useLocale();
    const environment = useEnvironment();
    const place = () => {
        const given = read();

        return given === undefined ? undefined : { ...given, element: given.element ?? null };
    };

    // read whether it runs
    const isEnabled = createMemo(() => {
        // run nothing without a place
        const own = place();

        return (
            own !== undefined &&
            actions.has(own.action, own.element, JsonValue.object(own.given ?? {}))
        );
    });

    // list the checks of its permission, anew only when they differ
    const checks = createMemo(
        () => {
            const own = place();

            return own === undefined
                ? []
                : actions.checks(own.action, own.element, JsonValue.object(own.given ?? {}));
        },
        {
            equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null),
        },
    );
    const isPermitted = followChecks(actions, environment.clock, checks);

    // read whether what it turns on is on
    const isOn = createMemo(() => {
        // tell nothing of one that does not run
        const own = place();

        return own !== undefined && isEnabled() ? actions.isOn(own.action, own.element) : undefined;
    }, LAZY);

    // read the one input left of an action that runs or is refused, or whose values the place has
    const input = createMemo<ActionInput | undefined>(() => {
        const own = place();
        const isShown =
            own !== undefined &&
            (own.values !== undefined || isEnabled() || actions.isRefused(own.action));

        return isShown ? actions.single(own.action, own.element, own.given) : undefined;
    }, LAZY);
    const isListed = createMemo(() => {
        const own = place();
        const asked = input();

        return (
            own !== undefined &&
            asked !== undefined &&
            actions.isListed(own.action, asked, own.element)
        );
    }, LAZY);

    // follow the input's values, and list its choices where it has a list
    const followed = () => {
        // follow none unless asked to, and none without an input
        const own = place();
        const asked = own === undefined || own.isFollowed === false ? undefined : input();

        return own === undefined || asked === undefined ? undefined : { ...own, input: asked };
    };

    // list the choices the place's text finds
    const choices = createMemo(
        (): readonly Choice[] | Promise<readonly Choice[]> => {
            // list none without a searched place
            const own = followed();
            const text = own?.text;
            if (own === undefined || text === undefined || !isListed()) {
                return [];
            }

            // narrow them by the values given
            const given = JsonValue.object(own.given ?? {});

            return actions.choices(own.action, own.input, own.element, given, text, locale());
        },
        { equals: (one, other) => Choice.reuse(one, other) === one },
    );

    // follow what the place shows, else what the handler tells, else the rows, anew only when they differ
    const handled = createMemo(
        () => {
            const own = followed();

            return own === undefined
                ? []
                : (own.values ?? actions.current(own.action, own.input, own.element));
        },
        { equals: sameJsonValues },
    );

    // follow the rows of the objects it shows
    const subject = createMemo(
        () => {
            const own = followed();

            return own === undefined
                ? undefined
                : { ...own, targets: actions.objects(own.action, own.element) };
        },
        { equals: (before, after) => isSameSubject(before, after) },
    );
    const [stored, setStored] = createSignal<{
        readonly subject: ReturnType<typeof subject>;
        readonly values: readonly JsonValue[];
    }>({ subject: undefined, values: [] }, { ownedWrite: true });
    createEffect(
        () => (handled() === undefined ? subject() : undefined),
        (own) =>
            own === undefined
                ? undefined
                : untrack(() =>
                      actions.follow(own.action, own.input, own.targets, (values) =>
                          setStored({ subject: own, values }),
                      ),
                  ),
    );

    // read the rows of the subject followed now, none until they come, anew only when they differ
    const values = createMemo(
        () => {
            const current = stored();

            return handled() ?? (current.subject === subject() ? current.values : []);
        },
        { equals: sameJsonValues },
    );
    const keys = createMemo(() => new Set(values().map((value) => JSON.stringify(value))));

    // follow the choices the handler gives, anew only when they differ
    const offered = createMemo(
        () => {
            const own = followed();

            return own === undefined ? [] : actions.handled(own.action, own.input, own.element);
        },
        { equals: (one, other) => Choice.reuse(one, other) === one },
    );

    // title each current value
    const titles = createMemo(
        (): readonly Choice[] | Promise<readonly Choice[]> => {
            // title none without a value
            const own = place();
            const listed = values();
            if (own === undefined || listed.length === 0) {
                return [];
            }

            // drop an unset value unless the input lists one, such as no priority
            const asked = input();
            const isNoneListed =
                asked?.type.kind === "choice" &&
                asked.type.choices.some((choice) => choice.value === null);
            const set = listed.filter((value) => value !== null || isNoneListed);
            if (asked === undefined || set.length === 0) {
                return [];
            }

            // title declared values at once, and wait for the rows of objects
            const moment = Moment.of(environment);
            const titled = set.map((value) =>
                actions.choice(own.action, asked, value, offered(), locale(), moment),
            );

            return titled.every((choice): choice is Choice => !(choice instanceof Promise))
                ? titled
                : Promise.all(titled.map(async (choice) => await choice));
        },
        { equals: (one, other) => Choice.reuse(one, other) === one },
    );

    // show the last titles while the next ones load
    const current = createDeferred(titles, { loadingValue: [] });

    // wait for the rows, then for the title of each value but none
    const isLoaded = () =>
        place() !== undefined &&
        (handled() !== undefined || stored().subject === subject()) &&
        (current().length > 0 || values().every((value) => value === null));

    return {
        isEnabled,
        isPermitted,
        isOn,
        isRunning: () => {
            const trigger = place()?.trigger ?? null;

            return trigger !== null && actions.isRunning(trigger);
        },
        input,
        isListed,
        choices,
        values,
        current,
        isLoaded,
        isChosen: (choice) => keys().has(JSON.stringify(choice.value)),
        start: (value) => {
            // refuse a start without a place, or a value without the one input it answers
            const own = place();
            const asked = input();
            if (own === undefined) {
                throw new TypeError("action is invalid: it starts without a place");
            } else if (value !== undefined && asked === undefined) {
                throw new TypeError(
                    `action '${own.action.reference.name}' is invalid: a value starts it without one input`,
                );
            }

            // give the input's value beside those given
            const picked: Record<string, JsonValue> =
                value === undefined || asked === undefined ? {} : { [asked.name]: value };
            const given = {
                ...own.given,
                ...mapValues<Record<string, JsonValue>, Partial<ValuesOf<Inputs>>>(
                    picked,
                    (each) => each,
                ),
            };
            actions.start(own.action, own.element, given, own.trigger ?? null);
        },
    };
}

/** An input of an action and the objects the action runs on. */
interface ActionTargets {
    /** The input. */
    readonly input: ActionInput;
    /** The objects the action runs on. */
    readonly targets: readonly ObjectReference[];
}

/** Report whether two followed inputs read the same input of the same targets. */
function isSameSubject(
    before: ActionTargets | undefined,
    after: ActionTargets | undefined,
): boolean {
    // compare the targets by their keys
    const keysOf = (subject: ActionTargets | undefined) =>
        subject?.targets.map((target) => ObjectReference.key(target)).join(" ");

    return before?.input === after?.input && keysOf(before) === keysOf(after);
}

/** Report whether two JSON value lists are structurally equal without serializing. */
function sameJsonValues(
    left: readonly JsonValue[] | undefined,
    right: readonly JsonValue[] | undefined,
): boolean {
    if (left === right) {
        return true;
    } else if (left === undefined || right === undefined || left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index++) {
        const first = left[index];
        const second = right[index];
        if (first === undefined || second === undefined || !JsonValue.equals(first, second)) {
            return false;
        }
    }

    return true;
}

/** Follow whether the person may read a field, undefined without a decision in time. */
export function useReadable(
    object: ObjectType,
    id: Accessor<{ readonly scope: string; readonly id: string }>,
    field: string,
): Accessor<boolean | undefined> {
    // check the field's guard, nothing without one
    const actions = useActions();
    const { clock } = useEnvironment();
    const guard = object.guards[field];
    const checks = createMemo(
        () =>
            guard === undefined ? [] : [{ ...object.typeReference, ...id(), permission: guard }],
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );

    return followChecks(actions, clock, checks);
}

/** Follow whether the person passes every check, undefined without a decision in time. */
function followChecks(
    actions: ActionRegistry,
    clock: Clock,
    checks: Accessor<readonly PermissionCheck[] | false | undefined>,
): Accessor<boolean | undefined> {
    // decide them once something reads them, and anew as they change
    const decide = (): boolean | undefined | AsyncGenerator<boolean | undefined> => {
        // answer at once without checks
        const current = checks();
        if (current === undefined || current === false) {
            return current;
        } else if (current.length === 0) {
            return true;
        }

        // follow the others until the checks change
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return decisions(actions.decide(current, stopping.signal), clock, stopping.signal);
    };

    return createStream(decide, LAZY);
}

/** Follow a check's decisions, undefined before a late first one. */
async function* decisions(
    decided: AsyncGenerator<boolean | undefined>,
    clock: Clock,
    signal: AbortSignal,
): AsyncGenerator<boolean | undefined> {
    // wait a moment for the first one
    const waiting = new AbortController();
    const first = decided.next();
    const late = clock
        .sleep(LOADING_DELAY, AbortSignal.any([signal, waiting.signal]))
        .then(() => true)
        .catch(() => false);
    const isLate = await Promise.race([first.then(() => false), late]);
    waiting.abort();

    // show what waits on it as undecided meanwhile
    if (isLate) {
        yield undefined;
    }

    // follow the decisions
    const decision = await first;
    if (decision.done !== true) {
        yield decision.value;
        yield* decided;
    }
}
