import {
    type Action,
    type ActionInput,
    type ActionInputs,
    Choice,
    type ValuesOf,
} from "@destack/object";
import { JsonValue, mapValues } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Accessor, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { useActions } from "./action.ts";
import { useLocale } from "./locale.ts";

/** An action, and where it runs. */
export interface ActionPlace<Inputs extends ActionInputs = ActionInputs> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** Where it runs. */
    readonly element: Element | null;
    /** The control the person presses to run it, which its questions stand beside. */
    readonly trigger?: Element | null | undefined;
    /** The values given, the rest from where it runs. */
    readonly given?: Partial<ValuesOf<Inputs>> | undefined;
    /** Whether its choices and values are followed, as they are by default. */
    readonly isFollowed?: boolean;
    /** The text a person searches its choices by, empty for all of them, absent to list none. */
    readonly text?: string;
}

/** What an action does at its place now, which buttons and menus draw. */
export interface ActionState {
    /** Report whether it runs. */
    readonly isEnabled: Accessor<boolean>;
    /** Report whether what it turns on is on, undefined for nothing. */
    readonly isOn: Accessor<boolean | undefined>;
    /** Read the one input left, undefined for none or several. */
    readonly input: Accessor<ActionInput | undefined>;
    /** Report whether a person picks the input from a list. */
    readonly isListed: Accessor<boolean>;
    /** List what the place's text finds to pick the input from, none without a text. */
    readonly choices: Accessor<readonly Choice[]>;
    /** List the values the input has: its handler's, else each value its rows have, once. */
    readonly values: Accessor<readonly JsonValue[]>;
    /** The chosen values as titled choices. */
    readonly chosen: Accessor<readonly Choice[]>;
    /** Report whether a choice is one of those values. */
    readonly isChosen: (choice: Choice) => boolean;
    /** Run it as a person does, with the input's value where it is given one. */
    readonly start: (value?: JsonValue) => void;
}

/** Follow what an action does at a place, nothing while there is none. */
export function useAction<Inputs extends ActionInputs>(
    place: () => ActionPlace<Inputs> | undefined,
): ActionState {
    // read whether it runs, and whether what it turns on is on
    const actions = useActions();
    const locale = useLocale();
    const isEnabled = createMemo(() => {
        // run nothing without a place
        const own = place();

        return own !== undefined && actions.has(own.action, own.element);
    });
    const isOn = createMemo(() => {
        // tell nothing of one that does not run
        const own = place();

        return own !== undefined && isEnabled() ? actions.isOn(own.action, own.element) : undefined;
    });

    // read the one input left
    const input = createMemo<ActionInput | undefined>(() => {
        // take the first asked for, where it is alone
        const own = place();
        const asked =
            own !== undefined && isEnabled()
                ? actions.asked(own.action, own.element, own.given)
                : [];
        const [first, ...others] = asked;

        return others.length === 0 ? first : undefined;
    });
    const isListed = createMemo(() => {
        const own = place();
        const asked = input();

        return (
            own !== undefined &&
            asked !== undefined &&
            actions.isListed(own.action, asked, own.element)
        );
    });

    // follow the input's values, and list its choices where it has a list
    const followed = createMemo(() => {
        // follow none without an input
        const own = place();
        const asked = input();

        return own === undefined || asked === undefined || own.isFollowed === false
            ? undefined
            : { ...own, input: asked };
    });
    const [choices, setChoices] = createSignal<readonly Choice[]>([], { ownedWrite: true });
    createEffect(
        () => {
            // list for a place a person searches, such as an open menu
            const own = followed();
            const text = own?.text;

            return own === undefined || text === undefined || !isListed()
                ? undefined
                : { ...own, text, localization: locale() };
        },
        (own) => {
            // leave none listed without a place
            if (own === undefined) {
                return undefined;
            }

            // list those the text finds, dropping a search a later one replaced
            let isCurrent = true;
            const listed = untrack(() =>
                actions.choices(own.action, own.input, own.element, own.text, own.localization),
            );
            void listed.then(
                (found) => isCurrent && setChoices((earlier) => Choice.reuse(earlier, found)),
                reportError,
            );

            return () => {
                isCurrent = false;
            };
        },
    );

    // follow what the handler tells, else the rows, anew only when they differ
    const handled = createMemo(
        () => {
            const own = followed();

            return own === undefined ? [] : actions.chosen(own.action, own.input, own.element);
        },
        { equals: sameJsonValues },
    );

    // follow the rows of the targets, again once the places around give others
    const subject = createMemo(
        () => {
            const own = followed();

            return own === undefined
                ? undefined
                : { ...own, targets: actions.targets(own.action, own.element) };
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

    // title each chosen value
    const chosen = createMemo(
        (): readonly Choice[] | Promise<readonly Choice[]> => {
            // drop an unset value unless the input lists one, such as no priority
            const own = place();
            const asked = input();
            const isNoneListed =
                asked?.type.kind === "choice" &&
                asked.type.choices.some((choice) => choice.value === null);
            const set = values().filter((value) => value !== null || isNoneListed);
            if (own === undefined || asked === undefined || set.length === 0) {
                return [];
            }

            return Promise.all(
                set.map((value) => actions.choice(own.action, asked, own.element, value, locale())),
            );
        },
        { equals: (one, other) => Choice.reuse(one, other) === one },
    );

    return {
        isEnabled,
        isOn,
        input,
        isListed,
        choices,
        values,
        chosen,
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
