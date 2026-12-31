import { Contact, principal } from "@destack/access";
import { Mailbox } from "@destack/email/mime";
import { argument, t } from "@destack/locale";
import type { Choice } from "@destack/object";
import * as style from "@destack/style";
import { Subject } from "@destack/sync";
import { icons } from "../icon/icons.stylex.ts";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createDeferred,
    createMemo,
    flush,
    For,
    type JSX,
    Show,
    untrack,
    useContext,
    useLocale,
    usePrincipals,
} from "@destack/view";
import { ObjectAvatar, SubjectTitle } from "../avatar/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Combobox,
    ComboboxChip,
    ComboboxChipRemove,
    ComboboxContent,
    ComboboxCreate,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxItems,
    useCombobox,
} from "../combobox/index.ts";
import type { InputProperties } from "../input/index.ts";

/** What separates several people in a text. */
const DELIMITER = /[,;]/u;

/** A quoted name, which can contain a delimiter. */
const QUOTED = /"(?:[^"\\]|\\.)*"/gu;

/** The styles of a field of people. */
const styles = style.create({
    field: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
    },
    chip: {
        gap: space[1],
        maxWidth: "100%",
    },
    // size the avatar by the icons, as the letter needs more room than the words
    face: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
    },
    words: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // give the names room below a short input
    content: {
        minWidth: `min(calc(${size[3]} * 8), 90vw)`,
    },
    name: {
        flexShrink: 0,
        maxWidth: "60%",
    },
    address: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
});

/** A person, an agent or a group, with the name as somebody wrote it. */
export interface NamedSubject {
    /** Who it is. */
    readonly subject: Subject;
    /** The name, empty without one. */
    readonly name: string;
}

/** The properties of a field of people. */
export interface SubjectFieldProperties {
    /** The people chosen. */
    readonly value: readonly NamedSubject[];
    /** Handle the person choosing other people. */
    readonly onValueChange: (value: readonly NamedSubject[]) => void;
    /** The people the app suggests beside those of the space, none by default. */
    readonly options?: readonly NamedSubject[];
    /** Whether it suggests somebody of the space, everybody by default. */
    readonly isOffered?: (subject: Subject) => boolean;
    /** Handle what a person types, such as to find further people. */
    readonly onInputValueChange?: (text: string) => void;
    /** When it adds a typed address: once confirmed by Enter, or at a comma and on leaving too. */
    readonly submitMode?: "confirm" | "immediate";
    /** The styles applied after its own. */
    readonly xstyle?: style.Styles;
    /** The chips, the input and the suggestions. */
    readonly children: JSX.Element;
}

/** Somebody the field suggests. */
interface Suggestion extends NamedSubject {
    /** The choice of the space it comes from, absent for one the app suggests. */
    readonly choice?: Choice;
}

/** The people of a field and its suggestions. */
interface SubjectFieldState {
    /** The people chosen. */
    readonly value: () => readonly NamedSubject[];
    /** The suggestions, without those chosen. */
    readonly suggestions: () => readonly Suggestion[];
    /** Whether the people of the space are read. */
    readonly status: () => "pending" | "complete";
    /** Add the people of a text, reporting whether it had only valid addresses. */
    readonly add: (text: string) => boolean;
    /** When it adds a typed address. */
    readonly submitMode: () => "confirm" | "immediate";
}

/** The state of the nearest field. */
const SubjectFieldContext = createContext<SubjectFieldState | null>(null);

/** Read the nearest field, refusing an element outside one. */
function useSubjectField(): SubjectFieldState {
    const field = useContext(SubjectFieldContext);
    if (field === null) {
        throw new TypeError("subject field elements need a subject field around them");
    }

    return field;
}

/** Choose people of the space, people the app suggests, or anybody by an email address. */
export function SubjectField(properties: SubjectFieldProperties): JSX.Element {
    // read the people of the space beside the field
    const principals = createDeferred(usePrincipals(), { loadingValue: undefined });

    // list the app's people first, then those of the space, each once
    const keys = () => properties.value.map(({ subject }) => Subject.key(subject));
    const suggestions = createMemo((): readonly Suggestion[] => {
        // join both lists
        const all = [
            ...(properties.options ?? []),
            ...(principals() ?? []).map((choice) => ({
                subject: Subject.parse(choice.value),
                name: choice.title,
                choice,
            })),
        ];

        // skip those chosen or listed before
        const offered = all.filter(({ subject }) => properties.isOffered?.(subject) !== false);
        const chosen = new Set(keys());
        const known = new Map<string, Suggestion>();
        for (const each of offered) {
            const key = Subject.key(each.subject);
            if (!chosen.has(key) && !known.has(key)) {
                known.set(key, each);
            }
        }

        return [...known.values()];
    });

    // write the chosen people of the combobox's values, a typed text among them
    const change = (next: readonly string[]): void => {
        const known = new Map(
            [...untrack(suggestions), ...properties.value].map(({ subject, name }) => [
                Subject.key(subject),
                { subject, name },
            ]),
        );
        properties.onValueChange(next.flatMap((key) => known.get(key) ?? peopleOf(key) ?? []));
    };

    // add the people of a typed or pasted text
    const add = (text: string): boolean => {
        // skip those chosen before
        const added = peopleOf(text);
        const known = new Set(keys());
        const others = added?.filter(({ subject }) => !known.has(Subject.key(subject))) ?? [];
        if (others.length > 0) {
            properties.onValueChange([...properties.value, ...others]);
        }

        return added !== undefined;
    };

    return (
        <SubjectFieldContext
            value={{
                value: () => properties.value,
                suggestions,
                status: () => (principals() === undefined ? "pending" : "complete"),
                add,
                submitMode: () => properties.submitMode ?? "confirm",
            }}
        >
            <Combobox
                multiple
                closeOnSelect
                value={keys()}
                onValueChange={change}
                onInputValueChange={(text) => properties.onInputValueChange?.(text)}
                isCreatable={(text) => peopleOf(text) !== undefined}
            >
                <div data-slot="subject-field" {...style.attrs(styles.field, properties.xstyle)}>
                    {properties.children}
                </div>
            </Combobox>
        </SubjectFieldContext>
    );
}

/** Render the chosen people as chips, each with the address in its tooltip. */
export function SubjectFieldList(): JSX.Element {
    const field = useSubjectField();

    return (
        <For each={field.value()} keyed={({ subject }) => Subject.key(subject)}>
            {(each) => (
                <ComboboxChip
                    value={untrack(() => Subject.key(each().subject))}
                    title={addressOf(each().subject)}
                    xstyle={styles.chip}
                >
                    <SubjectFace {...each()} />
                    <span {...style.attrs(styles.words)}>
                        <SubjectName {...each()} />
                    </span>
                    <ComboboxChipRemove />
                </ComboboxChip>
            )}
        </For>
    );
}

/** The properties of the input of a field of people. */
export type SubjectFieldInputProperties = Pick<
    InputProperties,
    "aria-label" | "placeholder" | "autofocus"
> & {
    /** The styles applied after its own, such as for an input without a frame. */
    readonly xstyle?: style.Styles;
};

/** Render the input, which searches the suggestions and adds addresses. */
export function SubjectFieldInput(properties: SubjectFieldInputProperties): JSX.Element {
    // add the people of a text, then clear the input and close the suggestions
    const field = useSubjectField();
    const combobox = useCombobox();
    const submit = (text: string): void => {
        const isImmediate = field.submitMode() === "immediate" && text.trim() !== "";
        if (isImmediate && field.add(text)) {
            combobox.autocomplete.type("");
            combobox.open(false);
        }
    };

    return (
        <ComboboxInput
            aria-label={properties["aria-label"]}
            placeholder={properties.placeholder}
            autofocus={properties.autofocus}
            xstyle={properties.xstyle}
            onInput={({ currentTarget }) => {
                // show the text before clearing it
                if (DELIMITER.test(currentTarget.value)) {
                    flush();
                    submit(currentTarget.value);
                }
            }}
            onBlur={({ currentTarget }) => submit(currentTarget.value)}
        />
    );
}

/** Render the suggestions, then the typed address. */
export function SubjectFieldContent(properties: {
    /** The words that add a typed address, "Add" by default. */
    readonly create?: (address: string) => JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const field = useSubjectField();

    return (
        <ComboboxContent xstyle={styles.content}>
            <ComboboxEmpty status={field.status()}>
                {locale().render(t.context("title")`Enter a person or an email`)}
            </ComboboxEmpty>
            <ComboboxCreate>
                {(typed) =>
                    properties.create?.(typed) ??
                    locale().render(t.context("action")`Add ${argument("email")}`, {
                        email: typed,
                    })
                }
            </ComboboxCreate>
            <ComboboxItems
                items={field.suggestions()}
                itemValue={({ subject }) => Subject.key(subject)}
                itemText={({ subject, name }) => (name === "" ? (addressOf(subject) ?? "") : name)}
                itemKeywords={({ subject }) => [addressOf(subject) ?? ""]}
            >
                {(each) => (
                    <ComboboxItem value={Subject.key(each.subject)} textValue={each.name}>
                        <Show when={each.choice} fallback={<SubjectFace {...each} />}>
                            {(choice) => <ChoiceIcon choice={choice()} />}
                        </Show>
                        <span {...style.attrs(styles.words, styles.name)}>
                            <SubjectName {...each} />
                        </span>
                        <Show when={each.name === "" ? undefined : addressOf(each.subject)}>
                            {(address) => (
                                <span {...style.attrs(styles.words, styles.address)}>
                                    {address()}
                                </span>
                            )}
                        </Show>
                    </ComboboxItem>
                )}
            </ComboboxItems>
        </ComboboxContent>
    );
}

/** Render the avatar of a chosen or suggested person. */
function SubjectFace(properties: NamedSubject): JSX.Element {
    return (
        <span {...style.attrs(styles.face)}>
            <ObjectAvatar
                reference={Subject.object(properties.subject)}
                name={properties.name}
                size="xs"
            />
        </span>
    );
}

/** Render who somebody is: the name, else the address, else the title. */
function SubjectName(properties: NamedSubject): JSX.Element {
    return (
        <Show
            when={properties.name === "" ? addressOf(properties.subject) : properties.name}
            fallback={<SubjectTitle subject={properties.subject} />}
        >
            {(name) => <>{name()}</>}
        </Show>
    );
}

/** Read the email address of a contact, absent for anybody else. */
function addressOf(subject: Subject): string | undefined {
    return principal.contact.is(subject) ? Contact.read(subject.id).address : undefined;
}

/** Read the people of a text, undefined where one of them has no valid address. */
function peopleOf(text: string): readonly NamedSubject[] | undefined {
    // read the valid addresses
    const people = Mailbox.list(text).flatMap(({ address, name = "" }) => {
        const contact = Contact.safeParse({ medium: "email", address: address.toLowerCase() }).data;

        return contact === undefined ? [] : [{ subject: Contact.subject(contact), name }];
    });

    // count the entries, with a quoted name as one
    const entries = text.replaceAll(QUOTED, "").split(DELIMITER);
    const count = entries.filter((entry) => entry.trim() !== "").length;

    return count > 0 && people.length === count ? people : undefined;
}
