import type { IconName } from "@destack/icon";
import { Markdown } from "@destack/object/markdown";
import type { TextBlock } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import type { Hue } from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { Button } from "@destack/ui/button";
import { EventCalendar, EventCalendarBody, EventCalendarTime } from "@destack/ui/event-calendar";
import { Icon } from "@destack/ui/icon";
import { Glyph } from "@destack/ui/glyph";
import { Page, PageHeader, PageIcon, PageMain, PageTitle } from "@destack/ui/page";
import { Stack } from "@destack/ui/stack";
import { Text } from "@destack/ui/text";
import { For, Show, type JSX } from "@destack/view";
import { Tabs, TabsList, TabsTrigger } from "@destack/ui/tabs";
import { swatches } from "@destack/theme/swatch";
import { AgentAvatar } from "../figure/agent";
import { AppHeader } from "../figure/app";
import { contacts, type Email, type Task, type TaskState, useStory, welcome } from "./story";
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

/** The size of a shape on the board. */
const SHAPE_WIDTH = 140;

/** The height of a shape on the board. */
const SHAPE_HEIGHT = 64;

/** The shapes of the board: each with its place and hue. */
const SHAPES: readonly (readonly [label: string, x: number, y: number, hue: Hue])[] = [
    ["Mail and tasks", 40, 60, "green"],
    ["Notion pages", 250, 60, "yellow"],
    ["Clients", 460, 60, "blue"],
    ["My first app", 250, 210, "purple"],
    ["Cancel the SaaS", 250, 360, "red"],
];

/** The arrows of the board. */
const ARROWS = [
    "M180 92 H244 m-8 -5 l8 5 l-8 5",
    "M390 92 H454 m-8 -5 l8 5 l-8 5",
    "M320 124 V204 m-5 -8 l5 8 l5 -8",
    "M320 274 V354 m-5 -8 l5 8 l5 -8",
    "M530 124 V392 H396 m8 -5 l-8 5 l8 5",
];

/** The tools of the board. */
const BOARD_TOOLS: readonly IconName[] = [
    "mouse-pointer",
    "hand",
    "square",
    "sticky-note",
    "type",
    "move-up-right",
    "pencil",
    "eraser",
];

/** The priority icons that tasks cycle through. */
const PRIORITIES: readonly IconName[] = ["signal-high", "signal-medium", "signal-low"];

/** The hues of the senders' avatars. */
const SENDER_HUES: readonly Hue[] = ["blue", "green", "orange", "pink", "cyan", "purple"];

/** Draw Pages on your welcome page: its icon, title and description, then its rich text. */
export function Pages() {
    return (
        <View
            trail={["Pages", "Welcome"]}
            actions={
                <>
                    <Tool icon="user-plus" label="Share" />
                    <Button size="sm" variant="ghost">
                        <Icon icon="star" />
                    </Button>
                    <Button size="sm" variant="ghost">
                        <Icon icon="ellipsis" />
                    </Button>
                </>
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
            tabs={[
                ["layers", "All tasks"],
                ["contrast", "Active"],
                ["circle-user", "My tasks"],
            ]}
            actions={<Tool icon="plus" label="New task" />}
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

    // group today's mail and the older mail
    const periods = () =>
        [
            ["Today", inbox().filter(isToday)],
            ["Last 7 days", inbox().filter((mail) => !isToday(mail))],
        ] as const;

    return (
        <View
            trail={["Mail"]}
            tabs={[
                ["inbox", "Inbox"],
                ["alarm-clock", "Snoozed"],
                ["archive", "Archive"],
            ]}
            actions={<Tool icon="pencil" label="New email" />}
        >
            <div data-xray="Messaging" {...style.attrs(styles.inbox)}>
                {periods().map(([period, mails]) => (
                    <>
                        <div {...style.attrs(text.sm, styles.period)}>{period}</div>
                        {mails.map((mail) => (
                            <MailRow mail={mail} />
                        ))}
                    </>
                ))}
            </div>
        </View>
    );
}

/** Draw Canvas on the board of your move: its shapes, joined by arrows. */
export function Canvas() {
    return (
        <View trail={["Canvas", "Move in"]} actions={<Tool icon="user-plus" label="Share" />}>
            <div data-xray="Database" {...style.attrs(styles.board)}>
                <svg viewBox="0 0 640 520" role="img" aria-label="The plan of your move">
                    {/* Arrows */}
                    <For each={ARROWS}>
                        {(path) => <path d={path} {...style.attrs(styles.arrow)} />}
                    </For>

                    {/* Shapes */}
                    <For each={SHAPES}>
                        {([label, x, y, hue]) => (
                            <g>
                                <rect
                                    x={x}
                                    y={y}
                                    width={SHAPE_WIDTH}
                                    height={SHAPE_HEIGHT}
                                    rx="6"
                                    {...style.attrs(
                                        styles.shape(swatches[hue].tint, swatches[hue].mark),
                                    )}
                                />
                                <text
                                    x={x + SHAPE_WIDTH / 2}
                                    y={y + SHAPE_HEIGHT / 2}
                                    {...style.attrs(text.sm, styles.label)}
                                >
                                    {label}
                                </text>
                            </g>
                        )}
                    </For>
                </svg>

                {/* Tools */}
                <div {...style.attrs(styles.tools)}>
                    <For each={BOARD_TOOLS}>{(icon) => <Icon icon={icon} />}</For>
                </div>
            </div>
        </View>
    );
}

/** Draw Contacts on the people you work with, by the first letter of their names. */
export function Contacts() {
    // group the people by their initials
    const initials = Map.groupBy(contacts, ([name]) => name.slice(0, 1));

    return (
        <View
            trail={["Contacts"]}
            tabs={[
                ["user", "People"],
                ["building", "Organizations"],
            ]}
            actions={<Tool icon="plus" label="New contact" />}
        >
            <div data-xray="Identity" {...style.attrs(styles.inbox)}>
                <For each={[...initials]}>
                    {([initial, people]) => (
                        <>
                            <div {...style.attrs(text.sm, styles.period)}>{initial}</div>
                            <For each={people}>
                                {([name, role, address, hue]) => (
                                    <div {...style.attrs(text.sm, styles.contact)}>
                                        <Person initial={initial} hue={hue} />
                                        <span {...style.attrs(styles.line)}>{name}</span>
                                        <span {...style.attrs(styles.line, styles.quiet)}>
                                            {role}
                                        </span>
                                        <span {...style.attrs(text.xs, styles.quiet)}>
                                            {address}
                                        </span>
                                    </div>
                                )}
                            </For>
                        </>
                    )}
                </For>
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
            tabs={[
                ["calendar-days", "Week"],
                ["calendar", "Month"],
                ["list", "Agenda"],
            ]}
            actions={<Tool icon="plus" label="New event" />}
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

/** Draw an app's view: its header, then its content. */
export function View(properties: {
    trail: readonly JSX.Element[];
    actions?: JSX.Element;
    tabs?: readonly (readonly [icon: IconName, name: string])[];
    children: JSX.Element;
}) {
    return (
        <article {...style.attrs(text.sm, styles.view)}>
            {/* header with the views and actions, still */}
            <div inert>
                <AppHeader
                    trail={properties.trail}
                    tabs={
                        <Show when={properties.tabs}>{(tabs) => <ViewTabs tabs={tabs()} />}</Show>
                    }
                >
                    {properties.actions}
                </AppHeader>
            </div>

            {/* Content, inert and scrolled by its body */}
            <div {...style.attrs(styles.body)}>
                <div inert {...style.attrs(styles.content)}>
                    {properties.children}
                </div>
            </div>
        </article>
    );
}

/** Draw a list's saved views as tabs, the first one open. */
function ViewTabs(properties: { tabs: readonly (readonly [icon: IconName, name: string])[] }) {
    return (
        <Tabs defaultValue={present(properties.tabs[0], "a view")[1]}>
            <TabsList variant="subtle" aria-label="Views">
                {properties.tabs.map(([icon, name]) => (
                    <TabsTrigger value={name}>
                        <Icon icon={icon} />
                        {name}
                    </TabsTrigger>
                ))}
            </TabsList>
        </Tabs>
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

/** Report whether an email came today, which shows its time instead of its day. */
function isToday([, , , time]: Email): boolean {
    return time.includes(":");
}

/** Draw an email as a list row: unread mark, sender, subject, preview and time. */
function MailRow(properties: { mail: Email }) {
    // color the sender by the name
    const [sender, subject, preview, time, isUnread] = properties.mail;
    const letters = Array.from(sender, (letter) => letter.charCodeAt(0));
    const sum = letters.reduce((total, letter) => total + letter, 0);
    const hue = present(SENDER_HUES[sum % SENDER_HUES.length], "a hue");

    return (
        <div {...style.attrs(text.sm, styles.mail)}>
            <span {...style.attrs(styles.unread, isUnread && styles.dot)} />
            <Person initial={sender.slice(0, 1)} hue={hue} />
            <span {...style.attrs(styles.line, isUnread && styles.strong)}>{sender}</span>
            <span {...style.attrs(styles.line)}>
                <span {...style.attrs(isUnread && styles.strong)}>{subject}</span>
                <span {...style.attrs(styles.quiet, styles.preview)}>{preview}</span>
            </span>
            <span {...style.attrs(text.xs, styles.quiet)}>{time}</span>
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
        // scroll the page by touch
        overflowY: { default: "auto", [media.pointerCoarse]: "hidden" },
        // clip absolute content
        position: "relative",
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
        gap: "0.25rem",
        whiteSpace: "nowrap",
    },
    quiet: {
        color: color.mutedForeground,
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
        height: "2.5rem",
        paddingInlineStart: "3rem",
        paddingInlineEnd: "0.75rem",
    },
    key: {
        fontVariantNumeric: "tabular-nums",
        width: "3rem",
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
            default: `${space[2]} auto 7rem minmax(0, 1fr) auto`,
            [NARROW]: `${space[2]} auto 5rem minmax(0, 1fr) auto`,
        },
        height: "2.5rem",
        paddingInline: space[3],
    },
    // head the mail of a period
    period: {
        color: color.mutedForeground,
        fontWeight: weight.medium,
        paddingBlock: space[2],
        paddingInline: space[1],
    },
    unread: {
        borderRadius: radius.full,
        height: "0.375rem",
        width: "0.375rem",
    },
    dot: {
        backgroundColor: color.foreground,
    },
    strong: {
        color: color.foreground,
        fontWeight: weight.semibold,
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
    // a contact as one line: avatar, name, role, address
    contact: {
        alignItems: "center",
        columnGap: space[3],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) minmax(0, 1fr) 9rem",
        height: "2.5rem",
        paddingInline: space[3],
    },

    // canvas
    board: {
        backgroundImage: `radial-gradient(${color.border} 1px, transparent 1px)`,
        backgroundSize: "1.25rem 1.25rem",
        display: "grid",
        flexGrow: 1,
        placeItems: "center",
        position: "relative",
    },
    arrow: {
        fill: "none",
        stroke: color.mutedForeground,
        strokeWidth: 1.5,
    },
    shape: (ground: string, line: string) => ({
        fill: ground,
        stroke: line,
        strokeWidth: 1.5,
    }),
    label: {
        dominantBaseline: "central",
        fill: color.foreground,
        textAnchor: "middle",
    },
    tools: {
        backgroundColor: color.muted,
        borderRadius: radius[3],
        display: "flex",
        gap: space[4],
        insetBlockEnd: space[4],
        paddingBlock: space[2],
        paddingInline: space[3],
        position: "absolute",
    },

    // calendar
    fill: {
        flexGrow: 1,
        minHeight: 0,
        padding: space[2],
    },
});
