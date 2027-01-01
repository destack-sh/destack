import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { Backdrop, type Painter } from "@destack/ui/backdrop";
import { Sky } from "@destack/ui/sky";
import { createMemo, untrack, useLocale, usePageWindow } from "@destack/view";
import { contentsOf } from "../demo/content";
import { Demo, DemoContext } from "../demo/demo";
import { Device } from "../demo/device";
import { FIRST_SCENE, type Shot } from "../demo/scene";
import { Space } from "../demo/space";
import { Story, StoryContext } from "../demo/story";
import { Heading } from "../home/heading/heading";

/** The screenshots for app stores, the words between asterisks in a heading underlined. */
export const SCREENSHOTS = {
    home: { heading: t`**own** your stack`, shot: { app: "Home" } },
    inbox: { heading: t`**clear** your inbox`, shot: { app: "Home", view: "inbox" } },
    pages: { heading: t`**write** your story`, shot: { app: "Pages" } },
    tasks: { heading: t`**ship** your work`, shot: { app: "Tasks" } },
    calendar: { heading: t`**plan** your week`, shot: { app: "Calendar" } },
    canvas: { heading: t`**sketch** your ideas`, shot: { app: "Canvas" } },
    mail: { heading: t`**brief** your agents`, shot: { app: "Mail", object: "mail-planet" } },
    connections: {
        heading: t`**connect** your accounts`,
        shot: { app: "Settings", view: "connections" },
    },
    finance: { heading: t`**build** your own`, shot: { app: "Finance" } },
    cookbook: { heading: t`**link** your apps`, shot: { app: "Cookbook" } },
} as const satisfies Readonly<Record<string, { readonly heading: Message; readonly shot: Shot }>>;

/** The name of a screenshot. */
export type ScreenshotName = keyof typeof SCREENSHOTS;

/** A screen as wide as a tablet's. */
const TABLET = "@media (width >= 700px)";

/** How many screenshots share the sky. */
const COUNT = Object.keys(SCREENSHOTS).length;

/** Draw a screenshot at the size of the screen, under its stretch of the sky. */
export function Screenshot(properties: { readonly name: ScreenshotName }) {
    // show the shot in a space of its own
    const locale = useLocale();
    const story = new Story();
    const demo = untrack(() => {
        const contents = contentsOf(story, (message) => locale().render(message));
        const { shot } = SCREENSHOTS[properties.name];

        return new Demo(new Space(contents, story.now), story, shot, []);
    });
    untrack(() => demo.pick({ ...FIRST_SCENE, shot: SCREENSHOTS[properties.name].shot }));

    // draw the device of the screen
    const { size } = usePageWindow();

    // underline the words between asterisks
    const heading = () => {
        const text = locale().render(SCREENSHOTS[properties.name].heading);

        return {
            title: text.replaceAll("**", ""),
            highlight: text.split("**").filter((_, index) => index % 2 === 1),
        };
    };

    // stand at the screenshot's place under the sky, at the time of the story
    const sky = createMemo((): Painter<"tint"> => {
        const { plate } = Sky.of(locale().timeZone);

        return {
            ...plate,
            paint: (context, area, _, colors) => plate.paint(context, area, story.now, colors),
        };
    });
    const place = () => Object.keys(SCREENSHOTS).indexOf(properties.name);

    return (
        <StoryContext value={() => story}>
            <DemoContext value={() => demo}>
                <div {...style.attrs(styles.screenshot)}>
                    {/* Sky */}
                    <Backdrop painter={sky()} xstyle={[Sky.ground, styles.sky(place())]} />

                    {/* Heading */}
                    <div {...style.attrs(styles.heading)}>
                        <Heading heading={heading()} isTitle />
                    </div>

                    {/* Device */}
                    <Device name={size() === "compact" ? "phone" : "tablet"} />
                </div>
            </DemoContext>
        </StoryContext>
    );
}

/** The styles of a screenshot. */
const styles = style.create({
    screenshot: {
        blockSize: "100vh",
        boxSizing: "border-box",
        display: "grid",
        gridTemplateRows: "auto minmax(0, 1fr)",
        inlineSize: "100vw",
        isolation: "isolate",
        overflow: "clip",
        paddingBlockEnd: "1.5rem",
        paddingBlockStart: "2.75rem",
        position: "relative",
        rowGap: "1.5rem",
    },
    heading: { textAlign: "center", zoom: { default: "1.1", [TABLET]: "2" } },
    sky: (place: number) => ({
        blockSize: "100%",
        inlineSize: `${String(COUNT * 100)}vw`,
        insetBlockStart: 0,
        insetInlineStart: `${String(-place * 100)}vw`,
        position: "absolute",
        zIndex: -1,
    }),
});
