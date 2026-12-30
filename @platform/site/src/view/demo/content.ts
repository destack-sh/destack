import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { LocalTextBuffer, RICH_TEXT, TextSchema } from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { CanvasForm, CanvasShape, CanvasStyle } from "@destack/ui/canvas";
import { type JsonValue, present } from "@destack/schema";
import type { Hue } from "@destack/style";
import type { PlanetSize } from "@destack/theme/planet";
import { ObjectMention } from "./mention";
import type {
    Art,
    Author,
    Change,
    Contact,
    Book,
    Entry,
    Workout,
    Email,
    Event,
    ObjectType,
    Page,
    Shelf,
    Task,
    TaskState,
} from "./object";
import type { Backup } from "./demo";
import type { SpaceContents } from "./space";
import { type Story, wallTimeOf } from "./story";

/** Render a message in the reader's language. */
type Render = (message: Message) => string;

/** A mention in a page's Markdown, such as @[task:TASK-6]. */
const MENTION = /@\[(page|task|email|event|contact|entry|workout|book):([\w-]+)\]/gu;

/** The people of the space: you and your agent. */
const CONTACTS: readonly (readonly [
    id: Author,
    name: string,
    role: Message,
    hue: Hue,
    mark: IconName | null,
])[] = [
    ["florian", "Florian", t.context("label")`That's you`, "cyan", null],
    ["claude", "Claude", t.context("label")`Agent`, "orange", "logo/claude"],
];

/** The work on Destack and this website, by its key. */
const TASKS: readonly (readonly [
    id: string,
    title: Message,
    state: TaskState,
    assignee: Author,
    due: number,
])[] = [
    ["TASK-5", t.context("title")`Redesign the website`, "started", "claude", 3],
    ["TASK-6", t.context("title")`Publish the essay`, "todo", "florian", 4],
    ["TASK-4", t.context("title")`Translate the website`, "review", "claude", 2],
    ["TASK-1", t.context("title")`Draw the icons`, "done", "claude", -1],
    ["TASK-2", t.context("title")`Redraw the planet`, "done", "claude", 0],
    ["TASK-3", t.context("title")`Draw the app emblems`, "done", "claude", 0],
];

/** The latest releases on GitHub: when each came out, and the first of its changes. */
const RELEASES: readonly (readonly [
    version: string,
    day: number,
    hour: number,
    changes: readonly string[],
])[] = [
    [
        "2026.12.206",
        -1,
        13.5,
        [
            "perf(@destack/machine): reuse SpacePartition.call in Origin",
            "feat(@destack/build): instrument BuildStore.host",
            "feat(@destack/machine): serve OriginPath.end in Origin",
        ],
    ],
    [
        "2026.12.204",
        -1,
        10,
        [
            "feat(@destack/installation): add relation guest to installation",
            "feat(@destack/machine): add SpaceProjector.guests",
        ],
    ],
    [
        "2026.12.202",
        -1,
        6.5,
        [
            "perf(@destack/object): share the types of ObjectType.compose across stores",
            "perf(@destack/build): share BuildLayer.lists in BuildStore",
        ],
    ],
];

/** The hours a release takes in the calendar. */
const RELEASE_HOURS = 0.5;

/** The first lines of the essay, in English as it is published. */
const ESSAY = `> Destack is an **open-source software engine** for general purpose application software, just like Unity and Unreal are engines for games.

To unify software, Destack **standardises software production and deployment**:

1. **Build first-class custom software**, with your AI in a standardised pipeline.
2. **Integrate every app and agent**: one account, one database, no walls.
3. **Control your whole stack**: your data, your context, your machine.

## The Software Engine

General purpose software is now hitting similar issues that games have long solved.
The principal components have ossified, but they're scattered and reconstituted a thousand different ways.
Now, _all_ software needs a proper "software engine".
`;

/** The rules for our icons, in English as `@destack/icon` publishes them. */
const DRAWING = `Draw each icon like a quick sketch by a good illustrator.
Keep only the lines that make the thing recognisable, like Picasso's bull.

1. Draw the shape most people already know.
2. Cut every line the icon still reads without, and keep every line it needs to read at a glance.
3. Draw it light, calm and simple, with clean curves.
4. Check it at 16 px, next to its siblings.
5. Give siblings the same detail, weight and viewpoint.
6. Build it from the parts of our own icons, never from another set's shapes.
`;

/** The time tracked on tasks: the day, then the hours it starts and ends, the first one running. */
const ENTRIES: readonly (readonly [
    task: string,
    day: number,
    start: number,
    end: number | null,
])[] = [
    ["TASK-5", 0, 9.75, null],
    ["TASK-2", 0, 8.5, 9.5],
    ["TASK-5", -1, 14, 16.25],
    ["TASK-2", -1, 10, 12.5],
    ["TASK-4", -2, 13, 15.5],
    ["TASK-1", -2, 9, 12],
    ["TASK-1", -3, 9.5, 12],
    ["TASK-3", -3, 13, 14.5],
    ["TASK-3", -5, 9, 11.5],
    ["TASK-1", -5, 12.5, 16],
    ["TASK-1", -6, 10, 12],
    ["TASK-3", -6, 13, 17],
];

/** The exercises, by name. */
const EXERCISES = {
    squat: t.context("label")`Squat`,
    deadlift: t.context("label")`Deadlift`,
    bench: t.context("label")`Bench press`,
    row: t.context("label")`Barbell row`,
    press: t.context("label")`Overhead press`,
    pullUp: t.context("label")`Pull-up`,
} as const;

/** The days of the workouts, from the one planned back over the last eight weeks. */
const WORKOUT_DAYS = { lower: 2, upper: 0, week: 7 } as const;

/** An example training log: the weights of each exercise by week, the next one first. */
const TRAINING = {
    lower: {
        title: t.context("title")`Lower body`,
        exercises: [
            [EXERCISES.squat, 5, 5, [95, 92.5, 90, 87.5, 87.5, 82.5, 80, 77.5, 72.5]],
            [EXERCISES.deadlift, 3, 5, [120, 117.5, 115, 110, 107.5, 107.5, 102.5, 100, 95]],
            [EXERCISES.press, 4, 6, [47.5, 45, 45, 42.5, 42.5, 40, 40, 37.5, 35]],
        ],
    },
    upper: {
        title: t.context("title")`Upper body`,
        exercises: [
            [EXERCISES.bench, 5, 5, [72.5, 70, 70, 67.5, 65, 65, 62.5, 60]],
            [EXERCISES.row, 4, 8, [65, 62.5, 60, 60, 57.5, 55, 55, 52.5]],
            [EXERCISES.pullUp, 3, 8, [0, 0, 0, 0, 0, 0, 0, 0]],
        ],
    },
} as const;

/** The sets of the planned workout done so far. */
const SETS_DONE = [3, 0, 0] as const;

/** An example shelf: the author, where it stands, its stars, its cover and your page. */
const BOOKS: readonly (readonly [
    title: string,
    author: string,
    shelf: Shelf,
    rating: number,
    cover: Hue,
    art: Art,
    page: number,
    pages: number,
])[] = [
    ["Dune", "Frank Herbert", "reading", 0, "orange", "dune", 312, 604],
    ["The Design of Everyday Things", "Don Norman", "reading", 0, "yellow", "door", 84, 368],
    ["The Left Hand of Darkness", "Ursula K. Le Guin", "next", 0, "cyan", "ice", 0, 304],
    ["Understanding Comics", "Scott McCloud", "next", 0, "pink", "panels", 0, 224],
    ["Invisible Cities", "Italo Calvino", "next", 0, "blue", "cities", 0, 165],
    ["The Mythical Man-Month", "Fred Brooks", "finished", 4, "red", "month", 322, 322],
    ["The Hobbit", "J. R. R. Tolkien", "finished", 5, "green", "hill", 310, 310],
    ["Gödel, Escher, Bach", "Douglas Hofstadter", "finished", 5, "purple", "rings", 777, 777],
    ["Cosmos", "Carl Sagan", "finished", 5, "blue", "stars", 365, 365],
];

/** The objects linked at first. */
const LINKS: SpaceContents["links"] = [
    ["TASK-6", "essay"],
    ["TASK-6", "launch"],
    ["essay", "launch"],
    ["TASK-5", "website"],
    ["TASK-4", "website"],
    ["TASK-1", "drawing"],
    ["TASK-2", "entry-1"],
    ["TASK-2", "entry-3"],
    ["TASK-5", "entry-0"],
    ["TASK-5", "entry-2"],
    ["TASK-4", "entry-4"],
    ["TASK-1", "entry-5"],
    ["TASK-1", "entry-6"],
    ["TASK-3", "entry-7"],
    ["TASK-3", "entry-8"],
    ["TASK-1", "entry-9"],
    ["TASK-1", "entry-10"],
    ["TASK-3", "entry-11"],
];

/** The activity at first. */
const CHANGES: readonly (readonly [
    object: string,
    by: Author,
    text: Message,
    isComment: boolean,
])[] = [
    ["TASK-1", "claude", t.context("label")`finished this`, false],
    ["TASK-2", "claude", t.context("label")`finished this`, false],
    ["essay", "florian", t.context("label")`wrote this`, false],
    ["TASK-6", "florian", t.context("label")`created this`, false],
    ["TASK-6", "claude", t`linked Introducing Destack`, false],
    ["TASK-4", "claude", t`translated the website into six languages`, false],
    ["TASK-5", "claude", t`asked for your review`, false],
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

/** Read the title of a task. */
function titleOf(id: string): Message {
    const [, title] = present(
        TASKS.find(([task]) => task === id),
        `task ${id}`,
    );

    return title;
}

/** Write a page. */
function pageOf(id: string, emoji: string, title: string, body: string): Page {
    return { type: "page", id, emoji, title, body: bufferOf(body) };
}

/** Read the training log: the lower body planned, then both halves back over the weeks. */
function workoutsOf(story: Story, render: Render): readonly Workout[] {
    // write a half of the body in a week
    const workoutOf = (half: "lower" | "upper", week: number): Workout => {
        const day = WORKOUT_DAYS[half] - week * WORKOUT_DAYS.week;
        const isDone = day <= 0;

        return {
            type: "workout",
            id: `workout-${half}-${String(week)}`,
            title: render(TRAINING[half].title),
            day: story.date(day),
            exercises: TRAINING[half].exercises.map(
                ([name, sets, repetitions, weights], index) => ({
                    name: render(name),
                    weight: weights[week] ?? 0,
                    sets,
                    repetitions,
                    done: isDone ? sets : (SETS_DONE[index] ?? 0),
                }),
            ),
            isDone,
        };
    };

    return TRAINING.lower.exercises[0][3].flatMap((_, week) =>
        week < TRAINING.upper.exercises[0][3].length
            ? [workoutOf("lower", week), workoutOf("upper", week)]
            : [workoutOf("lower", week)],
    );
}

/** Read the contents of the demo's space in the week of a story, in the reader's language. */
export function contentsOf(story: Story, render: Render): SpaceContents {
    // write the pages
    const pages = [
        pageOf("essay", "🪐", "Introducing Destack", ESSAY),
        pageOf(
            "website",
            "🌍",
            "destack.sh",
            [
                `## ${render(t.context("title")`Open`)}`,
                "- [ ] @[task:TASK-5]",
                "- [ ] @[task:TASK-6]",
                "- [ ] @[task:TASK-4]",
                `## ${render(t.context("title")`Done`)}`,
                "- [x] @[task:TASK-2]",
                "- [x] @[task:TASK-3]",
            ].join("\n\n"),
        ),
        pageOf("drawing", "✏️", render(t.context("title")`How we draw icons`), DRAWING),
    ];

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
        emails: RELEASES.map(([version, day, , changes], index): Email => ({
            type: "email",
            id: `mail-${version}`,
            title: `Destack ${version}`,
            sender: "GitHub",
            body: changes.join("\n"),
            summary: "",
            day: story.date(day),
            time: "",
            isUnread: index === 0,
            isArchived: false,
            replies: [],
        })),
        events: eventsOf(story, render),
        contacts: CONTACTS.map(([id, name, role, hue, mark]): Contact => ({
            type: "contact",
            id,
            title: name,
            role: render(role),
            address: "",
            hue,
            mark,
        })),
        entries: ENTRIES.map(([task, day, start, end], index): Entry => ({
            type: "entry",
            id: `entry-${String(index)}`,
            title: render(titleOf(task)),
            task,
            start: story.at(day, wallTimeOf(start)),
            end: end === null ? null : story.at(day, wallTimeOf(end)),
        })),
        workouts: workoutsOf(story, render),
        books: BOOKS.map(
            ([title, author, shelf, rating, cover, art, page, length], index): Book => ({
                type: "book",
                id: `book-${String(index)}`,
                title,
                author,
                shelf,
                rating,
                cover,
                art,
                page,
                pages: length,
            }),
        ),
        shapes: shapesOf(render),
        links: LINKS,
        changes: CHANGES.map(([object, by, text, isComment], index): Change => ({
            id: `change-${String(index)}`,
            object,
            by,
            text: render(text),
            isComment,
            reactions: {},
        })),
    };
}

/** Make the backups of a space at first: this morning's, last night's and last week's. */
export function backupsOf(story: Story, contents: SpaceContents): readonly Backup[] {
    // leave out what Monday brought
    const night = {
        ...contents,
        tasks: contents.tasks.filter(({ id }) => id !== "TASK-6"),
        changes: contents.changes.filter(({ object }) => object !== "TASK-6"),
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
                entries: [],
                workouts: [],
                books: [],
            },
        },
    ];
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

/** Read the events: the redesign, the day of the essay, and the releases. */
function eventsOf(story: Story, render: Render): readonly Event[] {
    return [
        {
            type: "event",
            id: "redesign",
            title: render(t.context("title")`Website redesign`),
            color: "purple",
            span: { start: story.date(0), end: story.date(3) },
        },
        {
            type: "event",
            id: "launch",
            title: render(t.context("title")`Essay goes live`),
            color: "orange",
            span: { start: story.date(4), end: story.date(4) },
        },
        ...RELEASES.map(([version, day, hour]): Event => ({
            type: "event",
            id: `release-${version}`,
            title: `Destack ${version}`,
            color: "green",
            span: {
                start: story.at(day, wallTimeOf(hour)),
                end: story.at(day, wallTimeOf(hour + RELEASE_HOURS)),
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

/** The planet's three drawings, each with the size it shows at. */
export const PLANETS: readonly {
    /** The size, as the mark names it. */
    readonly size: PlanetSize;
    /** The sizes in pixels it shows at. */
    readonly label: Message;
}[] = [
    { size: "large", label: t`from 80 px` },
    { size: "small", label: t`below 80 px` },
    { size: "tiny", label: t`at 16 px` },
];

/** The size of a planet on the canvas. */
const PLANET_SIDE = 170;

/** The distance from one planet to the next. */
const PLANET_STEP = 240;

/** Draw the planet's drawings side by side, the task about them under a headline. */
function shapesOf(render: Render): readonly CanvasShape[] {
    return [
        shape(
            "headline",
            0,
            -96,
            render(t.context("title")`The planet`),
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
        ...PLANETS.flatMap(({ size, label }, index) => [
            shape(`planet-${size}`, index * PLANET_STEP, 0, "", {
                kind: "embed",
                width: PLANET_SIDE,
                height: PLANET_SIDE,
                object: ObjectMention.reference("page", `planet-${size}`),
            }),
            shape(
                `label-${size}`,
                index * PLANET_STEP,
                PLANET_SIDE + 12,
                render(label),
                { kind: "text", width: PLANET_SIDE },
                { text: "small", verticalAlign: "top" },
            ),
        ]),
        shape("task", 0, 250, "", {
            kind: "embed",
            width: 200,
            height: 88,
            object: ObjectMention.reference("task", "TASK-2"),
        }),
        shape("bull", PLANET_STEP, 250, "", {
            kind: "embed",
            width: 274,
            height: 180,
            object: ObjectMention.reference("page", "bull"),
        }),
    ];
}

/** The points of a highlighter stroke under the headline, as x, y and pressure. */
const WAVE: readonly number[] = Array.from({ length: 18 }, (_, index) => [
    index * 10,
    Math.round(3 * Math.sin(index / 4)),
    0.5,
]).flat();
