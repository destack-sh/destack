import { t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Emblem } from "@destack/ui/emblem";
import { Glyph } from "@destack/ui/glyph";
import { Icon } from "@destack/ui/icon";
import { Tile, TileMedia, tileSizes, TileTitle } from "@destack/ui/tile";
import { For, Match, Show, Switch, useLocale } from "@destack/view";
import { type App, apps, ownApps, SAMPLE } from "./app";
import { Drawn } from "./canvas";
import { wordsIn } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { History } from "./history";
import { Inbox, NOTICE_COUNT } from "./inbox";
import { type SpaceObject, TYPES } from "./object";
import { iconOf, ObjectRow, part, RowGroup } from "./part";
import { TaskRow } from "./tasks";
import { windows } from "./window.stylex";

/** The views of Home. */
const VIEWS: readonly AppView[] = [
    { name: "start", icon: "house", title: t.context("title")`Home` },
    { name: "inbox", icon: "inbox", title: t.context("title")`Inbox`, count: NOTICE_COUNT },
    { name: "history", icon: "history", title: t.context("title")`History` },
];

/** The objects you had open last, one of each kind. */
const RECENT = ["essay", "planet", "mail-website", "TASK-5"] as const;

/** Draw Home: a greeting, the search, your apps, what needs you, then your week. */
export function Home() {
    // read your open tasks and the events of the week
    const demo = useDemo();
    const locale = useLocale();
    const tasks = () =>
        demo()
            .space.tasks.all()
            .filter(({ assignee, state: at }) => assignee === "florian" && at !== "done");
    const events = () =>
        demo()
            .space.events.all()
            .flatMap((event) => {
                const { start } = event.span;

                return typeof start === "string" && start >= demo().story.monday
                    ? [{ event, start }]
                    : [];
            });

    return (
        <AppFrame
            views={VIEWS}
            actions={
                <Show when={demo().view() === "history"}>
                    <Button size="sm" variant="outline" onClick={() => demo().backUp()}>
                        {locale().render(t.context("action")`Back up now`)}
                    </Button>
                </Show>
            }
        >
            <Switch
                fallback={
                    <div {...style.attrs(styles.home)}>
                        {/* Greeting */}
                        <div {...style.attrs(styles.greeting)}>
                            <span {...style.attrs(part.quiet)}>
                                {locale().plainDate(demo().story.monday, {
                                    weekday: "long",
                                    month: "long",
                                    day: "numeric",
                                })}
                            </span>
                            <span data-note="greeting" {...style.attrs(text.title, styles.hello)}>
                                {locale().render(t`Good morning, Florian`)}
                            </span>
                        </div>

                        {/* Search and a new object */}
                        <div {...style.attrs(styles.find)}>
                            <button
                                type="button"
                                data-note="search-field"
                                onClick={() => demo().find("")}
                                {...style.attrs(text.sm, state.focus, styles.field)}
                            >
                                <Icon icon="search" />
                                <span {...style.attrs(part.line)}>
                                    {locale().render(t`Search or run a command`)}
                                </span>
                                <span {...style.attrs(text.xs, part.end, part.wide)}>⌘K</span>
                            </button>
                            <Button data-note="new" onClick={() => demo().create("task")}>
                                <Icon icon="plus" />
                                {locale().render(t.context("action")`New`)}
                            </Button>
                        </div>

                        {/* Apps */}
                        <div data-note="apps" {...style.attrs(tileSizes.medium, styles.apps)}>
                            <For each={apps}>{(app) => <AppTile app={app} />}</For>
                            <div data-note="own-tiles" {...style.attrs(styles.ownApps)}>
                                <For each={ownApps}>{(app) => <AppTile app={app} />}</For>
                            </div>
                            <AddTile />
                        </div>

                        {/* What you had open */}
                        <section>
                            <RowGroup>{locale().render(t.context("title")`Recent`)}</RowGroup>
                            <div data-note="recent" {...style.attrs(styles.recent)}>
                                <For each={RECENT}>
                                    {(id) => (
                                        <Show when={demo().space.find(id)}>
                                            {(object) => <RecentCard object={object()} />}
                                        </Show>
                                    )}
                                </For>
                            </div>
                        </section>

                        {/* What needs you */}
                        <section data-note="inbox">
                            <RowGroup count={tasks().length}>
                                {locale().render(t.context("title")`For you`)}
                            </RowGroup>
                            <For each={tasks()} keyed={({ id }) => id}>
                                {(task) => <TaskRow task={task()} />}
                            </For>
                        </section>

                        {/* Your week */}
                        <section>
                            <RowGroup>{locale().render(t.context("title")`This week`)}</RowGroup>
                            <For each={events()}>
                                {({ event, start }) => (
                                    <ObjectRow object={event}>
                                        <Icon icon="calendar" xstyle={part.quiet} />
                                        <span {...style.attrs(part.line, part.grow)}>
                                            {event.title}
                                        </span>
                                        <span {...style.attrs(text.xs, part.quiet)}>
                                            {locale().plainDate(start, { weekday: "short" })}
                                        </span>
                                    </ObjectRow>
                                )}
                            </For>
                        </section>
                    </div>
                }
            >
                <Match when={demo().view() === "inbox"}>
                    <Inbox />
                </Match>
                <Match when={demo().view() === "history"}>
                    <History />
                </Match>
            </Switch>
        </AppFrame>
    );
}

/** Draw an object as a card that opens it: what it shows, its title and its app. */
function RecentCard(properties: { readonly object: SpaceObject }) {
    // read the words of an email or a task
    const demo = useDemo();
    const locale = useLocale();
    const words = () => {
        const { object } = properties;

        return object.type === "email"
            ? object.letters.at(-1)?.text
            : object.type === "task"
              ? wordsIn(object.body)
              : undefined;
    };

    return (
        <button
            type="button"
            data-recent={properties.object.id}
            onClick={() => demo().open(properties.object)}
            {...style.attrs(text.sm, state.focus, styles.card)}
        >
            {/* What it shows */}
            <span {...style.attrs(text.xs, styles.preview)}>
                <Show when={properties.object.type === "page" && properties.object.emoji}>
                    {(emoji) => <Glyph glyph={{ emoji: emoji() }} size="lg" />}
                </Show>
                <Show when={properties.object.type === "canvas"}>
                    <Drawn size="large" />
                </Show>
                <Show when={words()}>
                    {(shown) => <span {...style.attrs(styles.words)}>{shown()}</span>}
                </Show>
            </span>

            {/* Title and app */}
            <span {...style.attrs(part.line, styles.name)}>{properties.object.title}</span>
            <span {...style.attrs(text.xs, part.quiet, styles.type)}>
                <Icon icon={iconOf(properties.object)} />
                {locale().render(TYPES[properties.object.type].label)}
            </span>
        </button>
    );
}

/** Draw an app as a tile that opens it. */
function AppTile(properties: { readonly app: App }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <button
            type="button"
            data-tile={properties.app.name}
            onClick={() => demo().show(properties.app.name)}
            {...style.attrs(state.focus, styles.tile)}
        >
            <Tile xstyle={styles.whole}>
                <TileMedia color={properties.app.color}>
                    <Emblem icon={properties.app.icon} />
                </TileMedia>
                <TileTitle>{locale().render(properties.app.title)}</TileTitle>
            </Tile>
        </button>
    );
}

/** Draw the last tile, which shows an app of your own. */
function AddTile() {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <button
            type="button"
            data-tile="add"
            onClick={() => demo().show(SAMPLE)}
            {...style.attrs(state.focus, styles.tile)}
        >
            <Tile xstyle={styles.whole}>
                <TileMedia xstyle={styles.add}>
                    <Icon icon="plus" />
                </TileMedia>
                <TileTitle>{locale().render(t.context("action")`Add app`)}</TileTitle>
            </Tile>
        </button>
    );
}

/** The styles of Home. */
const styles = style.create({
    home: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[4],
        minHeight: 0,
        overflowY: "auto",
        inlineSize: "100%",
        marginInline: "auto",
        maxInlineSize: "40rem",
        paddingBlock: space[3],
        paddingInline: space[4],
    },
    greeting: { display: "grid", gap: space[1], paddingInline: space[2] },
    apps: {
        display: "grid",
        gap: space[2],
        gridTemplateColumns: {
            default: "repeat(6, minmax(0, 1fr))",
            [windows.narrow]: "repeat(4, minmax(0, 1fr))",
        },
    },
    ownApps: {
        display: { default: "grid", [windows.narrow]: "contents" },
        gridColumn: "span 5",
        gridTemplateColumns: "subgrid",
    },
    find: { display: "flex", gap: space[2], paddingInline: space[2] },
    field: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: stroke.border,
        color: color.mutedForeground,
        cursor: "pointer",
        display: "flex",
        flexGrow: 1,
        gap: space[2],
        minWidth: 0,
        paddingInline: space[3],
    },
    recent: {
        display: "grid",
        gap: space[2],
        gridTemplateColumns: "repeat(auto-fit, minmax(8rem, 1fr))",
        paddingInline: space[2],
    },
    card: {
        backgroundColor: "transparent",
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: stroke.border,
        color: "inherit",
        cursor: "pointer",
        display: "grid",
        gap: space[1],
        gridTemplateColumns: "minmax(0, 1fr)",
        padding: space[2],
        textAlign: "start",
    },
    preview: {
        alignItems: "center",
        backgroundColor: color.muted,
        blockSize: "4.5rem",
        borderRadius: radius[2],
        color: color.mutedForeground,
        display: "flex",
        justifyContent: "center",
        marginBlockEnd: space[1],
        overflow: "hidden",
        padding: space[2],
    },
    words: {
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: 3,
        display: "-webkit-box",
        overflow: "hidden",
    },
    name: { fontWeight: weight.medium },
    type: { alignItems: "center", display: "flex", gap: space[1] },
    tile: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "grid",
        justifyItems: "center",
        padding: 0,
    },
    // stand no wider than its words
    hello: { justifySelf: "start" },
    add: {
        backgroundColor: "transparent",
        boxShadow: `inset 0 0 0 1.5px ${color.border}`,
        color: color.foreground,
    },
    // show the whole title
    whole: { maxInlineSize: "100%" },
});
