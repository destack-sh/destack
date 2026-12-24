import type { IconName } from "@destack/icon";
import { Markdown } from "@destack/object/markdown";
import type { TextBlock } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { Badge } from "@destack/ui/badge";
import { Button } from "@destack/ui/button";
import { EventCalendar, EventCalendarBody, EventCalendarTime } from "@destack/ui/event-calendar";
import { Icon } from "@destack/ui/icon";
import {
    Message,
    MessageAuthor,
    MessageAvatar,
    MessageContent,
    MessageHeader,
} from "@destack/ui/message";
import { Glyph } from "@destack/ui/glyph";
import { Page, PageHeader, PageIcon, PageMain, PageTitle } from "@destack/ui/page";
import { Stack } from "@destack/ui/stack";
import { Text } from "@destack/ui/text";
import { Show, type JSX } from "@destack/view";
import { barY, Chart, defineChart } from "@destack/ui/chart";
import { scaleBand } from "@destack/ui/chart/scales/band";
import { scaleLinear } from "@destack/ui/chart/scales/linear";
import { Composer, ComposerAddon, ComposerFrame, ComposerInput } from "@destack/ui/composer";
import { Progress, ProgressRange, ProgressTrack } from "@destack/ui/progress";
import { Tabs, TabsList, TabsTrigger } from "@destack/ui/tabs";
import { ViewBar, ViewBarActions } from "@destack/ui/view-bar";
import { swatches } from "@destack/theme/swatch";
import { AgentAvatar } from "../figure/agent";
import { AppHeader } from "../figure/app";
import {
    messages,
    pieces,
    type PieceState,
    practice,
    type Task,
    type TaskState,
    useStory,
    wallTimeOf,
    week,
    welcome,
    drills,
    notes,
} from "./story";
import { surfaces } from "@destack/theme/surface.stylex";

/** The welcome page's rich text, read from its Markdown, its callout waving in orange. */
const WELCOME = Markdown.parse(welcome).map((block): TextBlock =>
    block.type === "callout"
        ? { ...block, value: { icon: { emoji: "👋" }, color: "orange" } }
        : block,
);

/** A view narrower than a laptop's window, which then drops its asides. */
const NARROW = "@container (max-width: 639px)";

/** The time the calendar opens on, so the first events of the day show at the top. */
const DAY_START = "08:30";

/** The height of an hour in the calendar, so most of the working day fits in the browser. */
const HOUR_HEIGHT = "2.75rem";

/** Each task state's name and icon, in the order the list groups them. */
const TASK_STATES: readonly (readonly [
    state: TaskState,
    name: string,
    icon: IconName,
    hue: Hue | null,
])[] = [
    ["started", "Started", "contrast", "yellow"],
    ["review", "In review", "contrast", "blue"],
    ["todo", "Todo", "circle-dashed", null],
    ["done", "Done", "circle-check", "green"],
];

/** Each piece state's name and badge colour. */
const PIECE_STATES: Readonly<Record<PieceState, readonly [name: string, hue: Hue]>> = {
    learning: ["Learning", "yellow"],
    polishing: ["Polishing", "blue"],
    ready: ["Ready", "green"],
};

/** The first free block of your week, where practice fits next. */
const NEXT_FREE = present(
    week.find(([, , , , isBookable]) => isBookable),
    "free block",
);

/** The height of the practice chart in pixels, about a third of the figure's view. */
const CHART_HEIGHT = 96;

/** Who writes in the chat. */
type Author = (typeof messages)[number][0];

/** The chat's posts: each run of messages by one author, under its first time. */
const POSTS: readonly (readonly [author: Author, time: string, lines: string[]])[] =
    messages.reduce<[author: Author, time: string, lines: string[]][]>(
        (posts, [author, time, line]) => {
            // add to the last post while its author writes on, else start a post
            const last = posts.at(-1);
            if (last?.[0] === author) {
                last[2].push(line);
            } else {
                posts.push([author, time, [line]]);
            }

            return posts;
        },
        [],
    );

/** The priority icons tasks cycle through, from urgent to low. */
const PRIORITIES: readonly IconName[] = ["signal-high", "signal-medium", "signal-low"];

/** Draw Pages on your welcome page: its icon, title and description, then its rich text. */
export function Pages() {
    return (
        <View
            trail={["Pages", "Welcome"]}
            actions={
                <Button size="sm" variant="ghost" isIconOnly aria-label="Actions">
                    <Icon icon="ellipsis" />
                </Button>
            }
        >
            <Page>
                <PageMain data-xray="Database">
                    <Stack space="6">
                        {/* head: icon and title */}
                        <PageHeader>
                            <PageIcon>
                                <Glyph glyph={{ emoji: "🏡" }} size="lg" />
                            </PageIcon>
                            <PageTitle>Welcome to your Destack</PageTitle>
                        </PageHeader>

                        {/* body: the page's rich text */}
                        <Text blocks={WELCOME} />
                    </Stack>
                </PageMain>
            </Page>
        </View>
    );
}

/** Draw Tasks on its active list: tabs and actions, then the tasks grouped by state. */
export function Tasks() {
    // read the tasks
    const story = useStory();

    return (
        <View
            trail={["Tasks"]}
            bar={
                <ListBar
                    tabs={[
                        ["circle-user", "My tasks"],
                        ["contrast", "Active"],
                        ["circle-dashed", "Backlog"],
                    ]}
                    active="Active"
                    actions={
                        <>
                            <Tool icon="funnel" label="Filter" />
                            <Tool icon="sliders-horizontal" label="Display" />
                            <Tool icon="plus" label="New task" />
                        </>
                    }
                />
            }
        >
            <div data-xray="Database" {...style.attrs(styles.list)}>
                {TASK_STATES.map(([taskState, name, icon, hue]) => {
                    // list the state's tasks under its heading
                    const tasks = story().tasks.filter((task) => task[2] === taskState);

                    return (
                        <Show when={tasks.length > 0}>
                            <div {...style.attrs(text.sm, styles.group)}>
                                <Icon icon="chevron-down" xstyle={styles.quiet} />
                                <Icon
                                    icon={icon}
                                    xstyle={
                                        hue === null ? styles.quiet : styles.hue(swatches[hue].mark)
                                    }
                                />
                                <b>{name}</b>
                                <span {...style.attrs(styles.quiet)}>{tasks.length}</span>
                                <Icon icon="plus" xstyle={[styles.quiet, styles.end]} />
                            </div>
                            {tasks.map((task, index) => (
                                <TaskRow task={task} index={index} />
                            ))}
                        </Show>
                    );
                })}
            </div>
        </View>
    );
}

/** Draw Mail on its important inbox, the cancellations on top once your agent sends them. */
export function Mail(properties: { isChanged: boolean }) {
    // read the inbox, the cancellations first once they come
    const story = useStory();
    const inbox = () =>
        properties.isChanged ? [...story().cancellations, ...story().mails] : story().mails;

    return (
        <View
            trail={["Mail"]}
            bar={
                <ListBar
                    tabs={[
                        ["inbox", "Important"],
                        ["layers", "Other"],
                    ]}
                    active="Important"
                    actions={
                        <>
                            <Tool icon="search" label="Search" />
                            <Tool icon="pencil" label="Compose" />
                        </>
                    }
                />
            }
        >
            <div data-xray="Messaging" {...style.attrs(styles.inbox)}>
                {inbox().map(([sender, subject, preview, time, isUnread], index) => (
                    <div {...style.attrs(styles.mail, index === 0 && styles.chosen)}>
                        {/* unread mark, sender, subject and preview on one line, then the time */}
                        <span
                            {...style.attrs(
                                styles.unread,
                                isUnread && styles.dot(swatches.blue.mark),
                            )}
                        />
                        <span {...style.attrs(styles.line, isUnread && styles.strong)}>
                            {sender}
                        </span>
                        <span {...style.attrs(styles.line)}>
                            <span {...style.attrs(isUnread && styles.strong)}>{subject}</span>
                            <span {...style.attrs(styles.quiet, styles.preview)}>{preview}</span>
                        </span>
                        <span {...style.attrs(text.xs, styles.quiet)}>{time}</span>
                    </div>
                ))}
            </div>
        </View>
    );
}

/** Draw Chat in the channel you move in with your agent, each run of messages under its author. */
export function Chat() {
    return (
        <View
            trail={[
                "Chat",
                <>
                    <Icon icon="hash" />
                    move-in
                </>,
            ]}
            actions={<Tool icon="search" label="Search" />}
        >
            <div {...style.attrs(styles.chat)}>
                {/* messages */}
                <div data-xray="Messaging" {...style.attrs(styles.messages)}>
                    {POSTS.map(([author, time, lines]) => (
                        <Message>
                            <MessageAvatar position="top">
                                <span {...style.attrs(styles.portrait)}>
                                    {author === "Claude" ? (
                                        <AgentAvatar size="fill" />
                                    ) : (
                                        <Avatar color="cyan">
                                            <AvatarFallback>F</AvatarFallback>
                                        </Avatar>
                                    )}
                                </span>
                            </MessageAvatar>
                            <MessageContent>
                                <MessageHeader>
                                    <MessageAuthor>{author}</MessageAuthor>
                                    <span>Today at {time}</span>
                                </MessageHeader>
                                {lines.map((line) => (
                                    <Text blocks={Markdown.parse(line)} />
                                ))}
                            </MessageContent>
                        </Message>
                    ))}
                </div>

                {/* composer, one row */}
                <Composer xstyle={styles.composer}>
                    <ComposerFrame>
                        <ComposerAddon align="inline-start">
                            <Icon icon="circle-plus" />
                        </ComposerAddon>
                        <ComposerInput placeholder="Message #move-in" />
                        <ComposerAddon>
                            <Icon icon="face-slightly-smiling" />
                        </ComposerAddon>
                    </ComposerFrame>
                </Composer>
            </div>
        </View>
    );
}

/** Draw Calendar on your work week. */
export function Calendar() {
    // read the week
    const story = useStory();

    return (
        <View
            trail={["Calendar"]}
            actions={
                <>
                    <Tool icon="calendar-dot" label="Today" />
                    <Tool icon="plus" label="New event" />
                </>
            }
        >
            <Show when={story()} keyed>
                {(current) => (
                    <div data-xray="Jobs" {...style.attrs(styles.fill)}>
                        <EventCalendar
                            status="complete"
                            events={current.events}
                            defaultView="week"
                            defaultDate={current.monday}
                            weekends={false}
                            now={current.now}
                            timeZone={current.zone}
                            scrollTime={DAY_START}
                            hourHeight={HOUR_HEIGHT}
                        >
                            <EventCalendarBody>
                                <EventCalendarTime />
                            </EventCalendarBody>
                        </EventCalendar>
                    </div>
                )}
            </Show>
        </View>
    );
}

/** Draw Piano, the app you made: your pieces, your practice, and your teacher's notes. */
export function Piano() {
    // read the week, and the minutes practised in it
    const story = useStory();
    const minutes = practice.reduce((sum, each) => sum + each, 0);

    return (
        <View
            trail={[<span data-xray="Code">Piano</span>]}
            actions={
                <>
                    <span
                        data-xray="Identity"
                        {...style.attrs(text.xs, styles.quiet, styles.inline)}
                    >
                        <Person initial="A" hue="pink" />
                        <span {...style.attrs(styles.wide)}>Anna can see this</span>
                    </span>
                    <span data-xray="Jobs">
                        <Tool icon="calendar-check" label="Book practice" />
                    </span>
                </>
            }
        >
            <div {...style.attrs(styles.list)}>
                {/* the last seven days */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Icon icon="metronome" />
                    <b>Practice</b>
                    <span {...style.attrs(styles.quiet)}>
                        {Math.floor(minutes / 60)}h {minutes % 60}m this week
                    </span>
                </div>
                <Chart
                    data-xray="Analytics"
                    label="Minutes practised on each of the last seven days"
                    height={CHART_HEIGHT}
                    definition={defineChart({
                        marks: [
                            barY(
                                practice.map((practised, index) => ({
                                    day: story().label(index - practice.length + 1, {
                                        weekday: "short",
                                    }),
                                    minutes: practised,
                                })),
                                { x: "day", y: "minutes", radius: { end: 4 } },
                            ),
                        ],
                        scales: {
                            x: { scale: () => scaleBand().padding(0.4) },
                            y: { scale: scaleLinear, nice: true },
                        },
                    })}
                />

                {/* today's practice, booked into a gap of your calendar */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Icon icon="calendar" />
                    <b>Today</b>
                    <span data-xray="Jobs" data-source="Calendar" {...style.attrs(styles.quiet)}>
                        {wallTimeOf(NEXT_FREE[1])} – {wallTimeOf(NEXT_FREE[2])}
                    </span>
                </div>
                <div data-xray="Code" {...style.attrs(styles.rows)}>
                    {drills.map(([focus, drilled, isDone]) => (
                        <div {...style.attrs(text.sm, styles.row)}>
                            <Icon
                                icon={isDone ? "circle-check" : "circle-dashed"}
                                xstyle={isDone ? styles.hue(swatches.green.mark) : styles.quiet}
                            />
                            <span {...style.attrs(styles.title, isDone && styles.quiet)}>
                                {focus}
                            </span>
                            <span {...style.attrs(text.xs, styles.quiet, styles.figure)}>
                                {drilled} min
                            </span>
                        </div>
                    ))}
                </div>

                {/* the pieces, and how far along each is */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Icon icon="eighth-notes" />
                    <b>Pieces</b>
                    <span {...style.attrs(styles.quiet)}>{pieces.length}</span>
                </div>
                <div data-xray="Database" {...style.attrs(styles.rows)}>
                    {pieces.map(([title, composer, bars, total, pieceState, tempo, target]) => (
                        <div {...style.attrs(text.sm, styles.row)}>
                            <span {...style.attrs(styles.title)}>
                                {title} <span {...style.attrs(styles.quiet)}>{composer}</span>
                            </span>
                            <span {...style.attrs(styles.meta)}>
                                <span
                                    {...style.attrs(
                                        text.xs,
                                        styles.quiet,
                                        styles.figure,
                                        styles.wide,
                                    )}
                                >
                                    ♩ {tempo === target ? tempo : `${tempo} → ${target}`}
                                </span>
                                <Progress
                                    value={bars}
                                    max={total}
                                    aria-label={`${title}: bar ${bars} of ${total}`}
                                    xstyle={[styles.progress, styles.wide]}
                                >
                                    <ProgressTrack>
                                        <ProgressRange />
                                    </ProgressTrack>
                                </Progress>
                                <Badge variant="soft" color={PIECE_STATES[pieceState][1]}>
                                    {PIECE_STATES[pieceState][0]}
                                </Badge>
                            </span>
                        </div>
                    ))}
                </div>

                {/* your teacher's notes from the last lesson */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Person initial="A" hue="pink" />
                    <b>Anna's notes</b>
                    <span {...style.attrs(styles.quiet)}>{notes.length}</span>
                </div>
                <div data-xray="Messaging" {...style.attrs(styles.rows)}>
                    {notes.map(([piece, bars, said]) => (
                        <div {...style.attrs(text.sm, styles.row)}>
                            <span {...style.attrs(styles.title)}>{said}</span>
                            <span {...style.attrs(text.xs, styles.quiet, styles.wide)}>
                                {piece} · {bars}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        </View>
    );
}

/** Draw an app's view: its header, its view bar when it has one, then its content. */
export function View(properties: {
    trail: readonly JSX.Element[];
    actions?: JSX.Element;
    bar?: JSX.Element;
    children: JSX.Element;
}) {
    return (
        <article {...style.attrs(text.sm, styles.view)}>
            {/* header and bar, still */}
            <div inert>
                <AppHeader trail={properties.trail}>{properties.actions}</AppHeader>
                {properties.bar}
            </div>

            {/* content, scrolled by the body around it as it ignores the pointer */}
            <div {...style.attrs(styles.body)}>
                <div inert {...style.attrs(styles.content)}>
                    {properties.children}
                </div>
            </div>
        </article>
    );
}

/** Draw a list's view bar: its saved views as tabs, then its actions. */
function ListBar(properties: {
    tabs: readonly (readonly [icon: IconName, name: string])[];
    active: string;
    actions: JSX.Element;
}) {
    return (
        <ViewBar>
            <Tabs defaultValue={properties.active}>
                <TabsList aria-label="Views">
                    {properties.tabs.map(([icon, name]) => (
                        <TabsTrigger value={name}>
                            <Icon icon={icon} />
                            {name}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>
            <ViewBarActions>{properties.actions}</ViewBarActions>
        </ViewBar>
    );
}

/** Draw a quiet action of a bar: its icon and name. */
function Tool(properties: { icon: IconName; label: string }) {
    return (
        <Button size="sm" variant="ghost">
            <Icon icon={properties.icon} />
            {properties.label}
        </Button>
    );
}

/** Draw a task as a list row: priority, key, state, title, project, due day and owner. */
function TaskRow(properties: { task: Task; index: number }) {
    // read the task's state icon and due day
    const story = useStory();
    const [id, title, taskState, owner, hue, due, project] = properties.task;
    const [, , stateIcon, stateHue] = present(
        TASK_STATES.find(([candidate]) => candidate === taskState),
        `task state ${taskState}`,
    );

    return (
        <div {...style.attrs(text.sm, styles.row)}>
            <Icon
                icon={present(PRIORITIES[properties.index % PRIORITIES.length], "priority")}
                xstyle={styles.quiet}
            />
            <span {...style.attrs(text.xs, styles.quiet, styles.key)}>{id}</span>
            <Icon
                icon={stateIcon}
                xstyle={stateHue === null ? styles.quiet : styles.hue(swatches[stateHue].mark)}
            />
            <span {...style.attrs(styles.title)}>{title}</span>
            <span {...style.attrs(styles.meta)}>
                <Show when={project}>
                    {(name) => (
                        <span {...style.attrs(text.xs, styles.quiet, styles.wide)}>{name()}</span>
                    )}
                </Show>
                <span {...style.attrs(text.xs, styles.quiet)}>{story().label(due)}</span>
                {owner === "A" ? (
                    <AgentAvatar size="small" />
                ) : (
                    <Person initial={owner} hue={hue} />
                )}
            </span>
        </div>
    );
}

/** Draw a person as a small avatar of their initial in their colour. */
function Person(properties: { initial: string; hue: Hue }) {
    return (
        <Avatar size="sm" color={properties.hue}>
            <AvatarFallback>{properties.initial}</AvatarFallback>
        </Avatar>
    );
}

/** The app view styles. */
const styles = style.create({
    view: {
        backgroundColor: surfaces.ground,
        color: color.foreground,
        containerType: "inline-size",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
    },
    body: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        scrollbarWidth: "thin",
    },
    content: {
        display: "flex",
        flexDirection: "column",
        minHeight: "100%",
    },
    end: {
        marginInlineStart: "auto",
    },
    inline: {
        alignItems: "center",
        display: "inline-flex",
        gap: "0.5rem",
    },
    quiet: {
        color: color.mutedForeground,
    },
    progress: {
        width: "6rem",
    },
    hue: (mark: string) => ({
        color: mark,
    }),

    // lists
    list: {
        display: "grid",
        paddingBlock: "0.5rem",
        paddingInline: "0.5rem",
    },
    rows: {
        display: "grid",
    },
    group: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: radius["2"],
        display: "flex",
        gap: "0.5rem",
        height: "2.25rem",
        marginBlockStart: "0.25rem",
        paddingInline: "0.75rem",
    },
    row: {
        alignItems: "center",
        display: "flex",
        gap: "0.75rem",
        height: "2.25rem",
        paddingInline: "0.75rem",
    },
    key: {
        fontVariantNumeric: "tabular-nums",
        width: "2.25rem",
    },
    figure: {
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    title: {
        flexGrow: 1,
        fontWeight: 500,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    meta: {
        alignItems: "center",
        display: "flex",
        flexShrink: 0,
        gap: "0.75rem",
    },
    wide: {
        display: { default: "inline", [NARROW]: "none" },
    },

    // mail
    inbox: {
        alignContent: "start",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        padding: space[2],
    },
    // a mail as one line: unread mark, sender, subject and preview, time
    mail: {
        alignItems: "center",
        borderRadius: radius[3],
        columnGap: space[3],
        display: "grid",
        gridTemplateColumns: {
            default: `${space[2]} 7rem minmax(0, 1fr) auto`,
            [NARROW]: `${space[2]} 5rem minmax(0, 1fr) auto`,
        },
        height: "2.25rem",
        paddingInline: space[3],
    },
    chosen: {
        backgroundColor: color.selected,
    },
    unread: {
        borderRadius: radius.full,
        height: "0.375rem",
        width: "0.375rem",
    },
    dot: (mark: string) => ({
        backgroundColor: mark,
    }),
    strong: {
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // keep a line of a row on one line, cut at its end
    line: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    preview: {
        marginInlineStart: space[2],
    },
    // stand an avatar as tall as two lines of a message
    portrait: {
        display: "flex",
        height: size[2],
        width: size[2],
    },

    // chat, filling the view and no more, so the composer stays at its foot
    chat: {
        display: "grid",
        flexBasis: 0,
        flexGrow: 1,
        gridTemplateRows: "minmax(0, 1fr) auto",
        minHeight: 0,
    },
    messages: {
        alignContent: "end",
        display: "grid",
        gap: space[4],
        overflow: "hidden",
        padding: space[6],
    },

    composer: {
        paddingBlockEnd: space[4],
        paddingInline: space[4],
    },

    // calendar
    fill: {
        flexGrow: 1,
        minHeight: 0,
        padding: space[2],
    },
});
