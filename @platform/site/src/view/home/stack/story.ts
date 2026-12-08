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

/** The days the books trail the week, so early in a month the receipts are the month before's. */
const BOOKS_LAG = 10;

/** The welcome page, in Markdown: what Destack is, where it runs, what it holds, then moving in. */
export const welcome = `> [!NOTE]
> Destack is an **open-source software engine** for building and deploying general purpose applications, much like what Unreal Engine is for games.

Think **GitHub + NPM + Convex + Vercel + Sentry in one**, with all the boring decisions already made: auth, migrations, services, multiplayer, workflows, telemetry, testing, and hosting.

Destack **standardises software production and deployment**:

1. **Build first-class custom software** with your AI, in a standardised pipeline.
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

/** This morning's receipt from Figma, in Markdown. */
export const receipt = `Thanks for your payment.

| Item | Amount |
| :-- | --: |
| Professional plan, 1 editor | $15.00 |
| Tax | $0.00 |
| **Total** | **$15.00** |

Paid with the card ending 4242.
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

/** A message in the books channel: who wrote it, when, and what they said. */
export type Message = readonly [author: "Florian" | "Agent" | "Mia", time: string, text: string];

/** The messages in the books channel you share with Mia, your accountant. */
export const messages: readonly Message[] = [
    ["Mia", "09:12", "Could you send last month's receipts before Friday?"],
    ["Agent", "09:13", "Matched 14 of 16 to the bank. Figma's and a **$19** charge are missing."],
    ["Agent", "09:40", "The $19 is a Notion add-on. Filed it under software."],
    ["Florian", "10:02", "Thanks. Figma's should come in by mail today."],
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
    [0, 11.5, 12, "Call · Kai", false],
    [0, 12.5, 13.5, "Run", false],
    [0, 14, 15, "Booking fix · #12", false],
    [0, 15.5, 16.5, "Bookable", true],
    [1, 9, 11, "Focus", false],
    [1, 11.5, 12.5, "Lunch · Jonas", false],
    [1, 14, 15.5, "Estimate · #14", false],
    [1, 15.5, 16.5, "Bookable", true],
    [2, 9, 11, "Focus", false],
    [2, 11, 12, "Booking review", false],
    [2, 13, 14, "Bookable", true],
    [2, 15, 16, "Receipts · #16", false],
    [3, 8.5, 9.5, "Passport · #17", false],
    [3, 10, 12, "Focus", false],
    [3, 12.5, 13.5, "Run", false],
    [3, 16, 17, "Bookable", true],
    [4, 9, 10, "Invoices · #13", false],
    [4, 11, 12, "Bookable", true],
    [4, 13, 14, "Accounts · Mia", false],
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
    /** The month the books close, such as October. */
    readonly month: string;

    /** Your tasks, yours and your agent's. */
    readonly tasks: readonly Task[];
    /** The mail in the inbox, newest first. */
    readonly mails: readonly Mail[];
    /** Your week as calendar events, the free times your booking page offers in the background. */
    readonly events: readonly CalendarEvent[];

    /** Tell the story in the week of a Monday, its times in a time zone. */
    constructor(monday: PlainDate, zone: string) {
        // stand at the Monday morning
        this.monday = monday;
        this.zone = zone;
        this.now = this.at(0, NOW);

        // date the tasks within the week, the receipts and invoices in the month the books close
        this.month = this.monthName(-BOOKS_LAG);
        const { month } = this;
        this.tasks = [
            ["#12", "Ship the booking fix", "done", "F", "cyan", 0, "Booking"],
            ["#14", "Estimate the booking app's phase 2", "started", "F", "cyan", 2, "Booking"],
            ["#16", `Match ${month}'s receipts`, "review", "A", "purple", 3, "Books"],
            ["#13", `Invoice ${month}`, "todo", "F", "cyan", 4, "Books"],
            ["#15", "Draft the reply to Jonas", "todo", "A", "purple", 1, null],
            ["#17", "Renew my passport", "todo", "F", "cyan", 3, null],
            ["#18", "Find out what the £19 charge is", "todo", "A", "purple", 4, "Books"],
            ["#19", "Cancel the subscriptions I don't use", "todo", "F", "cyan", 7, null],
        ];

        // date the inbox: this morning's mail by its time, older mail by its day
        const ticket = this.label(5, { weekday: "long", day: "numeric", month: "long" }, "en-GB");
        this.mails = [
            [
                "Figma",
                "Your receipt from Figma",
                "Professional plan, 1 editor, monthly",
                "10:14",
                true,
            ],
            [
                "Jonas Weber",
                "Saturday?",
                "Are you in? We'd leave at 8 and be back by dinner.",
                "09:31",
                true,
            ],
            [
                "Mia Sørensen",
                `${month} receipts`,
                "Could you send them before Friday? I'll file the return next week.",
                "08:52",
                false,
            ],
            [
                "GitHub",
                "[booking] Fix double booking (#48)",
                "Merged into main by florian",
                this.label(0),
                false,
            ],
            [
                "Stripe",
                "Your payout is on its way",
                `It arrives in your account on ${this.label(1)}`,
                this.label(0),
                false,
            ],
            [
                "Kai Brandt",
                "Onboarding sketch",
                "No rush, but I'd love your take before I build it.",
                this.label(-1),
                false,
            ],
            [
                "Hetzner",
                `Invoice for ${this.monthName(0, -1)}`,
                "Your invoice is ready to download",
                this.label(-3),
                false,
            ],
            [
                "Vercel",
                "Failed production deployment",
                "booking: the build failed on main",
                this.label(-3),
                false,
            ],
            ["Notion", "Your receipt from Notion", "Plus plan, monthly", this.label(-4), false],
            ["Trainline", "Your e-ticket", `Return, ${ticket}, 08:04`, this.label(-5), false],
        ];

        // put the week's blocks on the calendar, the bookable ones behind the rest
        this.events = [
            {
                key: "books",
                title: "Books close Friday",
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
