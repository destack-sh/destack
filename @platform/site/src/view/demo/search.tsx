import { plural, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, weight } from "@destack/theme/tokens.stylex";
import {
    CommandDetailField,
    CommandDetailMetadata,
    CommandFooter,
    CommandWindow,
} from "@destack/ui/command";
import { Icon } from "@destack/ui/icon";
import {
    Palette,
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
import { useDemo } from "./demo";
import { CREATED_TYPES, type SpaceObject, TASK_STATES, TYPES } from "./object";
import { ContactFace, iconOf, ObjectChip, StateIcon } from "./part";

/** The apps with a tab of their own in the search, those with the most objects. */
const TABS: ReadonlySet<string> = new Set(["Pages", "Tasks", "Mail", "Calendar", "Time"]);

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

    // list objects, each with the words it is found by and what it says beside the list
    const itemOf = (object: SpaceObject): PaletteItem => {
        const linked = demo().space.linked(object.id);

        return {
            id: object.id,
            title: object.title,
            subtitle: locale().render(TYPES[object.type].label),
            icon: iconOf(object),
            keywords: [
                ...(object.type === "email" ? [object.sender, object.body] : []),
                ...linked.map(({ title }) => title),
            ],
            actions: [
                {
                    id: "open",
                    title: locale().render(t.context("action")`Open`),
                    run: () => demo().open(object),
                },
            ],
            detail: () => <ObjectDetail object={object} />,
        };
    };
    const objects = createMemo(() => demo().space.objects().map(itemOf));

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
            found(objects),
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
                    .filter(({ type }) => TYPES[type].app === name)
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
                        <PaletteField />
                        <PaletteTabs />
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
            <Show when={object.type === "email" && object.body}>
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
        paddingBlock: space[6],
        paddingInline: space[4],
        position: "absolute",
        zIndex: 5,
    },
    panel: {
        alignSelf: "start",
        animationDuration: motion.durationShort,
        animationName: raised,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.popover,
        borderRadius: radius[5],
        boxShadow: shadow.overlay,
        display: "flex",
        inlineSize: "min(46rem, 100%)",
        blockSize: "min(27rem, 100%)",
        overflow: "hidden",
    },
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
    value: { alignItems: "center", display: "flex", gap: space[2] },
    links: { alignItems: "start", display: "flex", flexDirection: "column", gap: space[1] },
    quiet: { color: color.mutedForeground },
});
