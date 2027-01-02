import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, size, space, text, weight } from "@destack/theme/tokens.stylex";
import * as typography from "@destack/theme/text";
import { argument, type Localization, Message, plural, t } from "@destack/locale";
import {
    type Action,
    type ActionContext,
    type ActionInput,
    type ActionType,
    Choice,
    customizable,
    type ObjectType,
    type Presentation,
    Property,
    PropertyValues,
    refuseInput,
    ValueType,
} from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import { present, schema, type JsonObject, type JsonValue } from "@destack/schema";
import { Hue } from "@destack/style";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import {
    type Accessor,
    type ActionParent,
    type ActionPrompt,
    type ActionPromptAnswer,
    type ActionAnswer,
    createEffect,
    createMemo,
    createSignal,
    Errored,
    For,
    type JSX,
    onCleanup,
    resolve,
    Show,
    untrack,
    useAction,
    useActions,
    useActionContext,
    ActionRegistry,
    ActionQuestion,
    useContext,
    Loading,
    useLocale,
    useClient,
    type FormField,
    useForm,
    createDraft,
    LayoutCatalog,
    type ActionQuestions,
    usePageWindow,
    useObjectAppearance,
    type ObjectLookup,
    ObjectLookupContext,
} from "@destack/view";
import { Loader } from "../loader/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogMedia,
    AlertDialogTitle,
} from "../alert-dialog/index.ts";
import { Badge } from "../badge/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import type { Render, RenderAttributes } from "../render/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { ActionDifferenceInput } from "./action-difference.tsx";
import { ActionInputField } from "./action-input-field.tsx";
import { MenuAutocomplete, MenuChoiceCreate, MenuPick, useMenuInput } from "../menu/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { ChoiceIcon, ObjectIcon } from "../choice-icon/index.ts";
import {
    CommandDialog,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandItemMeta,
    CommandItemTitle,
    CommandList,
    CommandShortcut,
    CommandItemIcon,
    useCommand,
} from "../command/index.ts";
import { itemMarker } from "../command/command.stylex.ts";
import {
    ObjectPicker,
    ObjectPickerInput,
    ObjectPickerCreate,
    ObjectPickerItem,
    ObjectPickerItems,
    ObjectPickerList,
    ObjectPickerValues,
    useObjectPicker,
} from "../object-picker/index.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../dialog/index.ts";
import { Highlight } from "../highlight/index.ts";
import { ChoiceCheck, Icon } from "../icon/index.ts";
import { CommandLine } from "../copy-button/index.ts";
import { Field, FieldError, FieldSizeContext, FieldGroup, useFieldSize } from "../field/index.ts";
import { useFieldState } from "../field/state.ts";
import { OpenContext } from "../layer/index.ts";
import { Label } from "../label/index.ts";
import { OverlayBoundary } from "../overlay-failure/index.ts";
import {
    Popover,
    PopoverClose,
    PopoverContent,
    PopoverFooter,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "../popover/index.ts";
import { Switch } from "../switch/index.ts";
import {
    type CalendarType,
    isCalendarType,
    ValueCalendar,
    FilesContext,
    GlyphInput,
    RichTextInput,
    type RichTextType,
    type InputProperties,
    ValueInput,
} from "../value-field/index.ts";
import { Form, FormSubmit } from "../form/index.ts";
import { inset } from "../position/inset.stylex.ts";

/** The kinds of input with several values of their own, which a chip opens as fields. */
const STRUCTURED_KINDS: ReadonlySet<string> = new Set(["struct", "variant", "json"]);

/** The kinds of input a creation sets as a chip beside its title, as property rows show them. */
const CHIP_KINDS: ReadonlySet<string> = new Set([
    "object",
    "choice",
    "person",
    "date",
    "time",
    "number",
    "duration",
    "language",
    "zone",
    ...STRUCTURED_KINDS,
]);

/** The field a customizable object stores its property values in. */
const PROPERTIES = "properties";

/** The objects a chip shows by title, two short titles being as wide as a long one. */
const CHIP_OBJECTS = 2;

/** The most choices digits pick from. */
const NUMBERED = 9;

/** The values an action's form keeps while open, as JSON writes them. */
const ACTION_VALUES = schema.record(schema.string(), schema.json());

/** The objects a confirmation names before it counts the rest, which fit a phone's height. */
const LISTED_REMOVALS = 5;

/** The layout of the dialog's form. */
const styles = style.create({
    // step back from the values
    none: {
        color: color.mutedForeground,
    },
    beside: {
        [inset.size]: "0px",
    },
    // fit a form beside its trigger
    anchored: {
        width: "20rem",
    },
    // show a choice's digit on the highlighted one and under the pointer
    digit: {
        opacity: {
            default: 0,
            [style.when.ancestor(":is([data-highlighted])", itemMarker)]: 1,
            [style.when.ancestor(":hover", itemMarker)]: { default: null, [media.hover]: 1 },
        },
    },
    // a dialog as wide as its calendar needs
    calendar: {
        maxWidth: "22rem",
    },
    target: {
        display: "flex",
    },
    // set the target on the edges of the list under it
    listTarget: {
        paddingBlockStart: space[3],
        paddingInline: space[3],
    },
    targetText: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    form: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[4],
        minHeight: 0,
    },
    // scroll the inputs inside the dialog's height, leaving room for focus rings
    inputs: {
        minHeight: 0,
        overflowY: "auto",
        marginInline: `calc(-1 * ${space[1]})`,
        paddingInline: space[1],
        marginBlock: `calc(-1 * ${space[1]})`,
        paddingBlock: space[1],
    },
    fields: {
        gap: space[4],
    },
    // stack a creation's head, fields and chips
    creation: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        rowGap: space[4],
        minHeight: 0,
    },
    // a creation's properties over its answers, beside them in a compact window
    bar: {
        display: "flex",
        flexDirection: "column",
        gap: space[4],
        marginBlockStart: "auto",
    },
    row: {
        flexDirection: "row",
        alignItems: "flex-end",
        justifyContent: "space-between",
        gap: space[2],
    },
    // a creation's answers, under a line across the dialog
    answers: {
        flexShrink: 0,
        alignItems: "center",
    },
    // set a creation's text close under its title
    head: {
        display: "flex",
        flexDirection: "column",
        rowGap: space[1],
    },
    // a creation's icon above its title, as on the object's page
    title: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        rowGap: space[2],
    },
    // a creation's title, typed as a heading without a box
    heading: {
        width: "100%",
        padding: 0,
        borderWidth: 0,
        outlineStyle: "none",
        backgroundColor: "transparent",
        color: color.foreground,
        "::placeholder": {
            color: color.mutedForeground,
        },
    },
    // the objects a confirmation names, a line each
    removed: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        margin: 0,
        padding: 0,
        listStyle: "none",
    },
    removal: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    rest: {
        color: color.mutedForeground,
    },
    // a creation's rich text under its title, drawn without its box
    rich: {
        minBlockSize: "2lh",
        paddingBlock: 0,
        paddingInline: 0,
        borderWidth: 0,
    },
    // a creation's properties, a row of chips that wraps
    chips: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[2],
    },
    // a relation's chips, read left to right as one sentence
    sentence: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[1],
        paddingBlock: space[2],
    },
    // a form's object, its button as wide as the field
    picked: {
        width: "100%",
        justifyContent: "flex-start",
    },
    // an input close to why it is refused, as wide as its content beside others
    problem: {
        gap: space[1],
    },
    compact: {
        width: "auto",
    },
    // an icon of a property without a value, quieter than a value
    unset: {
        color: color.mutedForeground,
        // start the first icon on the edge the title starts on
        marginInlineStart: {
            default: null,
            ":is([data-slot=action-chips] > :first-child, [data-slot=action-chips] > :first-child > *)": `calc((${icon.base} - ${size[1]}) / 2)`,
        },
    },
    // an empty chip's name, quieter than a value
    empty: {
        display: "contents",
        color: color.mutedForeground,
    },
    // a chip's name before its value
    name: {
        color: color.mutedForeground,
    },
    // how many more objects a chip has
    count: {
        color: color.mutedForeground,
    },
    // a creation's quiet header, on a title's line for the close button
    kicker: {
        lineHeight: `calc(${text.lgFontSize} * ${text.lgLineHeight})`,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // the footer's start, which holds the switch to create more
    more: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        marginInlineEnd: "auto",
        color: color.mutedForeground,
    },
});

/** A question on screen, and its answer. */
interface Prompt {
    /** The question. */
    readonly question: ActionQuestion;
    /** The unanswered prompt it opens within, shown again once it is answered. */
    readonly outer: Prompt | undefined;
    /** Whether the question is on screen, closing once answered. */
    readonly isOpen: Accessor<boolean>;
    /** Whether the person answered or cancelled it. */
    readonly isAnswered: Accessor<boolean>;
    /** Answer the question, cancelled without values. */
    readonly answer: (answer: ActionAnswer | undefined) => void;
}

/** Ask for what actions still need: a list, a calendar or a form, and to confirm removals. */
export function ActionDialog(properties: {
    /** The questions it answers, all by default. */
    readonly questions?: ActionQuestions;
}): JSX.Element {
    // show one question at a time, over the ones it asks within
    const actions = useActions();
    const [prompt, setPrompt] = createSignal<Prompt | undefined>(undefined, { ownedWrite: true });
    onCleanup(() => {
        // cancel each question on screen, inner ones first
        for (let current = untrack(prompt); current !== undefined; current = current.outer) {
            current.answer(undefined);
        }
    });
    const ask: ActionPrompt = (question) => {
        // read the question on screen it asks within, such as a pick creating
        const last = untrack(prompt);
        const outer = last !== undefined && untrack(last.isOpen) ? last : undefined;

        // answer once the person gives the values or cancels, then show the outer question again,
        //  so a question shows while on top and unanswered, closing in place when it is the last
        return new Promise<ActionPromptAnswer | undefined>((settle) => {
            // let the action run close the dialog after dispatch on submit
            let isSettled = false;
            const [isAnswered, setAnswered] = createSignal(false, { ownedWrite: true });
            const close = () => {
                setAnswered(true);
                if (outer !== undefined) {
                    setPrompt(outer);
                }
            };
            const shown: Prompt = {
                question,
                outer,
                isOpen: () => !isAnswered() && prompt() === shown,
                isAnswered,
                answer: (answer) => {
                    // answer once, passing close to the action run on submit
                    if (isSettled) {
                        return;
                    }
                    isSettled = true;
                    if (answer === undefined) {
                        close();
                        settle(undefined);
                    } else {
                        settle({ ...answer, close });
                    }
                },
            };
            setPrompt(shown);
        });
    };

    // mount the outer questions too, with what the person gave them
    const prompts = createMemo(() => {
        const stack: Prompt[] = [];
        for (let current = prompt(); current !== undefined; current = current.outer) {
            stack.unshift(current);
        }

        return stack;
    });

    // prompt while what is around it is open, as a closed dialog shows nothing
    const questions = untrack(() => properties.questions) ?? "all";
    createEffect(useContext(OpenContext), (isShown) =>
        isShown ? untrack(() => actions.prompt(ask, questions)) : undefined,
    );

    // pick the one input left from a list
    const picked = ({ question }: Prompt): ActionInput | undefined => {
        const [single, ...others] = question.asked;
        const isPicked =
            single !== undefined &&
            others.length === 0 &&
            actions.isListed(question.action, single, question.element);

        return isPicked ? single : undefined;
    };

    // pick the one day or time left on a calendar, but in a new object's form
    const dated = ({ question }: Prompt): DatedInput | undefined => {
        const [single, ...others] = question.asked;
        const isCreation = question.action.call?.isCreation === true;

        return single !== undefined &&
            others.length === 0 &&
            !isCreation &&
            isCalendarType(single.type)
            ? { input: single, type: single.type }
            : undefined;
    };

    return (
        <For each={prompts()}>
            {(current) => (
                <Show
                    when={current.question.asked.length > 0}
                    fallback={<ActionConfirm prompt={current} />}
                >
                    <Show
                        when={picked(current)}
                        fallback={
                            <Show when={dated(current)} fallback={<ActionForm prompt={current} />}>
                                {(found) => <ActionCalendar prompt={current} dated={found()} />}
                            </Show>
                        }
                    >
                        {(input) => <ActionPick prompt={current} input={input()} />}
                    </Show>
                </Show>
            )}
        </For>
    );
}

/** Render an input's choices: beside the button that asked, else over the page. */
function ActionPick(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The input to pick. */
    readonly input: ActionInput;
}): JSX.Element {
    // title the list by the action, and start on the one value it has
    const locale = useLocale();
    const { question, answer } = properties.prompt;
    const { action, element } = question;
    const title = () => locale().render(action.title);
    const own = useAction(() => ({ action, element, given: question.values }));
    const chosen = createMemo(() => own.values().map((value) => JSON.stringify(value)));
    const [first, ...others] = untrack(chosen);
    const start = first === undefined || others.length > 0 ? {} : { defaultValue: first };
    const close = (isOpen: boolean): void => {
        if (!isOpen) {
            answer(undefined);
        }
    };
    const actions = useActions();
    const pick = (value: JsonValue) => {
        // run it for this value and stay open, or answer with it
        const values = { [properties.input.name]: value };
        if (action.isRepeated) {
            actions.start(action, element, { ...question.values, ...values });
        } else {
            answer({ values, again: null });
        }
    };
    const list = () => (
        <ActionChoices
            prompt={properties.prompt}
            input={properties.input}
            chosen={chosen()}
            values={question.values}
            onPick={(choice) => pick(choice.value)}
        />
    );

    // open a menu beside the pressed control
    const { anchor } = question;
    if (anchor !== null) {
        return (
            <MenuAutocomplete filter={null}>
                <DropdownMenu open={properties.prompt.isOpen()} onOpenChange={close}>
                    <DropdownMenuContent anchor={anchor} align="start">
                        <ActionMenuPick
                            prompt={properties.prompt}
                            input={properties.input}
                            given={question.values}
                            values={own.values()}
                            isRepeated={action.isRepeated}
                            onPick={pick}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            </MenuAutocomplete>
        );
    }

    return (
        <CommandDialog
            size="sm"
            open={properties.prompt.isOpen()}
            title={title()}
            onOpenChange={close}
            {...start}
        >
            <AsyncBoundary fallback={null}>
                <ActionTarget question={question} xstyle={styles.listTarget} />
            </AsyncBoundary>
            {list()}
        </CommandDialog>
    );
}

/** An input that takes a day or a time. */
interface DatedInput {
    /** The input. */
    readonly input: ActionInput;
    /** Its type. */
    readonly type: CalendarType;
}

/** Render an input's calendar: beside the button that asked, else over the page. */
function ActionCalendar(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The input to give a day or a time. */
    readonly dated: DatedInput;
}): JSX.Element {
    // start from the value every target shares, then follow what the person types
    const locale = useLocale();
    const { question, answer } = properties.prompt;
    const { action, element } = question;
    const title = () => locale().render(action.title);
    const own = useAction(() => ({ action, element, given: question.values }));
    const [typed, setTyped] = createSignal<JsonValue | undefined>(undefined, { ownedWrite: true });
    const shared = () => (own.values().length === 1 ? own.values()[0] : undefined);
    const close = (isOpen: boolean): void => {
        if (!isOpen) {
            answer(undefined);
        }
    };

    // answer with a picked value, or clear it as null
    const calendar = () => (
        <ValueCalendar
            type={properties.dated.type}
            aria-label={properties.dated.input.title(locale())}
            value={typed() ?? shared()}
            onValueChange={(value) => setTyped(value)}
            onPick={(value) =>
                answer({ values: { [properties.dated.input.name]: value ?? null }, again: null })
            }
        />
    );

    // stand beside the pressed control
    const { anchor } = question;
    if (anchor !== null) {
        return (
            <Popover open={properties.prompt.isOpen()} onOpenChange={close}>
                <PopoverContent anchor={anchor} align="start" aria-label={title()}>
                    {calendar()}
                </PopoverContent>
            </Popover>
        );
    }

    return (
        <Dialog open={properties.prompt.isOpen()} onOpenChange={close}>
            <DialogContent xstyle={styles.calendar}>
                <DialogHeader>
                    <DialogTitle>{title()}</DialogTitle>
                    <AsyncBoundary fallback={null}>
                        <ActionTarget question={question} />
                    </AsyncBoundary>
                </DialogHeader>
                {calendar()}
            </DialogContent>
        </Dialog>
    );
}

/** Render the title of what an action runs on, where something says so. */
function ActionTarget(properties: {
    /** The question. */
    readonly question: ActionQuestion;
    /** The styles after its own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // read the title from the page or its replica
    const actions = useActions();
    const locale = useLocale();
    const target = createMemo(
        async () =>
            await actions.targetTitle(
                properties.question.action,
                properties.question.element,
                locale(),
            ),
    );

    return (
        <Show when={target()}>
            {(title) => (
                <div data-slot="action-target" {...style.attrs([styles.target, properties.xstyle])}>
                    <Badge variant="soft" color="gray" xstyle={styles.targetText}>
                        {title()}
                    </Badge>
                </div>
            )}
        </Show>
    );
}

/** The properties of an input's choices. */
interface ActionChoicesProperties {
    /** The question. */
    readonly prompt: Prompt;
    /** The input to pick. */
    readonly input: ActionInput;
    /** The values it has, as JSON. */
    readonly chosen: readonly string[];
    /** The values the inputs have, whose objects the list leaves out. */
    readonly values: JsonObject;
    /** Take the choice a person picks. */
    readonly onPick: (choice: Choice) => void;
}

/** Render the search and the list of an input's choices, those it has marked. */
function ActionChoices(properties: ActionChoicesProperties): JSX.Element {
    // pick an object from those the input offers, live, besides those the other inputs have
    const actions = useActions();
    const { question } = properties.prompt;
    const input = untrack(() => properties.input);
    const { type } = input;
    const client = createMemo(() =>
        type.kind === "object"
            ? actions.clientOf(question.action, input, question.element)
            : undefined,
    );

    // pick an object where a client serves the input's type, else a listed value
    return (
        <Show
            when={type.kind === "object" ? client() : undefined}
            fallback={<ActionValues {...properties} />}
        >
            {(found) => {
                // narrow the objects by the conditions the other inputs give, live
                const where = createMemo(
                    async () =>
                        await actions.where(
                            question.action,
                            input,
                            question.element,
                            properties.values,
                        ),
                );

                return (
                    <ObjectPicker
                        types={typesIn(
                            found(),
                            actions.objectTypes(
                                question.action,
                                input,
                                question.element,
                                properties.values,
                            ),
                        )}
                        where={where}
                        permission={type.kind === "object" ? type.permission : undefined}
                        scope={() => found().$scope}
                    >
                        <ActionObjects {...properties} />
                    </ObjectPicker>
                );
            }}
        </Show>
    );
}

/** Read some types in a replica, any as it is. */
function typesIn(
    client: ObjectReplica,
    types: readonly ObjectTypeReference[] | "any",
): readonly ObjectType[] | "any" {
    return types === "any" ? types : types.map((each) => client.$type(each));
}

/** Render the objects the picker around it found, numbered while short, then creating one. */
function ActionObjects(properties: ActionChoicesProperties): JSX.Element {
    // number the objects found while few
    const picker = useObjectPicker();
    const isNumbered = () => isShort(picker.found());

    // offer to create an object of the input's one type by its titled creation
    const actions = useActions();
    const locale = useLocale();
    const context = useActionContext();
    const { action, element, values } = properties.prompt.question;
    const creating = () => actions.creation(action, properties.input, element, values);

    // offer none before the person types
    const command = useCommand();
    const none = () =>
        command.search.value().trim() === ""
            ? actions.none(action, properties.input, element, locale())
            : undefined;
    const create = async (creation: Action, title: string) => {
        // run the creation with any text as its title, and leave it once canceled
        const made = await actions.create(creation, element, creation.titleValues(title));
        if (made === undefined) {
            return;
        }

        // pick what it created
        const { reference, row } = made;
        const type = present(creation.call, "the creation's call").object;
        properties.onPick(Choice.object(reference, type.appearance(row, context(), locale())));
    };

    return (
        <>
            <ObjectPickerInput
                placeholder={searchTitle(properties.prompt, properties.input, locale())}
            />
            <ObjectPickerList>
                <Show when={none()}>
                    {(choice) => (
                        <CommandItem
                            value={JSON.stringify(choice().value)}
                            aria-checked={isChosen(choice(), properties.chosen) ? "true" : "false"}
                            onSelect={() => properties.onPick(choice())}
                        >
                            <CommandItemIcon>
                                <ChoiceIcon choice={choice()} />
                            </CommandItemIcon>
                            <CommandItemTitle xstyle={styles.none}>
                                {choice().title}
                            </CommandItemTitle>
                            <ActionChoiceCheck choice={choice()} chosen={properties.chosen} />
                        </CommandItem>
                    )}
                </Show>
                <ObjectPickerItems>
                    {(choice, index) => (
                        <ObjectPickerItem
                            choice={choice}
                            aria-checked={isChosen(choice, properties.chosen) ? "true" : "false"}
                            onSelect={properties.onPick}
                        >
                            <ObjectPickerValues choice={choice} />
                            <ActionChoiceDigit
                                digit={isNumbered() ? index() + 1 : undefined}
                                onPick={() => properties.onPick(choice)}
                            />
                            <ActionChoiceCheck choice={choice} chosen={properties.chosen} />
                        </ObjectPickerItem>
                    )}
                </ObjectPickerItems>
                <Show when={creating()}>
                    {(creation) => (
                        <ObjectPickerCreate
                            type={present(creation().call, "the creation's call").object}
                            onCreate={(title) => {
                                const change = ActionRegistry.change(creation(), {}, null);
                                void create(creation(), title).catch((error: unknown) =>
                                    actions.fail(change, error),
                                );
                            }}
                        />
                    )}
                </Show>
            </ObjectPickerList>
        </>
    );
}

/** Render the values listed for an input, numbered while short. */
function ActionValues(properties: ActionChoicesProperties): JSX.Element {
    // list the values, numbered while few
    const locale = useLocale();
    const input = untrack(() => properties.input);
    const actions = useActions();
    const { action, element, values } = untrack(() => properties.prompt.question);
    const choices = createMemo(
        async () => await actions.choices(action, input, element, values, "", locale()),
    );
    const isNumbered = () => isShort(choices());

    // number the values after none
    const first = () => (choices()[0]?.value === null ? 0 : 1);
    const digit = (choice: Choice, index: number) =>
        isNumbered() && choice.value !== null ? first() + index : undefined;

    return (
        <>
            <CommandInput placeholder={searchTitle(properties.prompt, input, locale())} />
            <CommandList>
                <OverlayBoundary>
                    <CommandEmpty status="complete">
                        {locale().render(t.context("title")`No results`)}
                    </CommandEmpty>
                    <CommandGroup>
                        <For each={choices()}>
                            {(choice, index) => (
                                <CommandItem
                                    value={JSON.stringify(choice.value)}
                                    keywords={[choice.title]}
                                    aria-checked={
                                        isChosen(choice, properties.chosen) ? "true" : "false"
                                    }
                                    onSelect={() => properties.onPick(choice)}
                                >
                                    <CommandItemIcon>
                                        <ChoiceIcon choice={choice} />
                                    </CommandItemIcon>
                                    <CommandItemTitle xstyle={choice.value === null && styles.none}>
                                        <Highlight text={choice.title} />
                                    </CommandItemTitle>
                                    <CommandItemMeta>
                                        <ActionChoiceDigit
                                            digit={digit(choice, index())}
                                            onPick={() => properties.onPick(choice)}
                                        />
                                    </CommandItemMeta>
                                    <ActionChoiceCheck choice={choice} chosen={properties.chosen} />
                                </CommandItem>
                            )}
                        </For>
                    </CommandGroup>
                </OverlayBoundary>
            </CommandList>
        </>
    );
}

/** Render whether a choice is chosen, in a column every choice keeps while one is. */
function ActionChoiceCheck(properties: {
    /** The choice. */
    readonly choice: Choice;
    /** The values the input has, as JSON. */
    readonly chosen: readonly string[];
}): JSX.Element {
    return (
        <Show when={properties.chosen.length > 0}>
            <ChoiceCheck checked={isChosen(properties.choice, properties.chosen)} />
        </Show>
    );
}

/** Render the digit that picks a choice while the list is short, none in a long one. */
function ActionChoiceDigit(properties: {
    /** The digit that picks it, none in a long list. */
    readonly digit: number | undefined;
    /** Pick the choice. */
    readonly onPick: () => void;
}): JSX.Element {
    return (
        <Show when={properties.digit}>
            {(digit) => {
                // pick the choice as a person types its digit into the empty search
                const [element, setElement] = createSignal<HTMLElement>();
                const pick = (event: KeyboardEvent) => {
                    // read whether the digit is typed alone into an empty search
                    const isPlain = !event.metaKey && !event.ctrlKey && !event.altKey;
                    const { target } = event;
                    const isEmpty = target instanceof HTMLInputElement && target.value === "";

                    // pick the choice in place of typing
                    if (isPlain && isEmpty && event.key === String(digit())) {
                        event.preventDefault();
                        properties.onPick();
                    }
                };
                createEffect(element, (shown) => {
                    // listen on the command around it while shown
                    const listening = new AbortController();
                    const { signal } = listening;
                    const command = shown?.closest<HTMLElement>("[data-slot=command]");
                    command?.addEventListener("keydown", pick, { signal });

                    return () => listening.abort();
                });

                return (
                    <CommandShortcut
                        ref={setElement}
                        keys={String(digit())}
                        xstyle={styles.digit}
                    />
                );
            }}
        </Show>
    );
}

/** Report whether a choice's value is among those chosen, as JSON. */
function isChosen(choice: Choice, chosen: readonly string[]): boolean {
    return chosen.includes(JSON.stringify(choice.value));
}

/** Render a confirmation before an action removes for good. */
function ActionConfirm(properties: {
    /** The question. */
    readonly prompt: Prompt;
}): JSX.Element {
    // read the objects it removes
    const locale = useLocale();
    const { question, answer } = properties.prompt;
    const { action, values } = question;
    const target = action.call?.target;
    const given = target === undefined ? undefined : values[target];
    const objects = [given].flat().flatMap((each) => {
        const { data } = ObjectReference.safeParse(each);

        return data === undefined ? [] : [data];
    });
    const [only, ...others] = objects;
    const count = Math.max(objects.length, 1);

    // word the question, in the page's space if it names one
    const message = action.message("question", values, question.title);
    const lookup = Message.arguments(message).includes("space")
        ? useContext(ObjectLookupContext)
        : undefined;
    const questioned = (title?: string) =>
        locale().render(message, {
            space: title ?? locale().render(t.context("label")`this space`),
        });

    // read the method's description
    const description = action.call?.object.method(action.call.method).description;

    return (
        <AlertDialog
            open={properties.prompt.isOpen()}
            onOpenChange={(isOpen) => {
                if (!isOpen) {
                    answer(undefined);
                }
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    {/* The one object it removes, on its color */}
                    <Show when={others.length === 0 ? only : undefined}>
                        {(object) => (
                            <Loading fallback={<AlertDialogMedia />}>
                                <ActionConfirmMedia object={object()} />
                            </Loading>
                        )}
                    </Show>

                    {/* Question and what follows */}
                    <AlertDialogTitle>
                        <Show when={lookup} fallback={questioned()}>
                            {(shown) => (
                                <Errored fallback={(_error) => questioned()}>
                                    <Loading fallback={questioned()}>
                                        <ActionConfirmSpace lookup={shown()}>
                                            {questioned}
                                        </ActionConfirmSpace>
                                    </Loading>
                                </Errored>
                            )}
                        </Show>
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {locale().render(
                            description ??
                                t`${plural(count, { one: "You cannot undo this.", other: "This affects # items. You cannot undo this." })}`,
                        )}
                    </AlertDialogDescription>
                </AlertDialogHeader>

                {/* The first of several objects by name, then how many more */}
                <Show when={others.length > 0}>
                    <ul {...style.attrs(typography.text.sm, styles.removed)}>
                        <For each={objects.slice(0, LISTED_REMOVALS)}>
                            {(object) => (
                                <Loading fallback={<SkeletonText />}>
                                    <ActionConfirmObject object={object} />
                                </Loading>
                            )}
                        </For>
                        <Show when={objects.length > LISTED_REMOVALS}>
                            <li {...style.attrs(styles.rest)}>
                                {locale().render(t`and ${argument("count")} more`, {
                                    count: objects.length - LISTED_REMOVALS,
                                })}
                            </li>
                        </Show>
                    </ul>
                </Show>
                <AlertDialogFooter>
                    <AlertDialogCancel>
                        {locale().render(t.context("action")`Cancel`)}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        variant="destructive"
                        onClick={() => answer({ values: {}, again: null })}
                    >
                        {locale().render(action.title)}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

/** Render words with the title of the page's space. */
function ActionConfirmSpace(properties: {
    /** The lookup of the page, which reads its space. */
    readonly lookup: ObjectLookup;
    /** The words, by the space's title if it has one here. */
    readonly children: (space?: string) => string;
}): JSX.Element {
    // read the space the page is in
    const reference = createMemo(async () => await properties.lookup.host().space());
    const appearance = useObjectAppearance(reference);

    return <>{properties.children(appearance()?.title)}</>;
}

/** Render the icon of the one object an action removes, on its color. */
function ActionConfirmMedia(properties: {
    /** The object. */
    readonly object: ObjectReference;
}): JSX.Element {
    // leave the icon in the plate's own ink
    const appearance = useObjectAppearance(() => properties.object);
    const plain = () => {
        // wait for the object
        const shown = appearance();
        if (shown === undefined) {
            return undefined;
        }

        // drop its color
        const { color: _color, ...rest } = shown;

        return rest;
    };

    // show no plate for a type without icons
    const isShown = () => plain()?.icon !== undefined || plain()?.isPortrait === true;

    return (
        <Show when={isShown()}>
            <AlertDialogMedia color={appearance()?.color}>
                <ObjectIcon reference={properties.object} appearance={plain()} />
            </AlertDialogMedia>
        </Show>
    );
}

/** Render one of several objects an action removes. */
function ActionConfirmObject(properties: {
    /** The object. */
    readonly object: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.object);

    return (
        <li {...style.attrs(styles.removal)}>
            <ObjectIcon reference={properties.object} appearance={appearance()} />
            {appearance()?.title}
        </li>
    );
}

/** The values of an action's inputs as a form edits them, a cleared one undefined. */
type ActionValues = Record<string, JsonValue | undefined>;

/** Ask for an action's values in a form: a creation's under its title, the rest as fields. */
function ActionForm(properties: {
    /** The question. */
    readonly prompt: Prompt;
}): JSX.Element {
    // start from the values the place gives
    const locale = useLocale();
    const actions = useActions();
    const { question, answer } = properties.prompt;
    const { action } = question;
    const isCreation = action.call?.isCreation === true;
    const isRepeatable = isCreation && !action.call?.object.isAttachment;
    const inputs = inputsOf(question);
    const start = Object.fromEntries(
        inputs.map(({ name, presence, type }): [string, JsonValue | undefined] => {
            const given = question.values[name];
            const isRequired = presence === "required";

            // keep a given value
            if (given !== undefined) {
                return [name, given];
            }
            // turn a required switch off
            else if (isRequired && type.kind === "boolean") {
                return [name, false];
            }
            // take the person's time zone
            else if (isRequired && type.kind === "zone") {
                return [name, untrack(locale).timeZone];
            }
            // leave the others empty
            else {
                return [name, undefined];
            }
        }),
    );

    // answer, and ask again from the chosen properties while the person creates more
    const [isMore, setMore] = createSignal(question.isAgain);
    const texts = new Set(
        inputs.filter(({ type }) => type.kind === "text").map(({ name }) => name),
    );

    // answer with the values, keeping the properties for another one
    const finish = (given: ActionValues): void => {
        const kept = Object.entries(given).filter(
            ([name, value]) => value !== undefined && !texts.has(name),
        );
        answer({ values: given, again: isMore() ? Object.fromEntries(kept) : null });
    };

    // find the first parent of a new object, which its creation makes too
    const parent = createMemo(async () => await actions.firstParent(question, locale()));
    const parentInput = inputs.find((input) => ActionRegistry.isParent(action, input));
    let isStarted = false;
    const form = useForm<ActionValues>({
        values: () => start,
        schema: valuesOf(action, inputs, locale),
        submit: async (given) => {
            // start the empty inputs as the form would, once their objects are known
            const initial = isStarted ? {} : await question.initial;
            const found = Object.entries(initial).filter(([name]) => given[name] === undefined);
            const values = { ...given, ...Object.fromEntries(found) };

            // create nothing for a question the person closed meanwhile
            if (untrack(properties.prompt.isAnswered)) {
                return;
            }
            // answer with the values unless they miss the parent
            else if (parentInput === undefined || values[parentInput.name] !== undefined) {
                finish(values);

                return;
            }

            // wait until the first parent is known, and ask for one of the possible ones
            const first = await resolve(parent);
            if (untrack(properties.prompt.isAnswered)) {
                return;
            } else if (first === undefined) {
                const message = locale().render(t`Choose an option`);
                form.refuse({ [parentInput.name]: message });
                throw refuseInput(values, [{ message, path: [parentInput.name] }]);
            }

            // create the first parent, then answer with it
            const made = await actions.create(first.creation, question.element, first.values);
            const { reference } = present(made, "the first parent");
            finish({ ...values, [parentInput.name]: reference });
        },
        draft: createDraft(),
    });
    const values = (): JsonObject => form.values();

    // start each empty input at the object found for it
    question.initial
        .then((initial) => {
            isStarted = true;
            for (const [name, value] of Object.entries(initial)) {
                if (untrack(values)[name] === undefined) {
                    form.field(name).set(value);
                }
            }
        })
        .catch(reportError);
    const give = (name: string, value: JsonValue | undefined) => form.field(name).set(value);

    // write the command that runs the action with the values
    const command = (): Promise<string> =>
        actions.command(action, question.element, values(), locale());

    // send files where the action's objects keep them
    const type = action.call?.object;
    const files =
        type === undefined ? null : { collection: useClient({ type }).type, object: null };

    // fill a compact window to create an object or write a text
    const pageWindow = usePageWindow();
    const isText = inputs.some((input) => richTextOf(input.type) !== undefined);
    const isFilling = isText && untrack(pageWindow.size) === "compact";

    // create by a round button under a thumb in a compact window, else by a named one
    const isRound = () => isCreation && pageWindow.size() === "compact";
    const submission = (): JSX.Element => (
        <Show
            when={isRound()}
            fallback={
                <FormSubmit disabled={actions.isRefused(action)}>
                    {locale().render(action.title)}
                </FormSubmit>
            }
        >
            <FormSubmit
                isIconOnly
                shape="round"
                size="lg"
                disabled={actions.isRefused(action)}
                aria-label={locale().render(action.title)}
            >
                <Icon icon="arrow-up" />
            </FormSubmit>
        </Show>
    );

    // say the command while Option is held, and create more or cancel beside the answer
    const footer = (Footer: typeof DialogFooter, Close: typeof DialogClose): JSX.Element => (
        <>
            {/* Command */}
            <Show when={action.call !== undefined && actions.isAlternate()}>
                <CommandLine value={command} />
            </Show>

            {/* Answers */}
            <Footer xstyle={isCreation && styles.answers}>
                <Show when={!isRound()}>
                    <Show
                        when={isRepeatable}
                        fallback={
                            <Close
                                render={(attributes) => (
                                    <Button {...attributes} variant="outline" />
                                )}
                            >
                                {locale().render(t.context("action")`Cancel`)}
                            </Close>
                        }
                    >
                        <Label xstyle={styles.more}>
                            <Switch size="sm" checked={isMore()} onCheckedChange={setMore} />
                            {locale().render(t.context("label")`Create more`)}
                        </Label>
                    </Show>
                </Show>
                {submission()}
            </Footer>
        </>
    );

    // answer in a form, with the footer and close of the surface around it
    const body = (Footer: typeof DialogFooter, Close: typeof DialogClose): JSX.Element => (
        <Form form={form} xstyle={styles.form}>
            {/* Inputs, which send files where the action keeps them, and the footer */}
            <FilesContext value={files}>
                <Show
                    when={isCreation}
                    fallback={
                        <>
                            <div {...style.attrs(styles.inputs)}>
                                <ActionFields
                                    prompt={properties.prompt}
                                    parent={parent}
                                    inputs={inputs}
                                    values={values}
                                    field={(name) => form.field(name)}
                                    onValueChange={give}
                                />
                            </div>
                            {footer(Footer, Close)}
                        </>
                    }
                >
                    <ActionCreation
                        prompt={properties.prompt}
                        parent={parent}
                        inputs={inputs}
                        values={values}
                        field={(name) => form.field(name)}
                        onValueChange={give}
                    >
                        {footer(Footer, Close)}
                    </ActionCreation>
                </Show>
            </FilesContext>
        </Form>
    );

    // cancel once the surface closes
    const close = (isOpen: boolean): void => {
        if (!isOpen) {
            answer(undefined);
        }
    };

    // stand beside the control the person pressed, except a composer
    const { anchor } = question;
    if (anchor !== null && !isFilling && ActionQuestion.isBeside(question)) {
        return (
            <Popover open={properties.prompt.isOpen()} onOpenChange={close}>
                <PopoverContent anchor={anchor} align="start" xstyle={styles.anchored}>
                    <PopoverHeader>
                        <PopoverTitle>{locale().render(action.title)}</PopoverTitle>
                    </PopoverHeader>
                    {body(PopoverFooter, PopoverClose)}
                </PopoverContent>
            </Popover>
        );
    }

    return (
        <Dialog open={properties.prompt.isOpen()} onOpenChange={close}>
            <DialogContent placement={isCreation || isText ? "full" : "window"}>
                <DialogHeader>
                    <DialogTitle xstyle={isCreation && [typography.text.sm, styles.kicker]}>
                        {locale().render(action.title)}
                    </DialogTitle>
                </DialogHeader>
                {body(DialogFooter, DialogClose)}
            </DialogContent>
        </Dialog>
    );
}

/** The properties of the inputs of a form. */
interface ActionInputsProperties {
    /** The question. */
    readonly prompt: Prompt;
    /** The first parent a new object can go in, absent once the person has a possible one. */
    readonly parent: Accessor<ActionParent | undefined>;
    /** The inputs the form shows. */
    readonly inputs: readonly ActionInput[];
    /** The values given so far. */
    readonly values: Accessor<JsonObject>;
    /** Find the value of an input in the form, which tells why it is refused. */
    readonly field: (name: string) => FormField<JsonValue | undefined>;
    /** Give an input a value, none to clear it. */
    readonly onValueChange: (name: string, value: JsonValue | undefined) => void;
}

/** Render a chip's button, which shows only an icon while it has no value. */
type ChipRender = (attributes: RenderAttributes, isIcon: Accessor<boolean>) => JSX.Element;

/** Render a creation's inputs: its title as a heading, its properties as chips. */
function ActionCreation(
    properties: ActionInputsProperties & {
        /** The answers under the chips, beside them in a compact window. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    // split the inputs into the title, the text under it, the chips and the other fields
    const actions = useActions();
    const locale = useLocale();
    const pageWindow = usePageWindow();
    const { inputs, values, onValueChange } = properties;
    const { call } = properties.prompt.question.action;
    const presentation = call?.object.presentation;
    const heading =
        inputs.find(({ name }) => name === call?.title) ??
        inputs.find(({ presence, type }) => presence === "required" && type.kind === "text");
    const glyph = inputs.find(({ name }) => name === fieldOf(presentation?.icon));
    const tint = inputs.find(({ name }) => name === fieldOf(presentation?.color));
    const chips = inputs.filter(
        (input) => input !== glyph && input !== tint && CHIP_KINDS.has(input.type.kind),
    );
    const notes = inputs.filter(
        (input) => input !== heading && richTextOf(input.type) !== undefined,
    );
    const fields = inputs.filter(
        (input) =>
            input !== heading &&
            input !== glyph &&
            input !== tint &&
            !notes.includes(input) &&
            !chips.includes(input),
    );
    const isSentence = heading === undefined && notes.length === 0 && fields.length === 0;

    // order the chips as the type's properties, the others after them
    const { action } = properties.prompt.question;
    const object = action.call?.object;
    const listed = object?.properties ?? [];
    const rank = ({ name }: ActionInput) =>
        listed.includes(name) ? listed.indexOf(name) : listed.length;
    const ordered = [...fields, ...chips].toSorted((one, other) => rank(one) - rank(other));

    // take the properties people add where the creation takes their values
    const customized =
        object?.has(customizable) === true && action.inputs.some(({ name }) => name === PROPERTIES)
            ? object
            : undefined;

    // show those a card or the icon shows, those given and lists such as tags, others once picked
    const given = untrack(values);
    const [picked, setPicked] = createSignal<readonly string[]>([]);
    const isFirst = (input: ActionInput) =>
        isSentence ||
        object === undefined ||
        input.presence === "required" ||
        given[input.name] !== undefined ||
        object.card.includes(input.name) ||
        input.name === choiceOf(presentation?.icon) ||
        (input.type.kind === "object" && input.type.isSeveral);
    const others = ordered.filter((input) => !isFirst(input));
    const isLone = (input: ActionInput) =>
        customized === undefined && others.length === 1 && others.includes(input);
    const isShown = (input: ActionInput) =>
        isFirst(input) || isLone(input) || picked().includes(input.name);
    const rest = () => ordered.filter((input) => !isShown(input));
    const pick = (input: ActionInput) => {
        setPicked((names) => [...names, input.name]);
    };

    // render each chip as a button, tinted by the color given
    const chip: ChipRender = isSentence
        ? (attributes) => <Button {...attributes} variant="secondary" />
        : (attributes, isIcon) => (
              <Button
                  {...attributes}
                  variant={isIcon() ? "ghost" : "secondary"}
                  size="sm"
                  isIconOnly={isIcon()}
                  xstyle={isIcon() && styles.unset}
              />
          );
    const hue = (): Hue | undefined => {
        const value = tint === undefined ? undefined : values()[tint.name];

        return value === undefined ? undefined : Hue.parse(value);
    };

    // read why the value of an input is refused
    const problem = (input: ActionInput) => properties.field(input.name).problem();

    // read and write a text input, empty for none
    const typed = (name: string) => {
        const value = values()[name];

        return typeof value === "string" ? value : "";
    };
    const type = (name: string, value: string) =>
        onValueChange(name, value === "" ? undefined : value);

    return (
        <div data-slot="action-creation" {...style.attrs(styles.creation)}>
            {/* Title, the text under it, and other fields */}
            <div {...style.attrs(styles.inputs, styles.head)}>
                {/* Icon and title */}
                <div {...style.attrs(styles.title)}>
                    <Show when={glyph}>
                        {(input) => (
                            <ActionProblem
                                problem={
                                    problem(input()) ??
                                    (tint === undefined ? undefined : problem(tint))
                                }
                                xstyle={styles.compact}
                            >
                                <GlyphInput
                                    mixed={false}
                                    type={input().type}
                                    aria-label={input().title(locale())}
                                    required={false}
                                    disabled={false}
                                    value={values()[input().name]}
                                    onValueChange={(value) => onValueChange(input().name, value)}
                                    color={hue()}
                                    onColorChange={
                                        tint === undefined
                                            ? undefined
                                            : (value) => onValueChange(tint.name, value)
                                    }
                                />
                            </ActionProblem>
                        )}
                    </Show>
                    <Show when={heading}>
                        {(input) => (
                            <ActionProblem problem={problem(input())}>
                                <input
                                    {...style.attrs(typography.text.title, styles.heading)}
                                    type="text"
                                    aria-invalid={
                                        problem(input()) === undefined ? undefined : "true"
                                    }
                                    autofocus
                                    readonly={actions.isRefused(action)}
                                    aria-label={input().title(locale())}
                                    placeholder={input().title(locale())}
                                    value={typed(input().name)}
                                    onInput={(event) =>
                                        type(input().name, event.currentTarget.value)
                                    }
                                />
                            </ActionProblem>
                        )}
                    </Show>
                </div>

                {/* Text under the title, such as a description */}
                <For each={notes}>
                    {(input) => (
                        <Show when={richTextOf(input.type)}>
                            {(rich) => (
                                <ActionProblem problem={problem(input)}>
                                    <RichTextInput
                                        mixed={false}
                                        type={rich()}
                                        aria-label={input.title(locale())}
                                        placeholder={input.title(locale())}
                                        required={false}
                                        disabled={false}
                                        value={values()[input.name]}
                                        onValueChange={(value) => onValueChange(input.name, value)}
                                        xstyle={[typography.text.sm, styles.rich]}
                                    />
                                </ActionProblem>
                            )}
                        </Show>
                    )}
                </For>

                {/* Other fields */}
                <Show when={fields.some(isShown)}>
                    <FieldSizeContext value="sm">
                        <ActionFields
                            {...properties}
                            inputs={ordered.filter(
                                (input) => fields.includes(input) && isShown(input),
                            )}
                        />
                    </FieldSizeContext>
                </Show>
            </div>

            {/* Properties and answers */}
            <div {...style.attrs(styles.bar, pageWindow.size() === "compact" && styles.row)}>
                {/* Properties, as a sentence for a relation without a title */}
                <div
                    data-slot="action-chips"
                    {...style.attrs(
                        isSentence ? [typography.text.base, styles.sentence] : styles.chips,
                    )}
                >
                    <For each={ordered.filter((input) => chips.includes(input) && isShown(input))}>
                        {(input) => (
                            <ActionProblem problem={problem(input)} xstyle={styles.compact}>
                                <ActionChip
                                    prompt={properties.prompt}
                                    parent={properties.parent}
                                    input={input}
                                    value={values()[input.name]}
                                    values={values()}
                                    isOpen={picked().includes(input.name)}
                                    isShort={!isSentence && input.presence !== "required"}
                                    render={chip}
                                    onValueChange={(value) => onValueChange(input.name, value)}
                                />
                            </ActionProblem>
                        )}
                    </For>
                    {/* Properties people add to the type, and the inputs without a chip */}
                    <Show
                        when={customized}
                        fallback={<ActionMore inputs={rest()} render={chip} onPick={pick} />}
                    >
                        {(created) => (
                            <Loading fallback={<Loader />}>
                                <ActionCustomProperties
                                    prompt={properties.prompt}
                                    object={created()}
                                    rest={rest()}
                                    onPick={pick}
                                    value={PropertyValues.parse(values()[PROPERTIES] ?? {})}
                                    render={chip}
                                    onValueChange={(value) => onValueChange(PROPERTIES, value)}
                                />
                            </Loading>
                        )}
                    </Show>
                </div>

                {/* Answers */}
                {properties.children}
            </div>
        </div>
    );
}

/** Render an input above why its value is refused, once the person submits. */
function ActionProblem(properties: {
    /** Why the value is refused, none while it is not. */
    readonly problem: string | undefined;
    /** The styles applied after the field's. */
    readonly xstyle?: style.Styles;
    /** The input. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Field
            invalid={properties.problem !== undefined}
            xstyle={[styles.problem, properties.xstyle]}
        >
            {properties.children}
            <FieldError errors={[{ message: properties.problem }]} />
        </Field>
    );
}

/** Render the properties people add to a creation's type as chips, the others in the menu. */
function ActionCustomProperties(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The type it creates. */
    readonly object: ObjectType;
    /** The type's own inputs without a chip, listed first in the menu. */
    readonly rest: readonly ActionInput[];
    /** The values given, by property key. */
    readonly value: PropertyValues;
    /** Render a chip's button. */
    readonly render: ChipRender;
    /** Show one of the type's own inputs as a chip. */
    readonly onPick: (input: ActionInput) => void;
    /** Take the values with one changed, undefined for none. */
    readonly onValueChange: (value: PropertyValues | undefined) => void;
}): JSX.Element {
    // read an input for each active property of the type in the space
    const catalog = new LayoutCatalog(untrack(() => properties.object));
    const inputs = createMemo(() =>
        Object.entries(catalog.active()).map(([name, field]) => {
            const input = field.actionInput(Property.keyOf(name), "optional");
            const label = present(input.label, "a property's name");

            return input.labeled(label, input.icon ?? ValueType.icon(field.valueType));
        }),
    );

    // show those given at first, and those the person picks
    const given = untrack(() => properties.value);
    const [picked, setPicked] = createSignal<readonly string[]>([]);
    const isShown = ({ name }: ActionInput) => given[name] !== undefined || picked().includes(name);
    const rest = () => inputs().filter((input) => !isShown(input));
    const pick = (input: ActionInput) =>
        properties.rest.includes(input)
            ? properties.onPick(input)
            : setPicked((names) => [...names, input.name]);

    // give a property its value, or leave it out
    const give = (name: string, value: JsonValue | undefined) => {
        const { [name]: _, ...others } = properties.value;
        const next = value === undefined ? others : { ...others, [name]: value };
        properties.onValueChange(Object.keys(next).length === 0 ? undefined : next);
    };

    return (
        <>
            {/* Properties, a typed value beside its name */}
            <For each={inputs().filter(isShown)} keyed={(input) => input.name}>
                {(input) => (
                    <ActionChip
                        prompt={properties.prompt}
                        input={input()}
                        value={properties.value[input().name]}
                        values={properties.value}
                        isNamed={!input().isPicked}
                        isOpen={picked().includes(input().name)}
                        render={properties.render}
                        onValueChange={(value) => give(input().name, value)}
                    />
                )}
            </For>

            {/* The others by name */}
            <ActionMore
                inputs={[...properties.rest, ...rest()]}
                render={properties.render}
                onPick={pick}
            />
        </>
    );
}

/** Render a button with its name as a hint, none where the button shows the name itself. */
function ActionHint(properties: {
    /** The name, undefined where the button shows it. */
    readonly title: string | undefined;
    /** Render the button. */
    readonly render: Render;
}): JSX.Element {
    return (
        <Tooltip>
            <TooltipTrigger render={properties.render} />
            <Show when={properties.title}>
                {(title) => <TooltipContent>{title()}</TooltipContent>}
            </Show>
        </Tooltip>
    );
}

/** Render the menu of a creation's inputs without a chip, nothing for none. */
function ActionMore(properties: {
    /** The inputs without a chip. */
    readonly inputs: readonly ActionInput[];
    /** Render the menu's button. */
    readonly render: ChipRender;
    /** Show an input as a chip. */
    readonly onPick: (input: ActionInput) => void;
}): JSX.Element {
    const locale = useLocale();
    const title = () => locale().render(t.context("action")`More`);

    return (
        <Show when={properties.inputs.length > 0}>
            <DropdownMenu>
                <ActionHint
                    title={title()}
                    render={(hint) => (
                        <DropdownMenuTrigger
                            {...hint}
                            render={(attributes) => properties.render(attributes, () => true)}
                            aria-label={title()}
                        >
                            <Icon icon="ellipsis" />
                        </DropdownMenuTrigger>
                    )}
                />
                <DropdownMenuContent align="start">
                    <For each={properties.inputs} keyed={(input) => input.name}>
                        {(input) => (
                            <DropdownMenuItem onSelect={() => properties.onPick(input())}>
                                <DropdownMenuMedia>
                                    <Icon icon={input().icon ?? ValueType.icon(input().type)} />
                                </DropdownMenuMedia>
                                {input().title(locale())}
                            </DropdownMenuItem>
                        )}
                    </For>
                </DropdownMenuContent>
            </DropdownMenu>
        </Show>
    );
}

/** Render inputs as a group of fields. */
function ActionFields(properties: ActionInputsProperties): JSX.Element {
    return (
        <FieldGroup xstyle={useFieldSize() === "default" && styles.fields}>
            <For each={properties.inputs}>
                {(input) => (
                    <Show
                        when={input.type.kind === "fields"}
                        fallback={<ActionField {...properties} input={input} />}
                    >
                        {/* Values of two objects, one kept of each */}
                        <ActionProblem problem={properties.field(input.name).problem()}>
                            <ActionDifferenceInput
                                question={properties.prompt.question}
                                input={input}
                                values={{
                                    ...properties.prompt.question.values,
                                    ...properties.values(),
                                }}
                                onValueChange={(value) =>
                                    properties.onValueChange(input.name, value)
                                }
                            />
                        </ActionProblem>
                    </Show>
                )}
            </For>
        </FieldGroup>
    );
}

/** Read an input of a prompt with the state its values start a new object in as its default. */
function startingInput(
    prompt: Prompt,
    input: ActionInput,
    values: JsonObject,
    context: () => ActionContext,
): ActionInput {
    // leave an input of no state, or of one that always starts in its initial state
    const { call } = prompt.question.action;
    const starts = call?.object.fields[input.name]?.machine?.starts;

    return call === undefined || starts === undefined
        ? input
        : call.starting(input, values, context());
}

/** Render one labelled input of a form. */
function ActionField(
    properties: ActionInputsProperties & {
        /** The input. */
        readonly input: ActionInput;
    },
): JSX.Element {
    // read what the field starts from
    const input = untrack(() => properties.input);
    const context = useActionContext();
    const actions = useActions();

    return (
        <ActionInputField
            readonly={actions.isRefused(properties.prompt.question.action)}
            input={startingInput(properties.prompt, input, properties.values(), context)}
            value={properties.values()[input.name]}
            field={properties.field(input.name)}
            onValueChange={(value) => properties.onValueChange(input.name, value)}
        >
            {(field) => (
                <Show
                    when={input.type.kind === "object" || input.type.kind === "person"}
                    fallback={
                        <ActionValueInput prompt={properties.prompt} input={input} field={field} />
                    }
                >
                    {/* An object or a person, picked from those its menu lists once open */}
                    <ActionObjectInput
                        prompt={properties.prompt}
                        parent={properties.parent}
                        input={input}
                        values={properties.values()}
                        field={field}
                    />
                </Show>
            )}
        </ActionInputField>
    );
}

/** Render a form's input of a value, on its type's choices until its handler's are read. */
function ActionValueInput(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The input it sets. */
    readonly input: ActionInput;
    /** The value, and where changes go, as its field gives them. */
    readonly field: InputProperties<JsonValue | undefined>;
}): JSX.Element {
    // take the values its handler lists over those of its type
    const actions = useActions();
    const input = untrack(() => properties.input);
    const { action, element } = untrack(() => properties.prompt.question);
    const handled = () => {
        const choices = actions.handled(action, input, element);

        return choices.length > 0 ? choices : undefined;
    };

    return (
        <AsyncBoundary
            fallback={<ValueInput {...properties.field} type={input.type} />}
            ungranted="show"
        >
            <ValueInput {...properties.field} type={input.type} choices={handled()} />
        </AsyncBoundary>
    );
}

/** Render a form's object input as a button that opens its picker, labelled by its field. */
function ActionObjectInput(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The first parent a new object can go in, absent once the person has a possible one. */
    readonly parent: Accessor<ActionParent | undefined>;
    /** The input it sets. */
    readonly input: ActionInput;
    /** The values every input has. */
    readonly values: JsonObject;
    /** The value, and where changes go, as its field gives them. */
    readonly field: InputProperties<JsonValue | undefined>;
}): JSX.Element {
    // name the button by the field's label, then by the objects it shows once it has some
    const fieldState = present(useFieldState(), "the field of an object input");
    const linked = fieldState.attributes();
    const button: ChipRender = (attributes) => (
        <Button
            {...attributes}
            aria-labelledby={
                properties.field.value === undefined
                    ? fieldState.labelId
                    : `${fieldState.labelId} ${present(attributes.id, "the picker's id")}`
            }
            aria-describedby={linked["aria-describedby"]}
            aria-invalid={linked["aria-invalid"]}
            disabled={properties.field.disabled}
            variant="outline"
            xstyle={styles.picked}
        />
    );

    return (
        <ActionChip
            prompt={properties.prompt}
            parent={properties.parent}
            input={properties.input}
            value={properties.field.value}
            values={properties.values}
            render={button}
            onValueChange={properties.field.onValueChange}
        />
    );
}

/** Render one property of a creation as a chip: its value, else its name, set from a list. */
function ActionChip(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The first parent a new object can go in, none for a property people add. */
    readonly parent?: Accessor<ActionParent | undefined>;
    /** The input the chip sets. */
    readonly input: ActionInput;
    /** The value given, none for its default. */
    readonly value: JsonValue | undefined;
    /** The values every input has. */
    readonly values: JsonObject;
    /** Whether it shows its name before its value too, false by default. */
    readonly isNamed?: boolean;
    /** Whether it opens at once, closed by default. */
    readonly isOpen?: boolean;
    /** Whether it shows only its icon while it has no value, its name by default. */
    readonly isShort?: boolean;
    /** Render its button. */
    readonly render: ChipRender;
    /** Take a value the person sets, undefined to clear it. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // show the value or its default as its choice, listed or titled by the input, else its name
    const locale = useLocale();
    const input = untrack(() => properties.input);
    const isObject = input.type.kind === "object" || input.type.kind === "person";
    const actions = useActions();
    const { action, element } = untrack(() => properties.prompt.question);
    const isParent = ActionRegistry.isParent(action, input);
    const [isOpen, setOpen] = createSignal(untrack(() => properties.isOpen === true));
    const context = useActionContext();
    const starting = () => startingInput(properties.prompt, input, properties.values, context);
    const shown = () => properties.value ?? starting().default;
    const chosen = createMemo(() => {
        // show the first parent it creates
        const value = shown();
        const parent = value === undefined && isParent ? properties.parent?.() : undefined;
        if (parent !== undefined) {
            const { creation } = parent;

            return {
                value: null,
                title: locale().render(creation.title),
                icon: creation.icon === undefined ? undefined : { icon: creation.icon },
            };
        }
        // leave an empty value and an object as they are
        else if (value === undefined || isObject) {
            return undefined;
        }
        // show the value as its handler lists it
        else {
            const handled = actions.handled(action, input, element);

            return actions.choice(action, input, value, handled, locale(), context().moment);
        }
    });

    // name the chip by its input, or show only its icon with the name as a hint
    const isIcon = () =>
        properties.isShort === true && input.icon !== undefined && shown() === undefined;
    const name = () => (
        <span {...style.attrs(styles.empty)}>
            <Show when={input.icon}>{(drawn) => <Icon icon={drawn()} />}</Show>
            <Show when={!isIcon()}>{input.title(locale())}</Show>
        </span>
    );
    const failure = () => (
        <>
            <Icon icon="triangle-exclamation-point" />
            {input.title(locale())}
        </>
    );
    const button = (attributes: RenderAttributes) => properties.render(attributes, isIcon);
    const label = () => (isIcon() ? input.title(locale()) : undefined);

    // list the values it has, and put a picked one in or take it out
    const isSeveral = input.type.kind === "object" && input.type.isSeveral;
    const given = (): readonly JsonValue[] =>
        properties.value === undefined ? [] : [properties.value].flat();
    const marked = (): readonly JsonValue[] => {
        // mark the default too, where the input takes one value
        const value = shown();

        return isSeveral || value === undefined ? given() : [value];
    };
    const toggled = (value: JsonValue): JsonValue | undefined => {
        // compare the values as JSON
        const key = JSON.stringify(value);
        const others = given().filter((each) => JSON.stringify(each) !== key);
        const next = others.length < given().length ? others : [...given(), value];

        return next.length === 0 ? undefined : [...next];
    };

    // take a picked or cleared value and close
    const pick = (value: JsonValue | undefined) => {
        properties.onValueChange(value);
        setOpen(false);
    };

    // show the objects it has, its value as a choice, else its name
    const content = () => (
        <Show
            when={isObject ? referencesOf(shown()) : undefined}
            fallback={
                <AsyncBoundary fallback={name()} failure={failure} ungranted="show">
                    <Show when={chosen()} fallback={name()}>
                        {(choice) => (
                            <>
                                <Show when={properties.isNamed}>
                                    <span {...style.attrs(styles.name)}>
                                        {input.title(locale())}
                                    </span>
                                </Show>
                                <ChoiceIcon choice={choice()} />
                                {choice().title}
                            </>
                        )}
                    </Show>
                </AsyncBoundary>
            }
        >
            {(references) => (
                <Loading fallback={name()}>
                    <ActionChipObjects references={references()} />
                </Loading>
            )}
        </Show>
    );

    return (
        <Show
            when={actions.isListed(action, input, element)}
            fallback={
                // type the value in a popover
                <Popover open={isOpen()} onOpenChange={setOpen}>
                    <ActionHint
                        title={label()}
                        render={(hint) => (
                            <PopoverTrigger {...hint} render={button} aria-label={label()}>
                                {content()}
                            </PopoverTrigger>
                        )}
                    />
                    <PopoverContent
                        align="start"
                        width={STRUCTURED_KINDS.has(input.type.kind) ? "wide" : "fixed"}
                        aria-label={input.title(locale())}
                        xstyle={!STRUCTURED_KINDS.has(input.type.kind) && styles.beside}
                    >
                        <Show
                            when={isCalendarType(input.type) ? input.type : undefined}
                            fallback={
                                <Show
                                    when={STRUCTURED_KINDS.has(input.type.kind)}
                                    fallback={
                                        <ValueInput
                                            mixed={false}
                                            type={input.type}
                                            aria-label={input.title(locale())}
                                            disabled={false}
                                            value={properties.value}
                                            onValueChange={properties.onValueChange}
                                        />
                                    }
                                >
                                    {/* Fields of its own, as a panel sets them */}
                                    <FieldSizeContext value="sm">
                                        <ActionInputField
                                            readonly={actions.isRefused(action)}
                                            input={input}
                                            layout="fieldset"
                                            value={properties.value}
                                            onValueChange={properties.onValueChange}
                                        >
                                            {(field) => <ValueInput {...field} type={input.type} />}
                                        </ActionInputField>
                                    </FieldSizeContext>
                                </Show>
                            }
                        >
                            {(type) => (
                                <ValueCalendar
                                    type={type()}
                                    aria-label={input.title(locale())}
                                    value={properties.value}
                                    onValueChange={properties.onValueChange}
                                    onPick={pick}
                                />
                            )}
                        </Show>
                    </PopoverContent>
                </Popover>
            }
        >
            {/* Pick the value in a menu */}
            <MenuAutocomplete filter={null}>
                <DropdownMenu open={isOpen()} onOpenChange={setOpen}>
                    <ActionHint
                        title={label()}
                        render={(hint) => (
                            <DropdownMenuTrigger {...hint} render={button} aria-label={label()}>
                                {content()}
                            </DropdownMenuTrigger>
                        )}
                    />
                    <DropdownMenuContent align="start" aria-label={input.title(locale())}>
                        <ActionMenuPick
                            prompt={properties.prompt}
                            input={input}
                            given={properties.values}
                            values={marked()}
                            isRepeated={isSeveral}
                            onPick={(value) =>
                                properties.onValueChange(isSeveral ? toggled(value) : value)
                            }
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            </MenuAutocomplete>
        </Show>
    );
}

/** Render an input's search and choices in the menu around. */
function ActionMenuPick(properties: {
    /** The question. */
    readonly prompt: Prompt;
    /** The input to pick. */
    readonly input: ActionInput;
    /** The values the inputs have, which narrow its objects. */
    readonly given: JsonObject;
    /** The values the input has. */
    readonly values: readonly JsonValue[];
    /** Whether a person picks several in a row, the menu staying open. */
    readonly isRepeated: boolean;
    /** Take the value a person picks. */
    readonly onPick: (value: JsonValue) => void;
}): JSX.Element {
    // search the input's choices by the menu's text, again after a creation
    const actions = useActions();
    const locale = useLocale();
    const { action, element } = properties.prompt.question;
    const input = untrack(() => properties.input);
    const [created, setCreated] = createSignal(0, { ownedWrite: true });
    const found = useMenuInput(
        (typed) => {
            created();

            return actions.choices(action, input, element, properties.given, typed, locale());
        },
        () => properties.values,
    );

    // create an object of the input's one type by its title
    const creating = createMemo(() => actions.creation(action, input, element, properties.given));
    const create = async (creation: Action, title: string): Promise<JsonValue | undefined> => {
        // create it with any text as its title
        try {
            const made = await actions.create(creation, element, creation.titleValues(title));
            setCreated((count) => count + 1);

            return made?.reference;
        } catch (error) {
            actions.fail(ActionRegistry.change(creation, {}, null), error);

            return undefined;
        }
    };
    const pick = () => (
        <MenuPick
            title={input.title(locale())}
            input={found}
            isRepeated={properties.isRepeated}
            run={properties.onPick}
            preview={() => undefined}
        />
    );

    return (
        <Show when={creating()} fallback={pick()}>
            {(creation) => (
                <MenuChoiceCreate
                    title={locale().render(creation().title)}
                    onCreate={(title) => create(creation(), title)}
                >
                    {pick()}
                </MenuChoiceCreate>
            )}
        </Show>
    );
}

/** Render the objects a chip has: the first ones' faces, and how many more there are. */
function ActionChipObjects(properties: {
    /** The objects. */
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    // show the first few, and count the rest
    const locale = useLocale();
    const more = () => properties.references.length - CHIP_OBJECTS;

    return (
        <>
            <For each={properties.references.slice(0, CHIP_OBJECTS)} keyed={(each) => each.id}>
                {(reference) => <ActionChipObject reference={reference()} />}
            </For>
            <Show when={more() > 0}>
                <span {...style.attrs(styles.count)}>+{locale().number(more())}</span>
            </Show>
        </>
    );
}

/** Render an object's icon and title in a chip. */
function ActionChipObject(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.reference);

    return (
        <Show when={appearance()}>
            {(shown) => (
                <>
                    <ObjectIcon reference={properties.reference} appearance={shown()} />
                    {shown().title}
                </>
            )}
        </Show>
    );
}

/** Read the type of a text stored as spans, none for another type. */
function richTextOf(type: ActionType): RichTextType | undefined {
    return type.kind === "text" && type.form === "spans" ? type : undefined;
}

/** Report whether each choice gets a digit: a short list, without titles to search by a digit. */
function isShort(choices: readonly Choice[]): boolean {
    return choices.length <= NUMBERED && choices.every((choice) => !/\d/u.test(choice.title));
}

/** List the inputs a question shows: a creation's required and presented ones, else those asked. */
function inputsOf(question: ActionQuestion): readonly ActionInput[] {
    // ask a non-creation for what is left
    const { call } = question.action;
    if (call?.isCreation !== true) {
        return question.asked;
    }

    // ask a creation for its own inputs and the fields it shows
    const { presentation, properties, fields } = call.object;
    const glyph = fieldOf(presentation.icon);
    const declared = call.object.method(call.method).fields;
    const shown = new Set(
        declared ?? [presentation.title, presentation.subtitle, glyph, ...properties],
    );
    const isShown = (input: ActionInput) =>
        !(input.name in fields) || input.presence === "required" || shown.has(input.name);

    return question.action.inputs.filter(
        (each) => each.name === glyph || (each.isAsked && isShown(each)),
    );
}

/** Read the field a presentation's icon or color is stored in, none for a fixed one. */
function fieldOf(piece: Presentation["icon"] | Presentation["color"]): string | undefined {
    return piece !== undefined && "field" in piece ? piece.field : undefined;
}

/** Refuse values that miss a required one, or have one its input does not take. */
function valuesOf(
    action: Action,
    inputs: readonly ActionInput[],
    locale: Accessor<Localization>,
): schema.Schema {
    return ACTION_VALUES.superRefine((values, context) => {
        for (const input of inputs) {
            // leave an empty optional value, a missing parent and one the input takes
            const value = values[input.name];
            const isEmptyTaken =
                input.presence !== "required" || ActionRegistry.isParent(action, input);
            const isTaken = value === undefined ? isEmptyTaken : input.accepts(value);
            if (!isTaken) {
                // ask to choose a value a list offers, and to enter another
                const isPicked = value === undefined && input.isPicked;
                context.addIssue({
                    code: "custom",
                    path: [input.name],
                    ...(isPicked ? { message: locale().render(t`Choose an option`) } : {}),
                });
            }
        }
    });
}

/** Read the field whose choice a presentation's icon shows, such as a task's status. */
function choiceOf(piece: Presentation["icon"]): string | undefined {
    return piece !== undefined && "choice" in piece ? piece.choice : undefined;
}

/** Read the objects an object input's value refers to, one or several, none without a value. */
function referencesOf(
    value: JsonValue | undefined,
): readonly [ObjectReference, ...ObjectReference[]] | undefined {
    // read one reference as a list of one, refusing a value of anything else
    const listed = value === undefined || value === null ? [] : [value].flat();
    const [first, ...rest] = schema.array(ObjectReference).parse(listed);

    return first === undefined ? undefined : [first, ...rest];
}

/** Title a search by the value a creation asks for, else by the action. */
function searchTitle(prompt: Prompt, input: ActionInput, localization: Localization): string {
    const { action } = prompt.question;

    return action.call?.isCreation === true
        ? input.title(localization)
        : localization.render(action.title);
}
