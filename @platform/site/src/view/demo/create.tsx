import { type Message, t } from "@destack/locale";
import { PlainDate, PlainTime } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, size, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Calendar } from "@destack/ui/calendar";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { Label } from "@destack/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { Switch } from "@destack/ui/switch";
import { createSignal, For, type JSX, onSettled, Show, untrack, useLocale } from "@destack/view";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import {
    type CreatedType,
    type Email,
    type Event,
    type Page,
    type SpaceObject,
    TASK_ORDER,
    TASK_STATES,
    type TaskState,
} from "./object";
import { ContactFace, iconOf, StateIcon } from "./part";
import { windows } from "./window.stylex";

/** The time a new event starts at. */
const START = PlainTime.parse("11:00");

/** The time a new event ends at. */
const END = PlainTime.parse("12:00");

/** The emoji every new page starts with. */
const EMOJI = "✨";

/** How each type is created: the dialog's title, its button and the text of its empty fields. */
const CREATIONS: Readonly<
    Record<
        CreatedType,
        { readonly title: Message; readonly submit: Message; readonly note: Message }
    >
> = {
    task: {
        title: t.context("title")`New task`,
        submit: t.context("action")`Create task`,
        note: t.context("label")`Description`,
    },
    page: {
        title: t.context("title")`New page`,
        submit: t.context("action")`Create page`,
        note: t.context("label")`Start writing`,
    },
    event: {
        title: t.context("title")`New event`,
        submit: t.context("action")`Create event`,
        note: t.context("label")`Notes`,
    },
    email: {
        title: t.context("title")`New email`,
        submit: t.context("action")`Send`,
        note: t`Write a message`,
    },
};

/** What the reader gave a new object so far. */
type Draft = {
    /** The title. */
    readonly title: string;
    /** The text under the title. */
    readonly note: string;
    /** A task's state. */
    readonly state: TaskState;
    /** The identifier of a task's assignee. */
    readonly assignee: string;
    /** The identifier of who an email goes to. */
    readonly receiver: string;
    /** The day of a task or an event. */
    readonly day: PlainDate;
    /** The identifiers of the objects to link. */
    readonly links: readonly string[];
};

/** Draw the dialog that creates an object while one is being created. */
export function Create() {
    const demo = useDemo();

    return (
        <Show when={demo().creating()} keyed>
            {(type) => <CreateDialog type={type} />}
        </Show>
    );
}

/** Draw the dialog of a type: its title and text, its properties as chips, then its answers. */
function CreateDialog(properties: { readonly type: CreatedType }) {
    // start empty
    const demo = useDemo();
    const locale = useLocale();
    const empty = (): Draft => ({
        title: "",
        note: "",
        state: "todo",
        assignee: "florian",
        receiver: "claude",
        day: demo().story.date(1),
        links: [],
    });
    const [draft, setDraft] = createSignal<Draft>(untrack(empty));
    const edit = (fields: Partial<Draft>) => setDraft((all) => ({ ...all, ...fields }));
    const creation = () => CREATIONS[properties.type];

    // focus the title the reader opened, without scrolling the page
    let title: HTMLTextAreaElement | undefined;
    onSettled(() => title?.focus({ preventScroll: true }));

    // create the object, then open it or start over
    const [isMore, setMore] = createSignal(false);
    const submit = () => {
        // wait for a title
        const { space: store } = demo();
        const { links } = draft();
        if (draft().title.trim() === "") {
            title?.focus();

            return;
        }

        // add and link it
        const created = add();
        for (const link of links) {
            store.link(created.id, link);
        }
        store.log(
            created.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );

        // go on
        if (isMore()) {
            setDraft(empty());
            title?.focus();
        } else {
            demo().open(created);
        }
    };

    /** Add the object the draft describes to the space. */
    const add = (): SpaceObject => {
        const { space: store, story } = demo();
        const given = draft();
        switch (properties.type) {
            case "task": {
                return store.plan({
                    title: given.title,
                    state: given.state,
                    assignee: given.assignee,
                    due: given.day,
                    body: bufferOf(given.note),
                });
            }
            case "page": {
                const page: Page = {
                    type: "page",
                    id: store.newId(),
                    emoji: EMOJI,
                    parent: null,
                    title: given.title,
                    body: bufferOf(given.note),
                };
                store.pages.add(page);

                return page;
            }
            case "email": {
                const email: Email = {
                    type: "email",
                    body: bufferOf(""),
                    id: store.newId(),
                    title: given.title,
                    sender: store.contacts.find(given.receiver)?.title ?? given.receiver,
                    letters: [{ sender: "Florian", at: story.now, text: given.note }],
                    topic: null,
                    summary: "",
                    at: story.now,
                    isUnread: false,
                    mailbox: "sent",
                };
                store.emails.add(email, "first");

                return email;
            }
            case "event": {
                const event: Event = {
                    type: "event",
                    body: bufferOf(given.note),
                    id: store.newId(),
                    title: given.title,
                    color: "orange",
                    calendar: "destack",
                    span: { start: story.on(given.day, START), end: story.on(given.day, END) },
                };
                store.events.add(event);

                return event;
            }
        }
    };

    return (
        <div
            onPointerDown={(event) => {
                if (event.target === event.currentTarget) {
                    demo().closeCreation();
                }
            }}
            onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    demo().closeCreation();
                }
            }}
            {...style.attrs(styles.scrim)}
        >
            <form
                data-note="create"
                aria-label={locale().render(creation().title)}
                onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                }}
                {...style.attrs(text.sm, styles.dialog)}
            >
                {/* Header */}
                <div {...style.attrs(styles.header)}>
                    {locale().render(creation().title)}
                    <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("action")`Close`)}
                        onClick={() => demo().closeCreation()}
                    >
                        <Icon icon="x" />
                    </Button>
                </div>

                {/* Title and text */}
                <div data-note="subject" {...style.attrs(styles.head)}>
                    <textarea
                        rows={1}
                        ref={(element: HTMLTextAreaElement) => {
                            title = element;
                        }}
                        value={draft().title}
                        aria-label={locale().render(t.context("label")`Title`)}
                        placeholder={locale().render(t.context("label")`Title`)}
                        onInput={(event) =>
                            edit({ title: event.currentTarget.value.replaceAll("\n", " ") })
                        }
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.isComposing) {
                                event.preventDefault();
                                event.currentTarget.form?.requestSubmit();
                            }
                        }}
                        {...style.attrs(text.title, styles.bare, styles.title)}
                    />
                    <textarea
                        value={draft().note}
                        rows={2}
                        aria-label={locale().render(creation().note)}
                        placeholder={locale().render(creation().note)}
                        onInput={(event) => edit({ note: event.currentTarget.value })}
                        {...style.attrs(text.sm, styles.bare, styles.note)}
                    />
                </div>

                {/* Properties */}
                <div data-note="chips" {...style.attrs(styles.chips)}>
                    <Show when={properties.type === "task"}>
                        <StateChip value={draft().state} onChange={(state) => edit({ state })} />
                        <ContactChip
                            label={t.context("label")`Assignee`}
                            value={draft().assignee}
                            onChange={(assignee) => edit({ assignee })}
                        />
                    </Show>
                    <Show when={properties.type === "email"}>
                        <ContactChip
                            label={t.context("label")`To`}
                            value={draft().receiver}
                            onChange={(receiver) => edit({ receiver })}
                        />
                    </Show>
                    <Show when={properties.type === "task" || properties.type === "event"}>
                        <DayChip value={draft().day} onChange={(day) => edit({ day })} />
                    </Show>
                    <LinkChip value={draft().links} onChange={(links) => edit({ links })} />
                </div>

                {/* Answers */}
                <div {...style.attrs(styles.answers)}>
                    <Label xstyle={styles.more}>
                        <Switch size="sm" checked={isMore()} onCheckedChange={setMore} />
                        {locale().render(t.context("label")`Create more`)}
                    </Label>
                    <Button type="submit" data-note="submit">
                        {locale().render(creation().submit)}
                    </Button>
                </div>
            </form>
        </div>
    );
}

/** Draw a property of the new object as a chip that opens a menu. */
function MenuChip(properties: {
    readonly label: Message;
    readonly shown: JSX.Element;
    readonly children: JSX.Element;
}) {
    const locale = useLocale();

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        size="sm"
                        variant="secondary"
                        aria-label={locale().render(properties.label)}
                    />
                )}
            >
                {properties.shown}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">{properties.children}</DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Draw the state of a new task as a chip. */
function StateChip(properties: {
    readonly value: TaskState;
    readonly onChange: (state: TaskState) => void;
}) {
    const locale = useLocale();

    return (
        <MenuChip
            label={t.context("label")`Status`}
            shown={
                <>
                    <StateIcon state={properties.value} />
                    {locale().render(TASK_STATES[properties.value].label)}
                </>
            }
        >
            <For each={TASK_ORDER}>
                {(each) => (
                    <DropdownMenuItem onSelect={() => properties.onChange(each)}>
                        <StateIcon state={each} />
                        {locale().render(TASK_STATES[each].label)}
                    </DropdownMenuItem>
                )}
            </For>
        </MenuChip>
    );
}

/** Draw a contact of a new object as a chip, such as a task's assignee. */
function ContactChip(properties: {
    readonly label: Message;
    readonly value: string;
    readonly onChange: (id: string) => void;
}) {
    const demo = useDemo();

    return (
        <MenuChip
            label={properties.label}
            shown={
                <>
                    <ContactFace id={properties.value} />
                    {demo().space.contacts.find(properties.value)?.title}
                </>
            }
        >
            <For
                each={demo()
                    .space.contacts.all()
                    .filter(({ kind }) => kind !== "company")}
            >
                {(contact) => (
                    <DropdownMenuItem onSelect={() => properties.onChange(contact.id)}>
                        <ContactFace id={contact.id} />
                        {contact.title}
                    </DropdownMenuItem>
                )}
            </For>
        </MenuChip>
    );
}

/** Draw the day of a new object as a chip that opens a calendar. */
function DayChip(properties: {
    readonly value: PlainDate;
    readonly onChange: (day: PlainDate) => void;
}) {
    // close the calendar on a pick
    const demo = useDemo();
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);

    return (
        <Popover open={isOpen()} onOpenChange={setOpen}>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        size="sm"
                        variant="secondary"
                        aria-label={locale().render(t.context("label")`Day`)}
                    />
                )}
            >
                <Icon icon="calendar" />
                {locale().plainDate(properties.value, { month: "short", day: "numeric" })}
            </PopoverTrigger>
            <PopoverContent align="start">
                <Calendar
                    mode="single"
                    today={demo().story.monday}
                    selected={properties.value}
                    onSelect={(day) => {
                        if (day !== undefined) {
                            properties.onChange(day);
                            setOpen(false);
                        }
                    }}
                />
            </PopoverContent>
        </Popover>
    );
}

/** Draw the objects a new one is linked to as a chip that offers every object. */
function LinkChip(properties: {
    readonly value: readonly string[];
    readonly onChange: (links: readonly string[]) => void;
}) {
    // show the first object linked
    const demo = useDemo();
    const locale = useLocale();
    const first = () => {
        const [id] = properties.value;

        return id === undefined ? undefined : demo().space.find(id);
    };

    return (
        <MenuChip
            label={t.context("action")`Link an object`}
            shown={
                <Show
                    when={first()}
                    fallback={
                        <>
                            <Icon icon="link" />
                            {locale().render(t.context("action")`Link`)}
                        </>
                    }
                >
                    {(object) => (
                        <>
                            <Icon icon={iconOf(object())} />
                            {object().title}
                        </>
                    )}
                </Show>
            }
        >
            <For
                each={demo()
                    .space.objects()
                    .filter(({ type }) => type !== "email")}
            >
                {(object) => (
                    <DropdownMenuItem onSelect={() => properties.onChange([object.id])}>
                        <DropdownMenuMedia>
                            <Icon icon={iconOf(object)} />
                        </DropdownMenuMedia>
                        {object.title}
                    </DropdownMenuItem>
                )}
            </For>
        </MenuChip>
    );
}

/** Dim the app behind. */
const dimmed = style.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

/** Raise the dialog into place. */
const raised = style.keyframes({
    from: { opacity: 0, transform: "translateY(8px) scale(0.98)" },
    to: { opacity: 1, transform: "none" },
});

/** The styles of the dialog, those of the kit's own around a new object. */
const styles = style.create({
    scrim: {
        alignItems: "start",
        animationDuration: motion.durationShort,
        animationName: dimmed,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.scrim,
        display: "grid",
        inset: 0,
        justifyItems: "center",
        overflowY: "auto",
        // fill a phone, where the text needs the room
        paddingBlockStart: { default: space[8], [windows.narrow]: 0 },
        paddingInline: { default: space[4], [windows.narrow]: 0 },
        position: "absolute",
        zIndex: 5,
    },
    dialog: {
        animationDuration: motion.durationMedium,
        animationName: raised,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.popover,
        borderRadius: { default: radius[5], [windows.narrow]: 0 },
        boxShadow: { default: shadow.overlay, [windows.narrow]: "none" },
        boxSizing: "border-box",
        color: color.foreground,
        display: "flex",
        flexDirection: "column",
        gap: space[4],
        inlineSize: { default: "min(30rem, 100%)", [windows.narrow]: "100%" },
        minBlockSize: { default: "auto", [windows.narrow]: "100%" },
        padding: space.surfaceInset,
    },
    header: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        fontWeight: weight.medium,
        justifyContent: "space-between",
        // end the cross on the edge the content ends on
        marginInlineEnd: `calc(-1 * ${space[2]})`,
        minBlockSize: size[2],
    },
    head: { display: "flex", flexDirection: "column", rowGap: space[1] },
    bare: {
        "::placeholder": { color: color.mutedForeground },
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        inlineSize: "100%",
        outlineStyle: "none",
        padding: 0,
    },
    title: { fieldSizing: "content", overflow: "hidden", resize: "none" },
    note: { fontFamily: "inherit", resize: "none" },
    chips: { display: "flex", flexWrap: "wrap", gap: space[2] },
    answers: {
        alignItems: "center",
        display: "flex",
        justifyContent: "space-between",
        marginBlockStart: "auto",
    },
    more: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        gap: space[2],
    },
});
