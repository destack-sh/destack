import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { Backdrop, type Painter } from "@destack/ui/backdrop";
import { Sky } from "@destack/ui/sky";
import { createMemo, For, type JSX, untrack, useLocale, usePageWindow } from "@destack/view";
import { contentsOf } from "../demo/content";
import { Demo, DemoContext } from "../demo/demo";
import { Device } from "../demo/device";
import { FIRST_SCENE, type Shot } from "../demo/scene";
import { Space } from "../demo/space";
import { Story, StoryContext } from "../demo/story";
import { Heading } from "../home/heading/heading";
import { SUMMARIES } from "../home/stack/scene";
import { Trace } from "./trace";

/** A picture for app stores: a heading over devices, and what the pen draws on them. */
type Picture = {
    /** The heading in two even lines, the words between asterisks underlined. */
    readonly heading: Message;
    /** What each device shows, the second in front of the first. */
    readonly shots: readonly Shot[];
    /** The elements the pen circles together, none without a selector. */
    readonly ring?: string;
    /** The element an arrow starts at, on the way to the ring of the next picture. */
    readonly link?: string;
};

/** The task Claude finished, which links the canvas. */
const PLANET: Shot = { app: "Tasks", object: "TASK-2" };

/** The dinner Claude planned. */
const SOUP: Shot = { app: "Cookbook", object: "recipe-soup" };

/** The line of the dinner's activity which tells who planned the day. */
const PLANNED =
    '[data-note="activity"] > div:first-of-type > :first-child, [data-note="activity"] > div:first-of-type > span > *';

/** The pictures for app stores, in the order a store shows them. */
export const SCREENSHOTS = {
    home: { heading: t`own your\n**full** stack`, shots: [{ app: "Home" }] },
    tasks: {
        heading: t`people and **agents**\non one list`,
        shots: [PLANET],
        ring: '[data-note="assignee"]',
        link: '[data-chip="planet"]',
    },
    canvas: {
        heading: t`draw **together**\nin real time`,
        shots: [{ app: "Canvas" }],
        ring: '[data-shape^="planet/planet-"]',
    },
    mail: {
        heading: t`**automate** all\nof your email`,
        shots: [{ app: "Mail" }],
        ring: '[data-object="mail-website"] [data-note="summary"]',
        link: '[data-object="mail-website"] [data-note="summary"]',
    },
    inbox: {
        heading: t`**one** inbox for\nall your apps`,
        shots: [{ app: "Home", view: "inbox" }],
        ring: '[data-notice="mail-website"] > *',
    },
    standard: { heading: t`all apps work\nthe **same** way`, shots: [PLANET, SOUP] },
    history: {
        heading: t`see and **undo**\nevery change`,
        shots: [{ app: "Home", view: "history" }],
        ring: '[data-change="TASK-4"]:has([data-note="undo"])',
    },
    cookbook: {
        heading: t`build any app\nthat you **need**`,
        shots: [SOUP],
        ring: '[data-chip="mail-cookbook"]',
        link: PLANNED,
    },
    calendar: {
        heading: t`every app\nin **any** view`,
        shots: [{ app: "Calendar" }, { app: "Calendar", view: "agenda" }],
        ring: '[inert] [data-event="recipe-soup"]',
    },
    connections: {
        heading: t`connect all your\n**other** accounts`,
        shots: [{ app: "Settings", view: "connections" }],
    },
} as const satisfies Readonly<Record<string, Picture>>;

/** The name of a screenshot. */
export type ScreenshotName = keyof typeof SCREENSHOTS;

/** The pictures in order, each with its name. */
const PICTURES: readonly (readonly [name: string, picture: Picture])[] =
    Object.entries(SCREENSHOTS);

/** A screen as wide as a tablet's. */
const TABLET = "@media (width >= 700px)";

/** Draw a screenshot at the size of the screen, under its stretch of the sky. */
export function Screenshot(properties: { readonly name: ScreenshotName }) {
    // find the picture, and those an arrow joins to it
    const place = untrack(() => PICTURES.findIndex(([name]) => name === properties.name));
    const shown = PICTURES.map(([name, picture], index) => ({ name, picture, index })).filter(
        ({ index, picture }) =>
            index === place ||
            (index === place - 1 && picture.link !== undefined) ||
            (index === place + 1 && PICTURES[place]?.[1].link !== undefined),
    );

    // stretch one sky over every picture, at the time of the story
    const locale = useLocale();
    const story = new Story();
    const sky = createMemo((): Painter<"tint"> => {
        const { plate } = Sky.of(locale().timeZone);

        return {
            ...plate,
            paint: (context, area, _, colors) => plate.paint(context, area, story.now, colors),
        };
    });

    return (
        <StoryContext value={() => story}>
            <div {...style.attrs(styles.screen)}>
                <Backdrop painter={sky()} xstyle={[Sky.ground, styles.sky(place)]} />
                <For each={shown}>
                    {({ name, picture, index }) => (
                        <section
                            data-picture={name}
                            {...style.attrs(styles.picture, styles.place(index - place))}
                        >
                            <Composition picture={picture} story={story} />
                        </section>
                    )}
                </For>
                <Trace
                    pictures={shown.map(({ name, picture }) => ({
                        name,
                        ring: picture.ring,
                        link: picture.link,
                    }))}
                />
            </div>
        </StoryContext>
    );
}

/** Draw the heading of a picture over its devices. */
function Composition(properties: { readonly picture: Picture; readonly story: Story }) {
    // underline the words between asterisks
    const locale = useLocale();
    const heading = () => {
        const text = locale().render(properties.picture.heading);

        return {
            title: text.replaceAll("**", ""),
            highlight: text.split("**").filter((_, index) => index % 2 === 1),
        };
    };

    // draw the device of the screen
    const { size } = usePageWindow();
    const isPair = () => properties.picture.shots.length > 1;

    return (
        <>
            {/* Heading */}
            <div {...style.attrs(styles.heading)}>
                <Heading heading={heading()} isTitle />
            </div>

            {/* Devices */}
            <For each={properties.picture.shots}>
                {(shot, index) => (
                    <div
                        inert={index() < properties.picture.shots.length - 1}
                        {...style.attrs(
                            styles.device,
                            isPair() && styles.behind,
                            isPair() && index() > 0 && styles.front,
                        )}
                    >
                        <Shown shot={shot} story={properties.story}>
                            <Device name={size() === "compact" ? "phone" : "tablet"} />
                        </Shown>
                    </div>
                )}
            </For>
        </>
    );
}

/** Show a shot in a space of its own, every email summarised. */
function Shown(properties: {
    readonly shot: Shot;
    readonly story: Story;
    readonly children: JSX.Element;
}) {
    // fill the space
    const locale = useLocale();
    const { shot, story } = untrack(() => properties);
    const contents = untrack(() => contentsOf(story, (message) => locale().render(message)));
    const space = new Space(contents, story.now);

    // summarise every email as Claude does
    for (const [id, summary] of Object.entries(SUMMARIES)) {
        space.emails.update(id, { summary: untrack(locale).render(summary) });
    }

    // open the shot
    const demo = new Demo(space, story, shot, []);
    demo.pick({ ...FIRST_SCENE, shot });

    return <DemoContext value={() => demo}>{properties.children}</DemoContext>;
}

/** The styles of a screenshot. */
const styles = style.create({
    screen: {
        blockSize: "100vh",
        inlineSize: "100vw",
        isolation: "isolate",
        overflow: "clip",
        position: "relative",
    },
    sky: (place: number) => ({
        blockSize: "100%",
        inlineSize: `${String(PICTURES.length * 100)}vw`,
        insetBlockStart: 0,
        insetInlineStart: `${String(-place * 100)}vw`,
        position: "absolute",
        zIndex: -1,
    }),
    picture: { blockSize: "100%", inlineSize: "100%", insetBlockStart: 0, position: "absolute" },
    place: (offset: number) => ({ insetInlineStart: `${String(offset * 100)}vw` }),
    // leave every heading two lines of the same size
    heading: {
        alignContent: "center",
        blockSize: { default: "7.75rem", [TABLET]: "6.25rem" },
        display: "grid",
        paddingInline: "0.5rem",
        textAlign: "center",
        whiteSpace: "pre-line",
        zoom: { default: "1.55", [TABLET]: "2.75" },
    },
    // run the devices past the lower edge
    device: {
        aspectRatio: { default: "417 / 876", [TABLET]: "784 / 1173" },
        display: "grid",
        inlineSize: { default: "25rem", [TABLET]: "49rem" },
        insetBlockStart: { default: "12.25rem", [TABLET]: "15rem" },
        insetInline: 0,
        marginInline: "auto",
        position: "absolute",
        zoom: { default: "1", [TABLET]: "1.2" },
    },
    behind: {
        inlineSize: { default: "17rem", [TABLET]: "31rem" },
        marginInlineStart: { default: "0.875rem", [TABLET]: "1.5rem" },
    },
    front: {
        insetBlockStart: { default: "20.75rem", [TABLET]: "24rem" },
        marginInlineEnd: { default: "0.875rem", [TABLET]: "1.5rem" },
        marginInlineStart: "auto",
    },
});
