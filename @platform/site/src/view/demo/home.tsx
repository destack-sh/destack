import { t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { space } from "@destack/theme/tokens.stylex";
import { Emblem } from "@destack/ui/emblem";
import { Icon } from "@destack/ui/icon";
import { Tile, TileMedia, TileTitle } from "@destack/ui/tile";
import { For, Match, Switch, useLocale } from "@destack/view";
import { type App, apps, ownApps } from "./app";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { History } from "./history";
import { Inbox } from "./inbox";
import { ObjectRow, part, RowGroup } from "./part";
import { TaskRow } from "./tasks";

/** The views of Home. */
const VIEWS: readonly AppView[] = [
    { name: "start", icon: "house", title: t.context("title")`Home` },
    { name: "inbox", icon: "inbox", title: t.context("title")`Inbox`, count: 4 },
    { name: "history", icon: "history", title: t.context("title")`History` },
];

/** Draw Home: a greeting, what needs you, your week, then your apps. */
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
        <AppFrame views={VIEWS}>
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

                        {/* Apps */}
                        <div data-note="apps" {...style.attrs(styles.apps)}>
                            <For each={[...apps, ...ownApps]}>{(app) => <AppTile app={app} />}</For>
                        </div>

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
        paddingBlock: space[8],
        paddingInline: space[4],
    },
    greeting: { display: "grid", gap: space[1], paddingInline: space[2] },
    apps: {
        display: "grid",
        gap: space[2],
        gridTemplateColumns: "repeat(auto-fill, minmax(5.5rem, 1fr))",
    },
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
    // show the whole title
    whole: { maxInlineSize: "100%" },
});
