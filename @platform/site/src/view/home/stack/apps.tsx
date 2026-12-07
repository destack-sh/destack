import type { IconDrawing } from "@destack/icon";
import at from "@destack/icon/phosphor/at";
import calendarBlank from "@destack/icon/phosphor/calendar-blank";
import calendarCheck from "@destack/icon/phosphor/calendar-check";
import calendarDot from "@destack/icon/phosphor/calendar-dot";
import caretDown from "@destack/icon/phosphor/caret-down";
import cellSignalHigh from "@destack/icon/phosphor/cell-signal-high";
import cellSignalLow from "@destack/icon/phosphor/cell-signal-low";
import cellSignalMedium from "@destack/icon/phosphor/cell-signal-medium";
import checkCircle from "@destack/icon/phosphor/check-circle";
import circleDashed from "@destack/icon/phosphor/circle-dashed";
import circleHalf from "@destack/icon/phosphor/circle-half";
import circleHalfTilt from "@destack/icon/phosphor/circle-half-tilt";
import cloud from "@destack/icon/phosphor/cloud";
import envelopeSimple from "@destack/icon/phosphor/envelope-simple";
import funnelSimple from "@destack/icon/phosphor/funnel-simple";
import hash from "@destack/icon/phosphor/hash";
import magnifyingGlass from "@destack/icon/phosphor/magnifying-glass";
import metronome from "@destack/icon/phosphor/metronome";
import musicNotes from "@destack/icon/phosphor/music-notes";
import pianoKeys from "@destack/icon/phosphor/piano-keys";
import paperclip from "@destack/icon/phosphor/paperclip";
import pencilSimple from "@destack/icon/phosphor/pencil-simple";
import plus from "@destack/icon/phosphor/plus";
import shareNetwork from "@destack/icon/phosphor/share-network";
import slidersHorizontal from "@destack/icon/phosphor/sliders-horizontal";
import tag from "@destack/icon/phosphor/tag";
import user from "@destack/icon/phosphor/user";
import userCircle from "@destack/icon/phosphor/user-circle";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, stroke, swatch } from "@destack/theme/tokens.stylex";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { Badge } from "@destack/ui/badge";
import { Button } from "@destack/ui/button";
import { Checkbox } from "@destack/ui/checkbox";
import { EventCalendar, EventCalendarBody, EventCalendarTime } from "@destack/ui/event-calendar";
import { Icon } from "@destack/ui/icon";
import {
    Message,
    MessageAuthor,
    MessageAvatar,
    MessageContent,
    MessageHeader,
} from "@destack/ui/message";
import { PageTitle } from "@destack/ui/page";
import { Show, type JSX } from "@destack/view";
import { AgentAvatar } from "../figure/agent";
import { AppHeader } from "../figure/app";
import {
    board,
    ines,
    messages,
    moveIn,
    pieces,
    type PieceState,
    practice,
    type TaskState,
    useStory,
    wallTimeOf,
    week,
} from "./story";

/** A view narrower than a laptop's window, which then drops its asides. */
const NARROW = "@container (max-width: 639px)";

/** Where your space runs on the welcome page: its head, then each place and what runs there. */
const WHERE: readonly (readonly string[])[] = [
    ["Where", "What runs there"],
    ["Destack cloud", "your space, always on"],
    ["This laptop", "a local copy, also offline"],
    ["Your own server", "one command away"],
];

/** The kinds of software on the welcome page: durable or ephemeral, pre-made or custom. */
const KINDS: readonly (readonly string[])[] = [
    ["", "Pre-made", "Custom"],
    ["Durable", "docs and tasks", "your custom tools, like Piano"],
    ["Ephemeral", "a poll, a booking page", "an artifact your agent makes"],
];

/** The time the calendar opens on, so the first events of the day show at the top. */
const DAY_START = "08:30";

/** The height of an hour in the calendar, so most of the working day fits in the browser. */
const HOUR_HEIGHT = "2.75rem";

/** Each task state's name and icon, in the order the list groups them. */
const TASK_STATES: readonly (readonly [state: TaskState, name: string, icon: IconDrawing])[] = [
    ["started", "Started", circleHalf],
    ["review", "In review", circleHalfTilt],
    ["todo", "Todo", circleDashed],
    ["done", "Done", checkCircle],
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

/** The priority icons tasks cycle through, from urgent to low. */
const PRIORITIES: readonly IconDrawing[] = [cellSignalHigh, cellSignalMedium, cellSignalLow];

/** Draw Pages on your welcome page: what Destack is, its three promises, then moving in. */
export function Pages() {
    return (
        <View
            title="Home › Welcome"
            actions={
                <>
                    <span
                        data-xray="Messaging"
                        {...style.attrs(text.xs, styles.quiet, styles.wide)}
                    >
                        Edited just now
                    </span>
                    <Tool icon={shareNetwork} label="Share" />
                </>
            }
        >
            <article data-xray="Database" {...style.attrs(styles.document)}>
                {/* head: title and properties */}
                <header {...style.attrs(styles.pageHead)}>
                    <PageTitle>Welcome to your Destack</PageTitle>
                    <dl {...style.attrs(text.sm, styles.properties, styles.pageProperties)}>
                        <dt {...style.attrs(styles.quiet, styles.inline)}>
                            <Icon icon={user} />
                            Owner
                        </dt>
                        <dd {...style.attrs(styles.value)}>
                            <Person initial="F" hue="cyan" />
                            Florian
                        </dd>
                        <dt {...style.attrs(styles.quiet, styles.inline)}>
                            <Icon icon={cloud} />
                            Runs on
                        </dt>
                        <dd data-xray="Hosting" {...style.attrs(styles.value)}>
                            Destack cloud
                        </dd>
                        <dt {...style.attrs(styles.quiet, styles.inline)}>
                            <Icon icon={tag} />
                            Tags
                        </dt>
                        <dd {...style.attrs(styles.value)}>
                            <Badge variant="soft" color="orange">
                                start here
                            </Badge>
                        </dd>
                    </dl>
                </header>

                {/* what Destack is */}
                <aside {...style.attrs(text.sm, styles.callout)}>
                    <span aria-hidden="true">👋</span>
                    <span>
                        Destack is an <b>open-source software engine</b> for general purpose apps,
                        just like Unity and Unreal are engines for games.
                    </span>
                </aside>
                <p {...style.attrs(text.base, styles.prose)}>
                    Think <b>GitHub + NPM + Convex + Vercel + Sentry in one</b>, with all the boring
                    decisions already made: auth, migrations, multiplayer, permissions, workflows,
                    telemetry, testing.
                </p>

                {/* build */}
                <section {...style.attrs(styles.block)}>
                    <h2 {...style.attrs(text.lg, styles.heading)}>
                        Build first-class custom software
                    </h2>
                    <p {...style.attrs(text.base, styles.prose)}>
                        With your AI, in a standardised pipeline. Piano started as one prompt.
                    </p>
                    <span data-xray="Code" {...style.attrs(text.sm, styles.embed)}>
                        <Icon icon={pianoKeys} />
                        <b>Piano</b>
                        <span {...style.attrs(styles.quiet)}>
                            made by you · {pieces.length} pieces
                        </span>
                    </span>
                </section>

                {/* integrate */}
                <section {...style.attrs(styles.block)}>
                    <h2 {...style.attrs(text.lg, styles.heading)}>Integrate every app and agent</h2>
                    <p {...style.attrs(text.base, styles.prose)}>
                        One account, one database, no walls. Ines's mail, task and channel are the
                        same objects in every app:{" "}
                        <span data-xray="Messaging" {...style.attrs(text.sm, styles.mention)}>
                            <Icon icon={envelopeSimple} />
                            Re: Phase 2
                        </span>{" "}
                        <span {...style.attrs(text.sm, styles.mention)}>
                            <Icon icon={circleHalf} />
                            T-14
                        </span>{" "}
                        <span data-xray="Messaging" {...style.attrs(text.sm, styles.mention)}>
                            <Icon icon={hash} />
                            ines-booking
                        </span>
                    </p>
                </section>

                {/* control */}
                <section {...style.attrs(styles.block)}>
                    <h2 {...style.attrs(text.lg, styles.heading)}>Control your whole stack</h2>
                    <p {...style.attrs(text.base, styles.prose)}>
                        Your data, your context, your machine.
                    </p>
                    <Table rows={WHERE} />
                </section>

                {/* the kinds of software it holds */}
                <section {...style.attrs(styles.block)}>
                    <h2 {...style.attrs(text.lg, styles.heading)}>Every kind of software</h2>
                    <p {...style.attrs(text.base, styles.prose)}>
                        The platform core for building malleable software, and standard apps for
                        common use cases.
                    </p>
                    <Table rows={KINDS} />
                </section>

                {/* moving in */}
                <section {...style.attrs(styles.block)}>
                    <h2 {...style.attrs(text.lg, styles.heading)}>Move in</h2>
                    <p {...style.attrs(text.base, styles.prose)}>
                        Moving in to your Destack is a single prompt.
                    </p>
                    <ul {...style.attrs(styles.checklist)}>
                        {moveIn.map(([step, isDone]) => (
                            <li {...style.attrs(text.base, styles.check)}>
                                <Checkbox checked={isDone} aria-label={step} />
                                <span {...style.attrs(isDone && styles.struck)}>{step}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            </article>
        </View>
    );
}

/** Draw Tasks on its active list: tabs and actions, then the tasks grouped by state. */
export function Tasks() {
    // read the tasks
    const story = useStory();

    return (
        <View
            title="Tasks"
            bar={
                <ViewBar
                    tabs={[
                        [userCircle, "My tasks"],
                        [circleHalf, "Active"],
                        [circleDashed, "Backlog"],
                    ]}
                    active="Active"
                    actions={
                        <>
                            <Tool icon={funnelSimple} label="Filter" />
                            <Tool icon={slidersHorizontal} label="Display" />
                            <Primary icon={plus} label="New task" />
                        </>
                    }
                />
            }
        >
            <div data-xray="Database" {...style.attrs(styles.list)}>
                {TASK_STATES.map(([taskState, name, icon]) => {
                    // list the state's tasks under its heading
                    const tasks = story().tasks.filter((task) => task[2] === taskState);

                    return (
                        <Show when={tasks.length > 0}>
                            <div {...style.attrs(text.sm, styles.group)}>
                                <Icon icon={caretDown} xstyle={styles.quiet} />
                                <Icon icon={icon} />
                                <b>{name}</b>
                                <span {...style.attrs(styles.quiet)}>{tasks.length}</span>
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

/** Draw Mail on Ines's thread beside the inbox, her person card on it once your agent adds it. */
export function Mail(properties: { isChanged: boolean }) {
    // read the inbox, Ines's thread first
    const story = useStory();
    const thread = () => present(story().mails[0], "Ines's mail");

    return (
        <View
            title="Inbox"
            actions={
                <>
                    <Tool icon={magnifyingGlass} label="Search" />
                    <Primary icon={pencilSimple} label="Compose" />
                </>
            }
        >
            <div {...style.attrs(styles.mail)}>
                {/* inbox */}
                <div data-xray="Messaging" {...style.attrs(styles.inbox)}>
                    {story().mails.map(([sender, subject, preview, time, isUnread], index) => (
                        <div {...style.attrs(text.sm, styles.mailRow, index === 0 && styles.on)}>
                            <span {...style.attrs(styles.mailHead)}>
                                <b {...style.attrs(isUnread ? styles.strong : styles.quiet)}>
                                    {sender}
                                </b>
                                <span {...style.attrs(text.xs, styles.quiet)}>{time}</span>
                            </span>
                            <span {...style.attrs(styles.clip)}>{subject}</span>
                            <span {...style.attrs(text.xs, styles.quiet, styles.clip)}>
                                {preview}
                            </span>
                        </div>
                    ))}
                </div>

                {/* her thread, her person card on top once your agent adds it */}
                <article {...style.attrs(styles.thread)}>
                    <Show when={properties.isChanged}>
                        <aside {...style.attrs(text.sm, styles.card)}>
                            <Person initial="I" hue={ines.hue} />
                            <span {...style.attrs(styles.cardName)}>
                                <b>{ines.name}</b>
                                <span {...style.attrs(text.xs, styles.quiet)}>{ines.relation}</span>
                            </span>
                            <span {...style.attrs(styles.cardFacts)}>
                                <span {...style.attrs(text.xs, styles.quiet)}>Last</span>
                                <span>Call · {story().label(0)}</span>
                                <span {...style.attrs(text.xs, styles.quiet)}>Next</span>
                                <span>Review · {story().label(2)}</span>
                            </span>
                        </aside>
                    </Show>
                    <h2 {...style.attrs(text.xl, styles.heading)}>{thread()[1]}</h2>
                    <span {...style.attrs(text.sm, styles.inline)}>
                        <Person initial="I" hue={ines.hue} />
                        <b>{thread()[0]}</b>
                        <span {...style.attrs(styles.quiet)}>to you · {thread()[3]}</span>
                    </span>
                    <p {...style.attrs(text.base, styles.prose)}>
                        Hi Florian, {thread()[2]} I'd also like to talk about taking cards at
                        booking, half my clients ask for it.
                    </p>
                    <span {...style.attrs(text.sm, styles.inline, styles.quiet)}>
                        <Icon icon={paperclip} />
                        booking-notes.pdf
                    </span>
                </article>
            </div>
        </View>
    );
}

/** Draw Chat in the channel you share with Ines. */
export function Chat() {
    return (
        <View
            title={
                <span {...style.attrs(styles.inline)}>
                    <Icon icon={hash} />
                    ines-booking
                </span>
            }
            actions={<Tool icon={magnifyingGlass} label="Search" />}
        >
            <div {...style.attrs(styles.chat)}>
                {/* messages */}
                <div data-xray="Messaging" {...style.attrs(styles.messages)}>
                    {messages.map(([author, time, line]) => (
                        <Message>
                            <MessageAvatar position="top">
                                {author === "Agent" ? (
                                    <AgentAvatar size="small" />
                                ) : (
                                    <Person
                                        initial={author.slice(0, 1)}
                                        hue={author === "Ines" ? ines.hue : "cyan"}
                                    />
                                )}
                            </MessageAvatar>
                            <MessageContent>
                                <MessageHeader>
                                    <MessageAuthor>{author}</MessageAuthor>
                                    <span {...style.attrs(text.xs, styles.quiet)}>{time}</span>
                                </MessageHeader>
                                <div {...style.attrs(text.sm)}>{line}</div>
                            </MessageContent>
                        </Message>
                    ))}
                </div>

                {/* composer */}
                <div {...style.attrs(text.sm, styles.composer)}>
                    <span {...style.attrs(styles.quiet)}>Message #ines-booking</span>
                    <span {...style.attrs(styles.end, styles.quiet)}>
                        <Icon icon={at} />
                        <Icon icon={paperclip} />
                    </span>
                </div>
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
            title="Calendar"
            actions={
                <>
                    <Tool icon={calendarDot} label="Today" />
                    <Primary icon={plus} label="New event" />
                </>
            }
        >
            <Show when={story()} keyed>
                {(current) => (
                    <div data-xray="Jobs" {...style.attrs(styles.calendar)}>
                        <EventCalendar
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

/** Draw Canvas on your week's board: a column of notes for each part of the week. */
export function Canvas() {
    // read the task a note links to
    const story = useStory();
    const titleOf = (note: string) => story().tasks.find(([id]) => id === note)?.[1] ?? note;

    return (
        <View title="Boards › This week" actions={<Primary icon={plus} label="New note" />}>
            <div data-xray="Database" {...style.attrs(styles.canvas)}>
                {board.map(([column, notes]) => (
                    <section {...style.attrs(styles.column)}>
                        <div {...style.attrs(text.sm, styles.group)}>
                            <b>{column}</b>
                            <span {...style.attrs(styles.quiet)}>{notes.length}</span>
                        </div>
                        {notes.map((note) => (
                            <div {...style.attrs(text.sm, styles.note)}>
                                {titleOf(note)}
                                {note.startsWith("T-") ? (
                                    <span {...style.attrs(text.xs, styles.quiet)}>{note}</span>
                                ) : undefined}
                            </div>
                        ))}
                    </section>
                ))}
            </div>
        </View>
    );
}

/** Draw Piano, the app you made: your pieces, your practice, and your teacher's notes. */
export function Piano() {
    // read the week, and the minutes practised in it
    const story = useStory();
    const minutes = practice.reduce((sum, each) => sum + each, 0);
    const longest = Math.max(...practice);
    const next = NEXT_FREE;

    return (
        <View
            title={<span data-xray="Code">Piano</span>}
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
                        <Primary icon={calendarCheck} label="Book practice" />
                    </span>
                </>
            }
        >
            <div {...style.attrs(styles.list)}>
                {/* the last seven days */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Icon icon={metronome} />
                    <b>Practice</b>
                    <span {...style.attrs(styles.quiet)}>
                        {Math.floor(minutes / 60)}h {minutes % 60}m this week
                    </span>
                </div>
                <div data-xray="Analytics" {...style.attrs(styles.chart)}>
                    {practice.map((each) => (
                        <span
                            {...style.attributes(
                                [styles.chartBar, each === 0 && styles.chartRest],
                                {
                                    height: `${Math.max(each / longest, 0.04) * 100}%`,
                                },
                            )}
                        />
                    ))}
                </div>

                {/* the pieces, and how far along each is */}
                <div {...style.attrs(text.sm, styles.group)}>
                    <Icon icon={musicNotes} />
                    <b>Pieces</b>
                    <span {...style.attrs(styles.quiet)}>{pieces.length}</span>
                </div>
                <div data-xray="Database" {...style.attrs(styles.rows)}>
                    {pieces.map(([title, composer, bars, total, pieceState]) => (
                        <div {...style.attrs(text.sm, styles.row)}>
                            <span {...style.attrs(styles.title)}>
                                {title} <span {...style.attrs(styles.quiet)}>{composer}</span>
                            </span>
                            <span {...style.attrs(styles.meta)}>
                                <span {...style.attrs(text.xs, styles.quiet, styles.wide)}>
                                    bar {bars} of {total}
                                </span>
                                <Badge variant="soft" color={PIECE_STATES[pieceState][1]}>
                                    {PIECE_STATES[pieceState][0]}
                                </Badge>
                            </span>
                        </div>
                    ))}
                </div>

                {/* the next practice, in a gap of your calendar */}
                <div data-xray="Jobs" data-source="Calendar" {...style.attrs(text.sm, styles.row)}>
                    <Icon icon={calendarBlank} />
                    <span {...style.attrs(styles.title)}>
                        Next practice {story().label(next[0], { weekday: "long" })},{" "}
                        {wallTimeOf(next[1])} – {wallTimeOf(next[2])}
                    </span>
                </div>

                {/* your teacher's note */}
                <div data-xray="Messaging" {...style.attrs(text.sm, styles.row)}>
                    <Person initial="A" hue="pink" />
                    <span {...style.attrs(styles.title)}>
                        Slow down from bar 15, and pedal less.
                    </span>
                    <span {...style.attrs(text.xs, styles.quiet, styles.wide)}>Anna · lesson</span>
                </div>
            </div>
        </View>
    );
}

/** Draw an app's view: its header bar, its view bar when it has one, then its content. */
function View(properties: {
    title: JSX.Element;
    actions?: JSX.Element;
    bar?: JSX.Element;
    children: JSX.Element;
}) {
    return (
        <article inert {...style.attrs(text.sm, styles.view)}>
            <AppHeader title={properties.title}>{properties.actions}</AppHeader>
            {properties.bar}
            <div {...style.attrs(styles.body)}>{properties.children}</div>
        </article>
    );
}

/** Draw a list's view bar: its saved views as tabs, then its actions. */
function ViewBar(properties: {
    tabs: readonly (readonly [icon: IconDrawing, name: string])[];
    active: string;
    actions: JSX.Element;
}) {
    return (
        <div {...style.attrs(styles.bar)}>
            {properties.tabs.map(([icon, name]) => (
                <Button size="sm" variant={name === properties.active ? "secondary" : "ghost"}>
                    <Icon icon={icon} />
                    {name}
                </Button>
            ))}
            <span {...style.attrs(styles.end)}>{properties.actions}</span>
        </div>
    );
}

/** Draw a quiet action of a bar: its icon and name. */
function Tool(properties: { icon: IconDrawing; label: string }) {
    return (
        <Button size="sm" variant="ghost">
            <Icon icon={properties.icon} />
            {properties.label}
        </Button>
    );
}

/** Draw a table in a page: its first row as the head, each row's first cell as its name. */
function Table(properties: { rows: readonly (readonly string[])[] }) {
    return (
        <div role="table" {...style.attrs(text.sm, styles.table)}>
            {properties.rows.map((row, index) => (
                <div
                    role="row"
                    style={{ "grid-template-columns": `repeat(${row.length}, minmax(0, 1fr))` }}
                    {...style.attrs(styles.tableRow, index === 0 && styles.tableHead)}
                >
                    {row.map((cell, column) => (
                        <span role="cell" {...style.attrs(column === 0 && styles.tableName)}>
                            {cell}
                        </span>
                    ))}
                </div>
            ))}
        </div>
    );
}

/** Draw an app's main action: its icon and name, solid in the accent. */
function Primary(properties: { icon: IconDrawing; label: string }) {
    return (
        <Button size="sm">
            <Icon icon={properties.icon} />
            {properties.label}
        </Button>
    );
}

/** Draw a task as a list row: its priority, key, state and title, then its due day and owner. */
function TaskRow(properties: {
    task: readonly [string, string, TaskState, string, Hue, number];
    index: number;
}) {
    // read the task's state icon and due day
    const story = useStory();
    const [id, title, taskState, owner, hue, due] = properties.task;
    const stateIcon = present(
        TASK_STATES.find(([candidate]) => candidate === taskState),
        `task state ${taskState}`,
    )[2];

    return (
        <div {...style.attrs(text.sm, styles.row)}>
            <Icon
                icon={present(PRIORITIES[properties.index % PRIORITIES.length], "priority")}
                xstyle={styles.quiet}
            />
            <span {...style.attrs(text.xs, styles.quiet, styles.key)}>{id}</span>
            <Icon icon={stateIcon} />
            <span {...style.attrs(styles.title, taskState === "done" && styles.struck)}>
                {title}
            </span>
            <span {...style.attrs(styles.meta)}>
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
        backgroundColor: color.background,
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
        overflow: "hidden",
    },
    bar: {
        alignItems: "center",
        borderBlockEndColor: color.border,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: stroke.border,
        display: "flex",
        gap: "0.25rem",
        paddingBlock: "0.375rem",
        paddingInline: "0.5rem",
    },
    end: {
        alignItems: "center",
        display: "flex",
        gap: "0.25rem",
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
    strong: {
        fontWeight: 600,
    },
    struck: {
        color: color.mutedForeground,
        textDecorationLine: "line-through",
    },
    clip: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    heading: {
        fontWeight: 600,
        margin: 0,
    },

    // pages
    document: {
        alignContent: "start",
        display: "grid",
        gap: "1.75rem",
        paddingBlock: "1.75rem",
        paddingInline: { default: "2.5rem", [NARROW]: "1.5rem" },
    },
    checklist: {
        display: "grid",
        gap: "0.5rem",
        listStyleType: "none",
        margin: 0,
        padding: 0,
    },
    check: {
        alignItems: "center",
        display: "flex",
        gap: "0.625rem",
    },
    properties: {
        alignItems: "center",
        columnGap: "1rem",
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        margin: 0,
        rowGap: "0.75rem",
    },
    pageProperties: {
        columnGap: "2rem",
        gridAutoRows: "2rem",
        rowGap: 0,
    },
    pageHead: {
        display: "grid",
        gap: "0.75rem",
    },
    prose: {
        margin: 0,
    },
    block: {
        display: "grid",
        gap: "0.5rem",
    },
    mention: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: radius["2"],
        display: "inline-flex",
        gap: "0.25rem",
        paddingBlock: "0.0625rem",
        paddingInline: "0.375rem",
        verticalAlign: "baseline",
    },
    embed: {
        alignItems: "center",
        borderColor: color.border,
        borderRadius: radius["2"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "flex",
        gap: "0.5rem",
        height: "2.75rem",
        paddingInline: "0.75rem",
    },
    callout: {
        alignItems: "start",
        backgroundColor: swatch.accentTint,
        borderRadius: radius["3"],
        color: swatch.accentTintText,
        display: "flex",
        gap: "0.625rem",
        paddingBlock: "0.75rem",
        paddingInline: "0.875rem",
    },
    table: {
        borderColor: color.border,
        borderRadius: radius["2"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "grid",
        overflow: "hidden",
    },
    tableRow: {
        alignItems: "center",
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: { default: stroke.border, ":first-child": 0 },
        display: "grid",
        gap: "1rem",
        height: "2.25rem",
        paddingInline: "0.75rem",
    },
    tableHead: {
        backgroundColor: color.muted,
        color: color.mutedForeground,
        fontWeight: 500,
    },
    tableName: {
        fontWeight: 500,
    },
    flush: {
        marginInline: "-0.75rem",
    },
    value: {
        alignItems: "center",
        display: "flex",
        gap: "0.5rem",
        margin: 0,
    },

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
    chart: {
        alignItems: "end",
        display: "grid",
        gap: "0.5rem",
        gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
        height: "5rem",
        justifyItems: "center",
        paddingBlock: "0.75rem",
        paddingInline: "0.75rem",
    },
    chartBar: {
        backgroundColor: swatch.accentSolid,
        borderRadius: radius["1"],
        width: "1.25rem",
    },
    chartRest: {
        backgroundColor: color.border,
    },

    // mail
    mail: {
        display: "grid",
        gridTemplateColumns: {
            default: "13rem minmax(0, 1fr)",
            [NARROW]: "minmax(0, 1fr)",
        },
        height: "100%",
    },
    inbox: {
        alignContent: "start",
        borderInlineEndColor: color.border,
        borderInlineEndStyle: "solid",
        borderInlineEndWidth: stroke.border,
        display: { default: "grid", [NARROW]: "none" },
        gap: "0.125rem",
        padding: "0.5rem",
    },
    mailRow: {
        borderRadius: radius["2"],
        display: "grid",
        gap: "0.125rem",
        paddingBlock: "0.625rem",
        paddingInline: "0.75rem",
    },
    on: {
        backgroundColor: color.muted,
    },
    mailHead: {
        alignItems: "baseline",
        display: "flex",
        justifyContent: "space-between",
    },
    thread: {
        alignContent: "start",
        display: "grid",
        gap: "1rem",
        paddingBlock: "1.5rem",
        paddingInline: "1.5rem",
    },
    card: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: radius["3"],
        display: "flex",
        gap: "0.75rem",
        paddingBlock: "0.625rem",
        paddingInline: "0.75rem",
    },
    cardName: {
        display: "grid",
        flexGrow: 1,
        minWidth: 0,
    },
    cardFacts: {
        alignItems: "baseline",
        columnGap: "0.5rem",
        display: { default: "grid", [NARROW]: "none" },
        gridTemplateColumns: "auto auto",
        rowGap: "0.125rem",
    },

    // chat
    chat: {
        display: "grid",
        gridTemplateRows: "minmax(0, 1fr) auto",
        height: "100%",
    },
    messages: {
        alignContent: "end",
        display: "grid",
        gap: "1rem",
        overflow: "hidden",
        padding: "1.5rem",
    },
    composer: {
        alignItems: "center",
        borderColor: color.border,
        borderRadius: radius["3"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "flex",
        marginBlockEnd: "1rem",
        marginInline: "1rem",
        paddingBlock: "0.75rem",
        paddingInline: "1rem",
    },

    // calendar
    calendar: {
        height: "100%",
        padding: "0.5rem",
    },

    // canvas
    canvas: {
        alignItems: "start",
        backgroundImage: `radial-gradient(${color.border} 1px, transparent 1px)`,
        backgroundSize: "1.25rem 1.25rem",
        display: "grid",
        gap: "1.5rem",
        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        height: "100%",
        padding: "2rem",
    },
    column: {
        alignContent: "start",
        display: "grid",
        gap: "0.5rem",
    },
    note: {
        backgroundColor: color.card,
        borderColor: color.border,
        borderRadius: radius["2"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        boxShadow: `0 1px 2px color-mix(in oklab, ${color.foreground} 8%, transparent)`,
        display: "grid",
        gap: "0.375rem",
        padding: "0.875rem",
    },
});
