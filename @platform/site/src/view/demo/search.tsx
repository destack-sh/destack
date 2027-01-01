import type { IconName } from "@destack/icon";
import { type Message, plural, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, weight } from "@destack/theme/tokens.stylex";
import type { Accessory } from "@destack/ui/accessory";
import { Button } from "@destack/ui/button";
import {
    CommandDetailField,
    CommandDetailMetadata,
    CommandFooter,
    CommandWindow,
} from "@destack/ui/command";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import {
    Palette,
    type PaletteAction,
    PaletteActions,
    PaletteField,
    type PaletteGroup,
    PaletteHints,
    type PaletteItem,
    PaletteList,
    type PalettePage,
    PaletteStatus,
    PaletteTabs,
} from "@destack/ui/palette";
import { createMemo, createSignal, For, Show, useLocale } from "@destack/view";
import { type App, apps, ownApps, settings } from "./app";
import { wordsIn } from "./content";
import { type Demo, useDemo } from "./demo";
import {
    CREATED_TYPES,
    CURRENCY,
    type ObjectType,
    type SpaceObject,
    TASK_STATES,
    TYPES,
} from "./object";
import { ContactFace, iconOf, ObjectChip, StateIcon } from "./part";
import { windows } from "./window.stylex";

/** The apps with a tab of their own in the search, those with the most objects. */
const TABS: ReadonlySet<string> = new Set(["Pages", "Tasks", "Mail", "Calendar", "Canvas"]);

/** The objects an empty search lists, those edited last. */
const RECENT = ["mail-website", "TASK-6", "essay", "planet", "TASK-4", "mail-2026.12.206"] as const;

/** The most characters of a text beside a result's title. */
const EXCERPT_LENGTH = 90;

/** The types of objects a person searches for the most, which the filter offers. */
const FILTERED_TYPES = [
    "page",
    "task",
    "email",
    "event",
    "canvas",
    "contact",
] as const satisfies readonly ObjectType[];

/** The actions of the palette, each of which opens a place. */
const PLACES: readonly {
    /** Its key. */
    readonly id: string;
    /** Its title. */
    readonly title: Message;
    /** Its icon. */
    readonly icon: IconName;
    /** Run it on the demo. */
    readonly run: (demo: Demo) => void;
}[] = [
    {
        id: "back-up",
        title: t.context("action")`Create a backup`,
        icon: "archive",
        run: (demo) => {
            demo.backUp();
            demo.show("Home", "history");
        },
    },
    {
        id: "theme",
        title: t.context("action")`Change the theme`,
        icon: "palette",
        run: (demo) => demo.show("Settings", "look"),
    },
    {
        id: "inbox",
        title: t.context("action")`Open the inbox`,
        icon: "inbox",
        run: (demo) => demo.show("Home", "inbox"),
    },
    {
        id: "history",
        title: t.context("action")`Show the history`,
        icon: "history",
        run: (demo) => demo.show("Home", "history"),
    },
];

/** Draw the command palette over your space while it is open. */
export function Search() {
    const demo = useDemo();

    return (
        <Show when={demo().search() !== undefined}>
            <SearchPalette />
        </Show>
    );
}

/** Draw the palette as Home does: every object, action and app of the space, a tab for each app. */
function SearchPalette() {
    // show every app at first
    const demo = useDemo();
    const locale = useLocale();
    const [tab, setTab] = createSignal("all");
    const [types, setTypes] = createSignal<ReadonlySet<ObjectType>>(new Set());
    const toggle = (type: ObjectType) =>
        void setTypes((all) =>
            all.has(type)
                ? new Set([...all].filter((each) => each !== type))
                : new Set([...all, type]),
        );

    // read what stands at the end of an object's row, and the words after its title
    const day = (at: number) =>
        locale().date(at, { month: "short", day: "numeric", timeZone: demo().story.zone });
    const endOf = (object: SpaceObject): Accessory | undefined => {
        switch (object.type) {
            case "task":
                return { text: locale().render(TASK_STATES[object.state].label) };
            case "email":
                return { text: day(object.at) };
            case "event":
                return {
                    text:
                        typeof object.span.start === "number"
                            ? day(object.span.start)
                            : locale().plainDate(object.span.start, {
                                  month: "short",
                                  day: "numeric",
                              }),
                };
            case "entry":
                return { text: day(object.start) };
            case "payment":
                return { text: locale().money(object.amount, CURRENCY) };
            case "page":
            case "canvas":
            case "contact":
            case "workout":
            case "book":
            case "recipe":
                return undefined;
        }
    };

    // offer what else to do with an object: time a task, or make a task of anything else
    const secondOf = (object: SpaceObject): PaletteAction =>
        object.type === "task"
            ? {
                  id: "time",
                  title: locale().render(t.context("action")`Start the timer`),
                  run: () => {
                      demo().space.startTimer(object, demo().story.now);
                      demo().show("Time");
                  },
              }
            : {
                  id: "plan",
                  title: locale().render(t.context("action")`Make a task`),
                  run: () => {
                      // add the task for tomorrow, then link and open it
                      const { space: store, story } = demo();
                      const task = store.plan({ title: object.title, due: story.date(1) });
                      store.link(task.id, object.id);
                      demo().open(task);
                  },
              };

    // list objects, each with the words it is found by and what it says beside the list
    const itemOf = (object: SpaceObject): PaletteItem => {
        const end = endOf(object);
        const words = wordsOf(object);

        return {
            id: object.id,
            title: object.title,
            icon: iconOf(object),
            ...(words === ""
                ? { subtitle: locale().render(TYPES[object.type].label) }
                : { excerpt: [{ text: excerptOf(words, search()) }] }),
            ...(end === undefined ? {} : { accessories: [end] }),
            keywords: [
                words,
                ...(object.type === "email" ? [object.sender] : []),
                ...demo()
                    .space.linked(object.id)
                    .map(({ title }) => title),
            ],
            actions: [
                {
                    id: "open",
                    title: locale().render(t.context("action")`Open`),
                    run: () => demo().open(object),
                },
                secondOf(object),
            ],
            detail: () => <ObjectDetail object={object} />,
        };
    };
    const search = () => demo().search() ?? "";
    const isKept = ({ type }: SpaceObject) => types().size === 0 || types().has(type);
    const objects = createMemo(() => demo().space.objects().filter(isKept).map(itemOf));
    const recent = createMemo(() =>
        RECENT.flatMap((id) => {
            const object = demo().space.find(id);

            return object === undefined ? [] : [itemOf(object)];
        }),
    );

    // list the actions
    const actions = (): readonly PaletteItem[] =>
        PLACES.map(({ id, title, icon, run }) => ({
            id,
            title: locale().render(title),
            icon,
            actions: [
                {
                    id: "run",
                    title: locale().render(t.context("action")`Run`),
                    run: () => run(demo()),
                },
            ],
        }));

    // list what the reader creates
    const creations = (): readonly PaletteItem[] =>
        CREATED_TYPES.map((type) => {
            const title = locale().render(TYPES[type].label);

            return {
                id: `create-${type}`,
                title: locale().render(t.context("action")`New ${title}`),
                icon: "plus",
                actions: [
                    {
                        id: "create",
                        title: locale().render(t.context("action")`Create`),
                        run: () => demo().create(type),
                    },
                ],
            };
        });

    // list the apps
    const places = (): readonly PaletteItem[] =>
        [...apps, ...ownApps, settings].map((app) => ({
            id: app.name,
            title: locale().render(app.title),
            icon: app.icon,
            actions: [
                {
                    id: "open",
                    title: locale().render(t.context("action")`Open`),
                    run: () => demo().show(app.name),
                },
            ],
        }));

    // group them on the page of everything, and the objects of one app on its own
    const found = (items: () => readonly PaletteItem[]): PaletteGroup => ({
        id: "objects",
        title: locale().render(t.context("title")`Objects`),
        items,
        text: () => demo().search(),
        status: () => "complete",
    });
    const every = (): PalettePage => ({
        id: "all",
        title: locale().render(t.context("label")`All`),
        placeholder: locale().render(t`Search or run a command`),
        groups: [
            // show what you edited last until you type or filter
            search() === "" && types().size === 0
                ? {
                      id: "recent",
                      title: locale().render(t.context("title")`Recently edited`),
                      items: recent,
                      status: () => "complete",
                  }
                : found(objects),
            {
                id: "actions",
                title: locale().render(t.context("title")`Actions`),
                items: actions,
                status: () => "complete",
            },
            {
                id: "create",
                title: locale().render(t.context("title")`Create`),
                items: creations,
                status: () => "complete",
            },
            {
                id: "apps",
                title: locale().render(t.context("title")`Apps`),
                items: places,
                status: () => "complete",
            },
        ],
    });
    const pageOf = ({ name, title, icon }: App): PalettePage => ({
        id: name,
        title: locale().render(title),
        icon,
        placeholder: locale().render(t.context("label")`Search ${locale().render(title)}`),
        groups: [
            found(() =>
                demo()
                    .space.objects()
                    .filter((object) => TYPES[object.type].app === name && isKept(object))
                    .map(itemOf),
            ),
        ],
    });
    const tabs = createMemo(() => [
        every(),
        ...[...apps, ...ownApps].filter(({ name }) => TABS.has(name)).map(pageOf),
    ]);
    const shown = () => tabs().find(({ id }) => id === tab()) ?? every();

    return (
        <div
            onPointerDown={(event) => {
                if (event.target === event.currentTarget) {
                    demo().closeSearch();
                }
            }}
            {...style.attrs(styles.scrim)}
        >
            <div data-note="search" {...style.attrs(styles.panel)}>
                <CommandWindow
                    aria-label={locale().render(t.context("title")`Command palette`)}
                    shouldFilter={false}
                    loop
                    xstyle={styles.window}
                    onClose={() => demo().closeSearch()}
                >
                    <Palette
                        uses={[]}
                        onUsesChange={() => undefined}
                        root={shown()}
                        tabs={tabs()}
                        onTabChange={(id) => void setTab(id)}
                        search={demo().search() ?? ""}
                        onSearchChange={(typed) => demo().find(typed)}
                        close={() => demo().closeSearch()}
                    >
                        <PaletteField>
                            <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                aria-label={locale().render(t.context("action")`Close`)}
                                xstyle={styles.close}
                                onClick={() => demo().closeSearch()}
                            >
                                <Icon icon="x" />
                            </Button>
                        </PaletteField>
                        <PaletteTabs>
                            <TypeFilter types={types()} onToggle={toggle} />
                        </PaletteTabs>
                        <Show when={types().size > 0}>
                            <div {...style.attrs(text.sm, styles.filters)}>
                                <For each={[...types()]}>
                                    {(type) => (
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => toggle(type)}
                                        >
                                            <Icon icon={TYPES[type].icon} />
                                            {locale().render(TYPES[type].label)}
                                            <Icon icon="x" />
                                        </Button>
                                    )}
                                </For>
                            </div>
                        </Show>
                        <PaletteList />
                        <CommandFooter>
                            <PaletteStatus />
                            <PaletteHints />
                        </CommandFooter>
                        <PaletteActions />
                    </Palette>
                </CommandWindow>
            </div>
        </div>
    );
}

/** Read the words of an object, which a search finds it by. */
function wordsOf(object: SpaceObject): string {
    return object.type === "email" ? (object.letters.at(-1)?.text ?? "") : wordsIn(object.body);
}

/** Cut a text to the words around what a search finds in it, else to its start. */
function excerptOf(words: string, search: string): string {
    // start at the word before the match
    const found = search === "" ? -1 : words.toLowerCase().indexOf(search.toLowerCase());
    const start = found < EXCERPT_LENGTH / 2 ? 0 : words.lastIndexOf(" ", found - 16) + 1;
    const cut = words.slice(start, start + EXCERPT_LENGTH);

    return `${start > 0 ? "…" : ""}${cut}`;
}

/** Draw the button that filters the results by type. */
function TypeFilter(properties: {
    readonly types: ReadonlySet<ObjectType>;
    readonly onToggle: (type: ObjectType) => void;
}) {
    const locale = useLocale();

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        data-note="search-filter"
                        size="sm"
                        variant="ghost"
                        xstyle={styles.filter}
                    />
                )}
            >
                <Icon icon="funnel" />
                {locale().render(t.context("action")`Filter`)}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <For each={FILTERED_TYPES}>
                    {(type) => (
                        <DropdownMenuCheckboxItem
                            checked={properties.types.has(type)}
                            onCheckedChange={() => properties.onToggle(type)}
                        >
                            {locale().render(TYPES[type].label)}
                        </DropdownMenuCheckboxItem>
                    )}
                </For>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Draw what an object says beside the results: its title, its fields and what it is linked to. */
function ObjectDetail(properties: { readonly object: SpaceObject }) {
    // read the objects linked to it
    const demo = useDemo();
    const locale = useLocale();
    const linked = () => demo().space.linked(properties.object.id);
    const { object } = properties;

    return (
        <div {...style.attrs(text.sm, styles.detail)}>
            {/* Title */}
            <h3 {...style.attrs(text.sm, styles.title)}>
                <Icon icon={iconOf(object)} />
                {object.title}
            </h3>

            {/* Text */}
            <Show when={object.type === "email" && object.letters.at(-1)?.text}>
                {(body) => <p {...style.attrs(styles.body)}>{body()}</p>}
            </Show>

            {/* Fields */}
            <CommandDetailMetadata>
                <Show when={object.type === "task" && object}>
                    {(task) => (
                        <>
                            <CommandDetailField label={locale().render(t.context("label")`Status`)}>
                                <span {...style.attrs(styles.value)}>
                                    <StateIcon state={task().state} />
                                    {locale().render(TASK_STATES[task().state].label)}
                                </span>
                            </CommandDetailField>
                            <CommandDetailField
                                label={locale().render(t.context("label")`Assignee`)}
                            >
                                <span {...style.attrs(styles.value)}>
                                    <ContactFace id={task().assignee} />
                                    {demo().space.contacts.find(task().assignee)?.title}
                                </span>
                            </CommandDetailField>
                            <CommandDetailField label={locale().render(t.context("label")`Due`)}>
                                {locale().plainDate(task().due, { month: "short", day: "numeric" })}
                            </CommandDetailField>
                        </>
                    )}
                </Show>
                <Show when={object.type === "email" && object.sender}>
                    {(sender) => (
                        <CommandDetailField label={locale().render(t.context("label")`From`)}>
                            {sender()}
                        </CommandDetailField>
                    )}
                </Show>
                <Show when={object.type === "contact" && object.role}>
                    {(role) => (
                        <CommandDetailField label={locale().render(t.context("label")`Role`)}>
                            {role()}
                        </CommandDetailField>
                    )}
                </Show>
            </CommandDetailMetadata>

            {/* Links */}
            <Show when={linked().length > 0}>
                <div data-note="search-links" {...style.attrs(styles.links)}>
                    <span {...style.attrs(styles.quiet)}>
                        {locale().render(
                            t`${plural(linked().length, { one: "# link", other: "# links" })}`,
                        )}
                    </span>
                    <For each={linked()}>{(other) => <ObjectChip object={other} />}</For>
                </div>
            </Show>
        </div>
    );
}

/** Raise the palette into place. */
const raised = style.keyframes({
    from: { opacity: 0, transform: "translateY(6px)" },
    to: { opacity: 1, transform: "none" },
});

/** The styles of the search. */
const styles = style.create({
    // dim the app behind
    scrim: {
        backgroundColor: color.scrim,
        display: "grid",
        inset: 0,
        justifyItems: "center",
        paddingBlock: { default: space[6], [windows.narrow]: 0 },
        paddingInline: { default: space[4], [windows.narrow]: 0 },
        position: "absolute",
        zIndex: 5,
    },
    panel: {
        alignSelf: "start",
        animationDuration: motion.durationShort,
        animationName: raised,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.popover,
        borderRadius: { default: radius[5], [windows.narrow]: 0 },
        boxShadow: { default: shadow.overlay, [windows.narrow]: "none" },
        display: "flex",
        inlineSize: "min(46rem, 100%)",
        blockSize: { default: "min(27rem, 100%)", [windows.narrow]: "100%" },
        overflow: "hidden",
    },
    // close from a narrow space, where nothing around can be tapped
    close: { display: { default: "none", [windows.narrow]: "inline-flex" } },
    // fill the panel, which a short browser cuts
    window: { height: "100%" },
    detail: { display: "flex", flexDirection: "column", gap: space[3] },
    title: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.semibold,
        gap: space[2],
        margin: 0,
    },
    body: { margin: 0 },
    filter: { flexShrink: 0, marginInlineStart: "auto" },
    filters: { display: "flex", flexWrap: "wrap", gap: space[2], padding: space[2] },
    value: { alignItems: "center", display: "flex", gap: space[2] },
    links: { alignItems: "start", display: "flex", flexDirection: "column", gap: space[1] },
    quiet: { color: color.mutedForeground },
});
