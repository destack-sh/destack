import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { LocalTextBuffer, RICH_TEXT, TextSchema } from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { JsonValue } from "@destack/schema";
import type { CanvasForm, CanvasShape, CanvasStyle } from "@destack/ui/canvas";
import type { Hue } from "@destack/style";
import { ObjectMention } from "./mention";
import type {
    Author,
    Change,
    Contact,
    Email,
    Event,
    ObjectType,
    Page,
    Sighting,
    Task,
    TaskState,
} from "./object";
import type { Backup } from "./demo";
import type { SpaceContents } from "./space";
import { type Story, wallTimeOf } from "./story";

/** Render a message in the reader's language. */
type Render = (message: Message) => string;

/** A mention in a page's Markdown, such as @[contact:anna]. */
const MENTION = /@\[(page|task|email|event|contact|sighting):([\w-]+)\]/gu;

/** The logos of the assistants, by contact. */
const MARKS: Readonly<Record<string, IconName>> = {
    claude: "logo/claude",
    chatgpt: "logo/openai",
};

/** The people you work with, you and your assistants first. */
const CONTACTS: readonly (readonly [
    id: string,
    name: string,
    role: Message,
    address: string,
    hue: Hue,
])[] = [
    ["florian", "Florian", t.context("label")`That's you`, "florian@destack.example", "cyan"],
    ["claude", "Claude", t.context("label")`Assistant`, "", "orange"],
    ["chatgpt", "ChatGPT", t.context("label")`Assistant`, "", "gray"],
    ["anna", "Anna Keller", t.context("label")`Head of design`, "anna@studio.example", "pink"],
    ["ben", "Ben Osei", t.context("label")`Freelance developer`, "ben@osei.example", "blue"],
    [
        "carla",
        "Carla Rossi",
        t.context("label")`Client, Rossi Interiors`,
        "carla@rossi.example",
        "orange",
    ],
    ["emil", "Emil Brandt", t.context("label")`Film editor`, "emil@brandt.example", "green"],
    ["emma", "Emma Lind", t.context("label")`Accountant`, "emma@lind.example", "cyan"],
    [
        "jonas",
        "Jonas Weber",
        t.context("label")`Client, Weber Bikes`,
        "jonas@weber.example",
        "purple",
    ],
    ["mira", "Mira Sander", t.context("label")`Illustrator`, "mira@sander.example", "red"],
];

/** Your tasks, by their key. */
const TASKS: readonly (readonly [
    id: string,
    title: Message,
    state: TaskState,
    assignee: string,
    due: number,
])[] = [
    ["TASK-3", t.context("title")`Move my notes from Notion`, "started", "chatgpt", 1],
    ["TASK-8", t.context("title")`New logo for Weber Bikes`, "started", "anna", 2],
    ["TASK-5", t.context("title")`Make my first app`, "review", "florian", 2],
    ["TASK-6", t.context("title")`Move my clients in`, "todo", "florian", 3],
    ["TASK-7", t.context("title")`Cancel my legacy SaaS`, "todo", "claude", 4],
    ["TASK-9", t.context("title")`Send the invoices`, "todo", "emma", 4],
    ["TASK-1", t.context("title")`Bring my mail`, "done", "florian", -1],
    ["TASK-2", t.context("title")`Import my tasks`, "done", "chatgpt", 0],
    ["TASK-4", t.context("title")`Connect my agent`, "done", "florian", 0],
];

/** Your mail, newest first. */
const EMAILS: readonly (readonly [
    id: string,
    sender: string,
    subject: Message,
    body: Message,
    day: number,
    time: string,
])[] = [
    [
        "mail-logo",
        "Jonas Weber",
        t.context("title")`Our new logo`,
        t`Hi Florian, we looked at the three drafts again and everyone likes the second one. Could Anna make the wheel a bit rounder? Then we print the first frames next week. Jonas`,
        0,
        "09:58",
    ],
    [
        "mail-table",
        "Carla Rossi",
        t.context("title")`Photos of the oak table`,
        t`The table is ready and it looks wonderful in the morning light. Would Emil have time to film in the workshop on Wednesday? Carla`,
        0,
        "09:02",
    ],
    [
        "mail-moved",
        "Destack",
        t.context("title")`Your mail moved in`,
        t`Every folder and label is in Mail now.`,
        0,
        "08:58",
    ],
    [
        "mail-year",
        "Emma Lind",
        t.context("title")`Receipts for the year`,
        t`Two receipts are still missing: the camera and the train to Milan. Send them when you find them, no rush before Friday. Emma`,
        -3,
        "",
    ],
    [
        "mail-cover",
        "Mira Sander",
        t.context("title")`First sketches for the cover`,
        t`Three directions attached. My favourite is the one with the fox. Mira`,
        -4,
        "",
    ],
    [
        "mail-notion",
        "Notion",
        t.context("title")`Your export is ready`,
        t`Download your workspace export.`,
        -4,
        "",
    ],
    [
        "mail-hetzner",
        "Hetzner",
        t.context("title")`Your invoice`,
        t`Your invoice is ready to download.`,
        -5,
        "",
    ],
];

/** The tools you moved off, which confirm once your agent cancels them. */
const CANCELLED = [
    "Notion",
    "Linear",
    "Miro",
    "Slack",
    "Superhuman",
    "Calendly",
    "Airtable",
    "Zapier",
    "Vercel",
] as const;

/** Your week: each event's day, start and end hour, and title. */
const EVENTS: readonly (readonly [
    id: string,
    day: number,
    start: number,
    end: number,
    title: Message,
    hue: Hue,
])[] = [
    ["focus-1", 0, 9, 11, t.context("title")`Focus`, "cyan"],
    ["run-1", 0, 12.5, 13.5, t.context("title")`Run`, "green"],
    ["call-weber", 0, 14, 15, t.context("title")`Call with Weber Bikes`, "orange"],
    ["focus-2", 1, 9, 11, t.context("title")`Focus`, "cyan"],
    ["app", 1, 14, 15.5, t.context("title")`Try the new app`, "purple"],
    ["film", 2, 9.5, 12, t.context("title")`Film the oak table`, "orange"],
    ["clients", 2, 15, 16, t.context("title")`Move clients`, "cyan"],
    ["focus-3", 3, 10, 12, t.context("title")`Focus`, "cyan"],
    ["run-2", 3, 12.5, 13.5, t.context("title")`Run`, "green"],
    ["bookkeeping", 4, 9, 10, t.context("title")`Books with Emma`, "yellow"],
    ["review", 4, 16, 17, t.context("title")`Weekly review`, "cyan"],
    ["kickoff", -27, 14, 15, t.context("title")`Weber Bikes, first call`, "orange"],
    ["sketches", -25, 10, 11, t.context("title")`Sketches with Anna`, "pink"],
    ["run-3", -24, 12.5, 13.5, t.context("title")`Run`, "green"],
    ["cover", -20, 11, 12, t.context("title")`Cover with Mira`, "yellow"],
    ["drafts", -18, 15, 16, t.context("title")`Three drafts`, "orange"],
    ["books-november", -17, 9, 10, t.context("title")`Books with Emma`, "yellow"],
    ["workshop", -13, 9, 12, t.context("title")`Visit the workshop`, "orange"],
    ["run-4", -12, 12.5, 13.5, t.context("title")`Run`, "green"],
    ["cut", -10, 14, 16, t.context("title")`Cut the film with Emil`, "purple"],
    ["dinner", -6, 19, 22, t.context("title")`Dinner with Ben`, "pink"],
];

/** Your pages: each emoji, title and text in Markdown. */
const PAGES: readonly (readonly [id: string, emoji: string, title: Message, body: Message])[] = [
    [
        "welcome",
        "🏡",
        t.context("title")`Welcome to your Destack`,
        t`> [!NOTE]
> Destack is an **open-source software engine** for building and deploying general purpose software in one unified system, much like what Unreal Engine is for games.

Rewrite and unify all your software into **your personal software stack** that you can own, without any of the traditional hassle of ownership.

## Move in

- [x] @[task:TASK-1]
- [x] @[task:TASK-2]
- [x] @[task:TASK-4]
- [ ] @[task:TASK-3]
- [ ] @[task:TASK-6]

This page is yours to edit. Type / for blocks, or @ to mention anything.
`,
    ],
    [
        "weber",
        "🚲",
        t.context("title")`Weber Bikes`,
        t`@[contact:jonas] builds city bikes in Winterthur, forty a month.

## Agreed

- Logo first, then the frames
- @[contact:anna] draws, @[contact:mira] illustrates the catalogue
- Print the first frames next week

## Open

- [ ] @[task:TASK-8]
- [ ] Choose the green
- [ ] Prices for the catalogue

> Make the wheel rounder. Always make the wheel rounder.
`,
    ],
    [
        "observing",
        "🔭",
        t.context("title")`Observing plan`,
        t`Thursday looks clear: @[event:clear-night].

1. **Orion** at nine, bare eyes first
2. **Jupiter** at ten, with the small telescope
3. **Pleiades** whenever, they are worth it

## Bring

- [x] Red torch
- [ ] Hot chocolate
- [ ] A second pair of gloves
`,
    ],
    [
        "books",
        "📚",
        t.context("title")`Books to read`,
        t`## Next

- [ ] The Left Hand of Darkness
- [ ] A Pattern Language
- [ ] The Design of Everyday Things

## Read

- [x] Dune
- [x] The Hitchhiker's Guide to the Galaxy
`,
    ],
];

/** The objects linked at first. */
const LINKS: SpaceContents["links"] = [
    ["TASK-8", "jonas"],
    ["TASK-8", "mail-logo"],
    ["TASK-8", "weber"],
    ["weber", "jonas"],
    ["mail-logo", "jonas"],
    ["call-weber", "jonas"],
    ["TASK-6", "anna"],
    ["mail-table", "carla"],
    ["film", "carla"],
    ["film", "emil"],
    ["TASK-9", "emma"],
    ["bookkeeping", "emma"],
    ["mail-cover", "mira"],
    ["orion", "clear-night"],
    ["orion", "observing"],
    ["orion", "anna"],
    ["jupiter", "clear-night"],
    ["observing", "clear-night"],
    ["TASK-5", "observing"],
];

/** The activity at first. */
const CHANGES: readonly (readonly [
    object: string,
    by: Author,
    text: Message,
    isComment: boolean,
    reactions?: Change["reactions"],
])[] = [
    ["TASK-8", "florian", t`created this from an email`, false],
    ["TASK-8", "claude", t`linked the page Weber Bikes`, false],
    ["TASK-8", "florian", t`second draft, rounder wheel please`, true, { "🚲": 3, "👍": 1 }],
    ["TASK-5", "claude", t.context("label")`built Observatory`, false],
    ["TASK-5", "claude", t`done, have a look at the stars`, true, { "🔭": 2 }],
    ["TASK-6", "chatgpt", t`assigned this to you`, false],
    ["TASK-3", "chatgpt", t`moved 214 of 380 pages`, false],
    ["TASK-7", "florian", t`asked Claude to do this`, false],
    ["orion", "claude", t`added this to Calendar`, false],
    ["orion", "florian", t`Anna, bring the big telescope`, true],
    ["clear-night", "chatgpt", t`added this from the weather`, false],
];

/** The look of the canvas's shapes. */
const LOOK: CanvasStyle = {
    color: "gray",
    background: "gray",
    fill: "semi",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    verticalAlign: "middle",
    opacity: 1,
};

/** Read the contents of the demo's space in the week of a story, in the reader's language. */
export function contentsOf(story: Story, render: Render): SpaceContents {
    // write each page's text
    const pages = PAGES.map(([id, emoji, title, body]): Page => ({
        type: "page",
        id,
        emoji,
        title: render(title),
        body: bufferOf(render(body)),
    }));

    return {
        pages,
        texts: new Map(pages.map(({ id, body }) => [id, body.read()])),
        tasks: TASKS.map(([id, title, state, assignee, due]): Task => ({
            type: "task",
            id,
            title: render(title),
            state,
            assignee,
            due: story.date(due),
            description: "",
        })),
        emails: EMAILS.map(([id, sender, subject, body, day, time]): Email => ({
            type: "email",
            id,
            title: render(subject),
            sender,
            body: render(body),
            day: story.date(day),
            time,
            isUnread: day === 0,
            isArchived: false,
            replies: [],
        })),
        events: eventsOf(story, render),
        contacts: CONTACTS.map(([id, name, role, address, hue]): Contact => ({
            type: "contact",
            id,
            title: name,
            role: render(role),
            address,
            hue,
            mark: MARKS[id] ?? null,
        })),
        sightings: [
            sightingOf("orion", t.context("title")`Orion`, t`bare eyes, then binoculars`, 21),
            sightingOf("jupiter", t.context("title")`Jupiter`, t`four moons, small telescope`, 22),
            sightingOf("pleiades", t.context("title")`Pleiades`, t`most people count six`, 23),
        ],
        shapes: shapesOf(render),
        links: LINKS,
        changes: CHANGES.map(([object, by, text, isComment, reactions], index): Change => ({
            id: `change-${String(index)}`,
            object,
            by,
            text: render(text),
            isComment,
            reactions: reactions ?? {},
        })),
    };

    /** Plan a sighting on the clear night. */
    function sightingOf(id: string, title: Message, note: Message, hour: number): Sighting {
        return {
            type: "sighting",
            id,
            title: render(title),
            note: render(note),
            at: story.at(3, wallTimeOf(hour)),
        };
    }
}

/** Make the backups of a space at first: this morning's, last night's and last week's. */
export function backupsOf(story: Story, contents: SpaceContents): readonly Backup[] {
    // leave out today's mail
    const night = {
        ...contents,
        emails: contents.emails.filter(({ time }) => time === ""),
        tasks: contents.tasks.map((task) =>
            task.id === "TASK-1" ? { ...task, state: "started" as const } : task,
        ),
    };

    return [
        { at: story.at(0, wallTimeOf(10)), contents },
        { at: story.at(-1, wallTimeOf(22)), contents: night },
        {
            at: story.at(-7, wallTimeOf(22)),
            contents: {
                ...night,
                tasks: night.tasks.slice(0, 5),
                pages: contents.pages.slice(0, 2),
                sightings: [],
            },
        },
    ];
}

/** Write the emails that confirm the cancelled tools. */
export function cancellationsOf(story: Story, render: Render): readonly Email[] {
    return CANCELLED.map((sender): Email => ({
        type: "email",
        id: `cancelled-${sender}`,
        title: render(t.context("title")`Your subscription is cancelled`),
        sender,
        body: render(t`We are sorry to see you go.`),
        day: story.date(0),
        time: "10:35",
        isUnread: true,
        isArchived: false,
        replies: [],
    }));
}

/** Read a text in Markdown into a buffer to edit, its mentions as nodes. */
export function bufferOf(markdown: string): LocalTextBuffer {
    // read the blocks, their mentions linked
    const linked = markdown.replaceAll(MENTION, (_, type: ObjectType, id: string) =>
        ObjectMention.markdown(type, id),
    );
    const buffer = new LocalTextBuffer(TextSchema.of(...RICH_TEXT));
    const spans = buffer.schema.flatten(Markdown.parse(linked));

    // write each span at the end, then the marks
    buffer.edit((transaction) => {
        const marked: (readonly [from: number, to: number, name: string, mark: JsonValue])[] = [];
        for (const span of spans) {
            const at = transaction.rope.length;
            transaction.change({
                from: at,
                to: at,
                insert: "text" in span ? span.text : span.node,
            });
            for (const [name, mark] of Object.entries("text" in span ? (span.marks ?? {}) : {})) {
                marked.push([at, transaction.rope.length, name, mark]);
            }
        }
        for (const [from, to, name, mark] of marked) {
            transaction.mark(from, to, buffer.schema.markType(name), mark);
        }
    });

    return buffer;
}

/** Read your week's events: over whole days, then over hours. */
function eventsOf(story: Story, render: Render): readonly Event[] {
    return [
        {
            type: "event",
            id: "move-in",
            title: render(t.context("title")`Move in`),
            color: "yellow",
            span: { start: story.date(0), end: story.date(4) },
        },
        {
            type: "event",
            id: "clear-night",
            title: render(t.context("title")`Clear night`),
            color: "cyan",
            span: { start: story.date(3), end: story.date(3) },
        },
        ...EVENTS.map(([id, day, start, end, title, color]): Event => ({
            type: "event",
            id,
            title: render(title),
            color,
            span: {
                start: story.at(day, wallTimeOf(start)),
                end: story.at(day, wallTimeOf(end)),
            },
        })),
    ];
}

/** Place a shape of the canvas. */
function shape(
    id: string,
    x: number,
    y: number,
    label: string,
    form: CanvasForm,
    look: Partial<CanvasStyle> = {},
): CanvasShape {
    return {
        id,
        parent: null,
        x,
        y,
        rotation: 0,
        isLocked: false,
        style: { ...LOOK, ...look },
        label,
        form,
    };
}

/** Draw the plan of the Weber Bikes catalogue: its steps, arrows, a note and marks by hand. */
function shapesOf(render: Render): readonly CanvasShape[] {
    // size the steps
    const box: CanvasForm = {
        kind: "box",
        width: 170,
        height: 76,
        outline: "rectangle",
        radius: 8,
    };

    /** Join two shapes with an arrow. */
    const arrow = (id: string, from: string, to: string): CanvasShape =>
        shape(id, 0, 0, "", {
            kind: "arrow",
            start: { kind: "bound", shape: from, anchor: { x: 0.5, y: 0.5 } },
            end: { kind: "bound", shape: to, anchor: { x: 0.5, y: 0.5 } },
            bend: 0,
            route: "arc",
            startHead: "none",
            endHead: "arrow",
        });

    return [
        shape(
            "headline",
            0,
            -96,
            render(t.context("title")`Weber Bikes catalogue`),
            { kind: "text", width: 420 },
            { text: "large", align: "start", verticalAlign: "top" },
        ),
        shape(
            "marker",
            0,
            -58,
            "",
            { kind: "stroke", points: WAVE, isClosed: false, pen: "highlighter" },
            { color: "yellow" },
        ),
        shape("logo", 0, 0, "", {
            kind: "embed",
            width: 190,
            height: 88,
            object: ObjectMention.reference("task", "TASK-8"),
        }),
        shape("frames", 250, 0, render(t.context("title")`Print the frames`), box, {
            color: "blue",
            background: "blue",
        }),
        shape("photos", 250, 150, render(t.context("title")`Photos`), box, {
            color: "purple",
            background: "purple",
        }),
        shape("print", 500, 75, render(t.context("title")`Catalogue`), box, {
            color: "orange",
            background: "orange",
        }),
        shape(
            "remark",
            0,
            140,
            render(t.context("label")`rounder wheel!`),
            { kind: "note", width: 150, height: 110 },
            { color: "yellow", background: "yellow", fill: "solid" },
        ),
        arrow("logo-frames", "logo", "frames"),
        arrow("frames-print", "frames", "print"),
        arrow("photos-print", "photos", "print"),
    ];
}

/** The points of a highlighter stroke under the headline, as x, y and pressure. */
const WAVE: readonly number[] = Array.from({ length: 28 }, (_, index) => [
    index * 10,
    Math.round(3 * Math.sin(index / 4)),
    0.5,
]).flat();
