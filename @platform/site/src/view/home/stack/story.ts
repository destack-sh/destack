import type { Hue } from "@destack/style";
import { PlainDate, PlainTime, TimeZone } from "@destack/schema";
import type { CalendarEvent } from "@destack/ui/event-calendar";
import { type Accessor, createContext, useContext } from "@destack/view";

/** The language the products in the story write their dates in, the site's own. */
const TAG = "en-US";

/** A date as most of the story's products write it, such as Oct 22. */
const SHORT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

/** The time the story stands at on its Monday, after the morning's mail and messages. */
const NOW = PlainTime.parse("10:36");

/** The welcome page, in Markdown: what Destack is, where it runs, what it holds, then moving in. */
export const welcome = `> [!NOTE]
> Destack is an **open-source software engine** for building and deploying general purpose applications, much like what Unreal Engine is for games.

Think **GitHub + NPM + Convex + Vercel + Sentry in one**, with all the boring decisions already made: auth, migrations, services, multiplayer, workflows, telemetry, testing, and hosting.

Basically, Destack is everything you need for **your personal, portable Claude Artifacts** style suite of horizontal and vertical software, premade and custom.
To unify software, Destack **standardises software production and deployment**:

1. **Build first-class custom software** with your AI in a standardised pipeline.
2. **Integrate every app and agent**: one account, one database, no walls.
3. **Control your whole stack**: your data, context and code, on any machine you choose.

## Where your Destack runs

_Your_ entire Destack - your own superapp, your personal context, your standardised apps, your custom tools - runs on a _single_ machine wherever you want: on your laptop, or on your server, or on our cloud.

| Where | What runs there |
| :-- | :-- |
| Destack cloud | your space, always on |
| This laptop | a local copy, also offline |
| Your own server | one command away |

## Every kind of software

Destack integrates software along the matrix of durability and customisation:

1. **"Category 1"**: Durable, pre-made, maybe lightly customised (e.g., docs and tasks like Notion and Linear)
2. **"Category 2"**: Durable, custom made (e.g., internal tools, a dashboard for your shop)
3. **"Category 3"**: Ephemeral, pre-made (e.g., a poll, a booking page, a sign-up sheet)
4. **"Category 4"**: Ephemeral, custom made (e.g., a one-off visualisation, an artifact your agent makes)

The Destack comprises both the platform core for building malleable software _and_ standard apps for common use cases (like Notion or Linear).
All apps built on Destack get the advantages of standardisation and integration out of the box and are thus fully hackable and programmable by your agents.

## Move in

Moving in to your Destack is a single prompt - just ask your agent:

\`\`\`md
Set up my Destack: https://destack.me
\`\`\`

- [x] Bring my mail
- [x] Import my tasks
- [x] Connect my agent
- [x] Use and customise the built-in apps
- [x] Make my first app
- [ ] Move my clients in
`;

/** A task's state, from not started to done. */
export type TaskState = "todo" | "started" | "review" | "done";

/** A task: its key, title, state, owner, owner's colour, the day it is due, and its project. */
export type Task = readonly [
    id: string,
    title: string,
    state: TaskState,
    owner: string,
    tint: Hue,
    due: number,
    project: string | null,
];

/** A message in the move-in channel: who wrote it, when, and what they said. */
export type Message = readonly [author: "Florian" | "Claude", time: string, text: string];

/** The messages in the channel you move in with your agent. */
export const messages: readonly Message[] = [
    ["Claude", "09:12", "Your Linear tasks are in Tasks, with their projects and states."],
    ["Claude", "09:13", "Your Notion pages are next, then the databases."],
    ["Florian", "09:40", "Leave the archive in Notion, I'll export it myself."],
    ["Claude", "09:41", "Ok, I'll skip the archive."],
    ["Florian", "10:02", "What do the three people I invited cost?"],
    ["Claude", "10:02", "Nothing. Your space bills compute, storage and requests, not seats."],
    ["Florian", "10:03", "And getting my data out again?"],
    ["Claude", "10:03", "Also free. Data in and out costs nothing."],
];

/** A block of your week: its day, start and end hours, title, and whether it is bookable. */
export type WeekBlock = readonly [
    day: number,
    start: number,
    end: number,
    title: string,
    isBookable: boolean,
];

/** Your week, Monday to Friday. */
export const week: readonly WeekBlock[] = [
    [0, 9, 11, "Focus", false],
    [0, 12.5, 13.5, "Run", false],
    [0, 14, 15, "Notes · #3", false],
    [0, 15.5, 16.5, "Bookable", true],
    [1, 9, 11, "Focus", false],
    [1, 14, 15.5, "First app · #5", false],
    [1, 15.5, 16.5, "Bookable", true],
    [2, 9, 11, "Focus", false],
    [2, 13, 14, "Bookable", true],
    [2, 15, 16, "Clients · #6", false],
    [3, 10, 12, "Focus", false],
    [3, 12.5, 13.5, "Run", false],
    [3, 16, 17, "Bookable", true],
    [4, 9, 11, "Focus", false],
    [4, 11, 12, "Bookable", true],
    [4, 16, 17, "Weekly review", false],
];

/** How far along a piece is: learning its notes, polishing it, or ready to play. */
export type PieceState = "learning" | "polishing" | "ready";

/** A piece you practise: its title, composer, bars you can play of all, state, and tempo. */
export type Piece = readonly [
    title: string,
    composer: string,
    bars: number,
    total: number,
    state: PieceState,
    tempo: number,
    target: number,
];

/** The pieces on your piano app, the one you work on most first. */
export const pieces: readonly Piece[] = [
    ["Clair de lune", "Debussy", 26, 72, "learning", 44, 66],
    ["Gymnopédie No. 1", "Satie", 78, 78, "polishing", 64, 72],
    ["Arabesque No. 1", "Debussy", 12, 107, "learning", 60, 96],
    ["Prelude in E minor", "Chopin", 25, 25, "ready", 56, 56],
];

/** A block of today's practice: what to play, for how many minutes, and whether it is done. */
export type Drill = readonly [focus: string, minutes: number, isDone: boolean];

/** Today's practice, in the order you play it. */
export const drills: readonly Drill[] = [
    ["Scales and arpeggios, hands together", 10, true],
    ["Clair de lune, bars 15 to 26 at 44", 25, false],
    ["Arabesque, bars 1 to 12, hands apart", 20, false],
];

/** A note from your teacher: the piece and bars it is about, and what to do. */
export type Note = readonly [piece: string, bars: string, text: string];

/** Your teacher's notes from the last lesson, the newest first. */
export const notes: readonly Note[] = [
    ["Clair de lune", "bars 15–26", "Slow down, and pedal less."],
    ["Arabesque No. 1", "bars 1–4", "Let the triplets float against the left hand."],
];

/** The minutes you practised on each of the last seven days, today last. */
export const practice: readonly number[] = [25, 40, 0, 30, 45, 20, 35];

/** A mail: its sender, subject, preview, when it came, and whether it is unread. */
export type Mail = readonly [
    sender: string,
    subject: string,
    preview: string,
    time: string,
    isUnread: boolean,
];

/** The week the home page's apps tell, from its Monday morning, with every date in it. */
export class Story {
    /** The Monday the story plays on. */
    readonly monday: PlainDate;
    /** The time zone the story's times run in. */
    readonly zone: string;
    /** The instant the story stands at: the Monday at 10:36. */
    readonly now: number;

    /** Your tasks, yours and your agent's. */
    readonly tasks: readonly Task[];
    /** The mail in the inbox, newest first. */
    readonly mails: readonly Mail[];
    /** The mail the tools you moved off send once your agent cancels them, newest first. */
    readonly cancellations: readonly Mail[];
    /** Your week as calendar events, the free times your booking page offers in the background. */
    readonly events: readonly CalendarEvent[];

    /** Tell the story in the week of a Monday, its times in a time zone. */
    constructor(monday: PlainDate, zone: string) {
        // stand at the Monday morning
        this.monday = monday;
        this.zone = zone;
        this.now = this.at(0, NOW);

        // date the moving in within the week, as the welcome page lists it
        this.tasks = [
            ["#1", "Bring my mail", "done", "F", "cyan", -1, "Move in"],
            ["#2", "Import my tasks", "done", "A", "purple", 0, "Move in"],
            ["#3", "Move my notes from Notion", "started", "A", "purple", 1, "Move in"],
            ["#4", "Connect my agent", "done", "F", "cyan", 0, "Move in"],
            ["#5", "Make my first app", "review", "F", "cyan", 2, "Move in"],
            ["#6", "Move my clients in", "todo", "F", "cyan", 3, "Move in"],
            ["#7", "Cancel the tools I moved off", "todo", "A", "purple", 4, null],
        ];

        // date the inbox: this morning's mail by its time, older mail by its day
        this.mails = [
            [
                "Destack",
                "3 people joined your space",
                "No seats to buy: you pay for what your apps run.",
                "09:58",
                true,
            ],
            [
                "Destack",
                "Welcome to your Destack",
                "Your space is ready at destack.app/@florian.",
                "09:02",
                true,
            ],
            [
                "Destack",
                "Your mail moved in",
                "Every folder and label is in Mail now.",
                "08:58",
                true,
            ],
            [
                "Linear",
                "Your export is ready",
                "Download your workspace export.",
                this.label(-3),
                false,
            ],
            [
                "Notion",
                "Your export is ready",
                "Download your workspace export.",
                this.label(-3),
                false,
            ],
            [
                "Anthropic",
                "Your Claude Max plan renewed",
                "Thanks for your payment.",
                this.label(-4),
                false,
            ],
            [
                "Hetzner",
                `Invoice for ${this.monthName(0, -1)}`,
                "Your invoice is ready to download",
                this.label(-4),
                false,
            ],
            [
                "OpenAI",
                "Your ChatGPT Plus plan renewed",
                "Thanks for your payment.",
                this.label(-5),
                false,
            ],
            [
                "OpenCode",
                "Your subscription renewed",
                "Thanks for your payment.",
                this.label(-6),
                false,
            ],
        ];
        this.cancellations = [
            ["Vercel", "Your subscription is cancelled", "Pro plan", "10:35", true],
            ["Zapier", "Your subscription is cancelled", "Professional plan", "10:35", true],
            ["Airtable", "Your subscription is cancelled", "Team plan", "10:35", true],
            ["Calendly", "Your subscription is cancelled", "Teams plan", "10:35", true],
            ["Superhuman", "Your subscription is cancelled", "Business plan", "10:35", true],
            ["Slack", "Your subscription is cancelled", "Pro plan", "10:34", true],
            ["Miro", "Your subscription is cancelled", "Business plan", "10:34", true],
            ["Linear", "Your subscription is cancelled", "Business plan", "10:34", true],
            ["Notion", "Your subscription is cancelled", "Business plan", "10:34", true],
        ];

        // put the week's blocks on the calendar, the bookable ones behind the rest
        this.events = [
            {
                key: "move",
                title: "Move in",
                start: monday,
                end: this.date(4),
                color: "yellow",
            },
            ...week.map(([day, start, end, title, isBookable], index): CalendarEvent => ({
                key: String(index),
                title: isBookable ? "Open slot" : title,
                start: this.at(day, wallTimeOf(start)),
                end: this.at(day, wallTimeOf(end)),
                color: isBookable ? "green" : title.includes(" · ") ? "orange" : "cyan",
                display: isBookable ? "background" : "auto",
            })),
        ];
    }

    /** Tell the story in the week of a day: its own week, or the next one on a weekend. */
    static of(today: PlainDate, zone: string): Story {
        // step back to Monday on a weekday, and on to the coming Monday at the weekend
        const weekday = PlainDate.dayOfWeek(today);
        const days = weekday >= 6 ? 8 - weekday : 1 - weekday;

        return new Story(PlainDate.add(today, { days }), zone);
    }

    /** Read a day of the story, counted from its Monday, such as -3 for the Friday before. */
    date(day: number): PlainDate {
        return PlainDate.add(this.monday, { days: day });
    }

    /** Read the instant of a wall time on a day of the story. */
    at(day: number, time: PlainTime): number {
        return TimeZone.instant(this.zone, this.date(day), time);
    }

    /** Write a day of the story as a product writes it, such as Oct 22 or Tuesday 21 October. */
    label(day: number, options: Intl.DateTimeFormatOptions = SHORT, tag: string = TAG): string {
        const format = new Intl.DateTimeFormat(tag, { ...options, timeZone: "UTC" });

        return format.format(this.#midnight(day));
    }

    /** Write the name of the month of a day, or of a month before or after it. */
    monthName(day: number, months = 0): string {
        const first = PlainDate.add(PlainDate.with(this.date(day), { day: 1 }), { months });

        return this.label(PlainDate.daysUntil(this.monday, first), { month: "long" });
    }

    /** Read the midnight of a day of the story in UTC, which keeps it on its own day. */
    #midnight(day: number): number {
        const date = this.date(day);

        return Date.UTC(PlainDate.year(date), PlainDate.month(date) - 1, PlainDate.day(date));
    }
}

/** The story the home page's figures tell, which moves to the reader's week once the page loads. */
export const StoryContext = createContext<Accessor<Story> | null>(null);

/** Read the story the home page tells, refusing a figure outside the home page. */
export function useStory(): Accessor<Story> {
    const story = useContext(StoryContext);
    if (story === null) {
        throw new TypeError("a home figure needs the home page's story around it");
    }

    return story;
}

/** Read an hour of the day as a wall time, such as 9.5 as 09:30. */
export function wallTimeOf(hour: number): PlainTime {
    const hours = String(Math.floor(hour)).padStart(2, "0");
    const minutes = String(Math.round((hour % 1) * 60)).padStart(2, "0");

    return PlainTime.parse(`${hours}:${minutes}`);
}
