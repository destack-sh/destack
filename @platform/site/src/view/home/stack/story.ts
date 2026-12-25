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

/** The welcome page, in Markdown: what Destack is and the software it holds, then moving in. */
export const welcome = `> [!NOTE]
> Destack is an **open-source software engine** for building and deploying general purpose software in one unified system, much like what Unreal Engine is for games.

Rewrite and unify all your software into **your personal software stack** that you can own, without any of the traditional hassle of ownership.

_Your_ entire Destack - your own superapp, your personal context, your standardised apps, your custom tools - can run on a _single_ machine wherever you want: on your laptop, or on your server, or on our cloud.
Destack is designed for software along the full spectrum of durability and customisation:

1. **"Category 1"**: Durable, pre-made, maybe lightly customised (e.g., projects, docs, tasks, chat)
2. **"Category 2"**: Durable, custom made (e.g., internal tools, a dashboard for your shop)
3. **"Category 3"**: Ephemeral, pre-made (e.g., a poll, a booking page, a sign-up sheet)
4. **"Category 4"**: Ephemeral, custom made (e.g., a one-off visualisation, an artifact your agent makes)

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

/** A person you know: the name, role, address and hue. */
export type Contact = readonly [name: string, role: string, address: string, hue: Hue];

/** The people you work with, by name. */
export const contacts: readonly Contact[] = [
    ["Anna Keller", "Head of design", "anna@studio.example", "pink"],
    ["Ben Osei", "Freelance developer", "ben@osei.example", "blue"],
    ["Carla Rossi", "Client, Rossi Interiors", "carla@rossi.example", "orange"],
    ["Emil Brandt", "Film editor", "emil@brandt.example", "green"],
    ["Emma Lind", "Accountant", "emma@lind.example", "cyan"],
    ["Jonas Weber", "Client, Weber Bikes", "jonas@weber.example", "purple"],
    ["Mira Sander", "Illustrator", "mira@sander.example", "yellow"],
];

/** A block of your week: its day, start and end hours, title, and whether it is bookable. */
export type WeekBlock = readonly [
    day: number,
    start: number,
    end: number,
    title: string,
    isBookable: boolean,
];

/** The blocks of your week for a task. */
const WORK: ReadonlySet<string> = new Set(["Notes", "First app", "Clients"]);

/** Your week, Monday to Friday. */
export const week: readonly WeekBlock[] = [
    [0, 9, 11, "Focus", false],
    [0, 12.5, 13.5, "Run", false],
    [0, 14, 15, "Notes", false],
    [0, 15.5, 16.5, "Bookable", true],
    [1, 9, 11, "Focus", false],
    [1, 14, 15.5, "First app", false],
    [1, 15.5, 16.5, "Bookable", true],
    [2, 9, 11, "Focus", false],
    [2, 13, 14, "Bookable", true],
    [2, 15, 16, "Clients", false],
    [3, 10, 12, "Focus", false],
    [3, 12.5, 13.5, "Run", false],
    [3, 16, 17, "Bookable", true],
    [4, 9, 11, "Focus", false],
    [4, 11, 12, "Bookable", true],
    [4, 16, 17, "Weekly review", false],
];

/** A mail: its sender, subject, preview, when it came, and whether it is unread. */
export type Email = readonly [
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
    readonly mails: readonly Email[];
    /** The mail the tools you moved off send once your agent cancels them, newest first. */
    readonly cancellations: readonly Email[];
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
            ["TASK-1", "Bring my mail", "done", "F", "cyan", -1, "Move in"],
            ["TASK-2", "Import my tasks", "done", "A", "purple", 0, "Move in"],
            ["TASK-3", "Move my notes from Notion", "started", "A", "purple", 1, "Move in"],
            ["TASK-4", "Connect my agent", "done", "F", "cyan", 0, "Move in"],
            ["TASK-5", "Make my first app", "review", "F", "cyan", 2, "Move in"],
            ["TASK-6", "Move my clients in", "todo", "F", "cyan", 3, "Move in"],
            ["TASK-7", "Cancel my legacy SaaS", "todo", "A", "purple", 4, null],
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
                color: isBookable ? "green" : WORK.has(title) ? "orange" : "cyan",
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
