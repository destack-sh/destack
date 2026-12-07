import * as style from "@destack/style";
import { color, font, motion, stroke, swatch } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, onSettled, useEnvironment } from "@destack/view";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";
import { makeResizeObserver } from "@destack/view/primitives/resize-observer";
import { requestFrame } from "@destack/view/primitives/raf";
import { present } from "@destack/schema";

import { typeScale } from "../../layout/type.stylex";
import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { Cast } from "../figure/cast";
import { Glyph } from "../figure/glyph";
import { type App, appOf, Space } from "../stack/space";
import { type Service, serviceIndexOf, services } from "./service";

/** A browser narrower than a phone, where each tag shows only its mark. */
const NARROW = "@container (max-width: 479px)";

/** The domain your space serves its apps on, plainly your own. */
const CUSTOM_DOMAIN = "mydomain.com";

/** The space in pixels every outline leaves around the element it marks. */
const PAD = 4;

/** The height in pixels of a tag, which sits on its outline's top edge, just above it. */
const TAG_HEIGHT = 20;

/** How far in pixels a tag sits from its outline's left corner. */
const TAG_INSET = 8;

/** The width in pixels a tag takes per character of its text, to estimate its size. */
const TAG_CHARACTER = 6.2;

/** The width in pixels a tag takes with its mark alone. */
const TAG_MARK = 20;

/** The width in pixels a tag's mark and padding take, beside its text. */
const TAG_FRAME = 30;

/** Where a part of the page sits, its service and source app, and where its tag sits. */
type Box = {
    index: number;
    source: string | undefined;
    x: number;
    y: number;
    width: number;
    height: number;
    tagX: number;
    tagY: number;
};

/** A rectangle in the browser's own coordinates. */
type Rectangle = { left: number; top: number; right: number; bottom: number };

/** Draw your space in a browser, x-rayed: each part outlined with its service. */
export function XRay(properties: {
    lit: number | undefined;
    onLight: (index: number | undefined) => void;
}) {
    // hold the page's display, the browser, the measured outlines and the service lit
    const environment = useEnvironment();
    const [root, setRoot] = createSignal<HTMLDivElement>();
    const [boxes, setBoxes] = createSignal<readonly Box[]>([]);
    const lit = () => properties.lit;

    // hold the app the browser shows
    const [app, setApp] = createSignal<App>(appOf("Piano"));

    // list each service the shown parts use once, in the services' order
    const shownServices = () =>
        [...new Set(boxes().map((box) => box.index))].toSorted((first, second) => first - second);

    // measure every marked element against the browser, only while it shows
    const isShown = createVisibilityObserver(root, { initialValue: false });
    const measure = () => {
        // require the browser on screen
        const browser = root();
        if (!browser || !isShown()) {
            return;
        }

        // measure each marked element the page shows above its fold
        const bounds = browser.getBoundingClientRect();
        const marked = [...browser.querySelectorAll<HTMLElement>("[data-xray]")];
        const measured = marked
            .map((element) => {
                const rectangle = element.getBoundingClientRect();
                const page = element.closest("main")?.getBoundingClientRect();

                return {
                    index: serviceIndexOf(element.dataset["xray"] ?? ""),
                    source: element.dataset["source"],
                    x: rectangle.left - bounds.left,
                    y: rectangle.top - bounds.top,
                    width: rectangle.width,
                    height: rectangle.height,
                    isHidden:
                        page !== undefined &&
                        rectangle.top + rectangle.height / 2 > page.bottom - 16,
                };
            })
            .filter((box) => !box.isHidden);

        // place each tag at the first corner of its outline that covers no text or other tag
        const obstacles = textOf(browser, bounds);
        const placed: Rectangle[] = [];
        setBoxes(
            measured.map(({ index, source, x, y, width, height }) => {
                // find the tag's spot, and keep later tags clear of it
                const tagWidth = tagWidthOf(index, source, index === lit());
                const spot = spotOf({ x, y, width, height }, tagWidth, bounds, [
                    ...obstacles,
                    ...placed,
                ]);
                placed.push({
                    left: spot.x,
                    top: spot.y,
                    right: spot.x + tagWidth,
                    bottom: spot.y + TAG_HEIGHT,
                });

                return { index, source, x, y, width, height, tagX: spot.x, tagY: spot.y };
            }),
        );
    };

    // measure again as the browser resizes, comes on screen, shows another app or lights a part
    const resizes = makeResizeObserver(measure);
    createEffect(
        () => [isShown(), app(), lit()],
        () => requestFrame(measure, environment.display),
    );
    onSettled(() => {
        const browser = root();
        if (browser) {
            resizes.observe(browser);
        }
        measure();
    });

    return (
        <Cast>
            <div
                ref={setRoot}
                data-component="XRay"
                {...style.attrs(browserStyles.browser, styles.root)}
            >
                {/* Address bar */}
                <div data-component="Toolbar" {...style.attrs(browserStyles.toolbar)}>
                    <TrafficLights />
                    <span {...style.attrs(browserStyles.tools, browserStyles.desktopOnly)}>
                        <Glyph name="back" />
                        <Glyph name="forward" />
                        <Glyph name="reload" />
                    </span>
                    <span data-component="AddressBar" {...style.attrs(browserStyles.omnibox)}>
                        <Glyph name="lock" size={12} />
                        <span data-xray="Hosting" {...style.attrs(browserStyles.url, styles.url)}>
                            <span {...style.attrs(browserStyles.host)}>{CUSTOM_DOMAIN}</span>
                            <span {...style.attrs(browserStyles.path)}>{app().path}</span>
                        </span>
                        <span {...style.attrs(styles.push)} />
                        <Glyph name="star" />
                    </span>
                    <span {...style.attrs(browserStyles.tools)}>
                        <span {...style.attrs(browserStyles.profile, browserStyles.desktopOnly)}>
                            F
                        </span>
                        <Glyph name="menu" />
                    </span>
                </div>

                {/* Page */}
                <div {...style.attrs(browserStyles.viewport)}>
                    <Space shown={app()} isChanged={false} onShow={setApp} />
                </div>

                {/* X-ray */}
                <div aria-hidden="true" {...style.attrs(styles.overlay)}>
                    {boxes().map((box) => (
                        <Mark box={box} isLit={box.index === lit()} onLight={properties.onLight} />
                    ))}
                </div>

                {/* Services the app runs on, each lighting its parts */}
                <div data-component="XRayBar" {...style.attrs(styles.bar)}>
                    <span {...style.attrs(styles.barTitle)}>{app().name} runs on</span>
                    {shownServices().map((index) => (
                        <span
                            onPointerEnter={() => properties.onLight(index)}
                            onPointerLeave={() => properties.onLight(undefined)}
                            {...style.attrs(styles.chip, index === lit() && styles.chipLit)}
                        >
                            <span
                                style={{
                                    "mask-image": `url(/diagram/${present(services[index], "service").glyph}.svg)`,
                                }}
                                {...style.attrs(styles.chipGlyph)}
                            />
                            {present(services[index], "service").name}
                        </span>
                    ))}
                </div>
            </div>
        </Cast>
    );
}

/** Draw one x-rayed part: its outline, and a tag naming its service and source app. */
function Mark(properties: {
    box: Box;
    isLit: boolean;
    onLight: (index: number | undefined) => void;
}) {
    // read the service the outline marks
    const service = () => present(services[properties.box.index], "service");

    return (
        <>
            <div
                data-component="XRayMark"
                onPointerEnter={() => properties.onLight(properties.box.index)}
                onPointerLeave={() => properties.onLight(undefined)}
                {...style.attributes(
                    [styles.mark, properties.isLit ? styles.markLit : styles.markQuiet],
                    {
                        transform: `translate(${properties.box.x - PAD}px, ${properties.box.y - PAD}px)`,
                        width: `${properties.box.width + PAD * 2}px`,
                        height: `${properties.box.height + PAD * 2}px`,
                    },
                )}
            />
            <span
                data-component="XRayTag"
                onPointerEnter={() => properties.onLight(properties.box.index)}
                onPointerLeave={() => properties.onLight(undefined)}
                {...style.attributes(
                    [styles.tag, properties.isLit ? styles.tagLit : styles.tagQuiet],
                    { transform: `translate(${properties.box.tagX}px, ${properties.box.tagY}px)` },
                )}
            >
                <span
                    style={{ "mask-image": `url(/diagram/${service().glyph}.svg)` }}
                    {...style.attrs(styles.tagGlyph)}
                />
                <span {...style.attrs(styles.tagName, !properties.isLit && styles.tagHidden)}>
                    {service().name}
                </span>
                {properties.box.source === undefined ? undefined : (
                    <span {...style.attrs(styles.tagSource, !properties.isLit && styles.tagHidden)}>
                        {properties.box.source}
                    </span>
                )}
            </span>
        </>
    );
}

/** Return where a tag sits: the first corner of its outline, above or below, clear of obstacles. */
function spotOf(
    box: { x: number; y: number; width: number; height: number },
    tagWidth: number,
    bounds: DOMRect,
    obstacles: readonly Rectangle[],
): { x: number; y: number } {
    // try above left, above right, below left and below right, in that order
    const left = box.x - PAD + TAG_INSET;
    const right = box.x + box.width + PAD - TAG_INSET - tagWidth;
    const above = box.y - PAD - TAG_HEIGHT + 1;
    const below = box.y + box.height + PAD - 1;
    const corners = [
        { x: left, y: above },
        { x: right, y: above },
        { x: left, y: below },
        { x: right, y: below },
    ];

    // fall back to sliding along either edge past each obstacle, nearest first
    const slides = [above, below].flatMap((y) =>
        obstacles
            .map((obstacle) => ({ x: obstacle.right + PAD, y }))
            .filter((spot) => spot.x > left)
            .toSorted((first, second) => first.x - second.x),
    );
    const spots = [...corners, ...slides];

    // keep the first spot inside the browser that overlaps nothing
    const clear = spots.find(
        (spot) =>
            spot.x >= 0 &&
            spot.y >= 0 &&
            spot.x + tagWidth <= bounds.width &&
            spot.y + TAG_HEIGHT <= bounds.height &&
            !obstacles.some((obstacle) =>
                isOverlap(obstacle, {
                    left: spot.x,
                    top: spot.y,
                    right: spot.x + tagWidth,
                    bottom: spot.y + TAG_HEIGHT,
                }),
            ),
    );

    return clear ?? { x: left, y: above };
}

/** Return the rectangles of every line of text the browser shows, outside the x-ray itself. */
function textOf(root: HTMLElement, bounds: DOMRect): readonly Rectangle[] {
    // walk the text of the page and its toolbar, skipping the tags themselves
    const rectangles: Rectangle[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        // read each visible line of a text node, relative to the browser
        if (
            (node.textContent ?? "").trim() === "" ||
            node.parentElement?.closest("[aria-hidden]")
        ) {
            continue;
        }
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) {
            rectangles.push({
                left: line.left - bounds.left,
                top: line.top - bounds.top,
                right: line.right - bounds.left,
                bottom: line.bottom - bounds.top,
            });
        }
    }

    return rectangles;
}

/** Report whether two rectangles overlap. */
function isOverlap(first: Rectangle, second: Rectangle): boolean {
    return (
        first.left < second.right &&
        second.left < first.right &&
        first.top < second.bottom &&
        second.top < first.bottom
    );
}

/** Estimate a tag's width from its text: the service, then its source app. */
function tagWidthOf(index: number, source: string | undefined, isLit: boolean): number {
    // size an unlit tag to its mark alone, and a lit one to its mark and text
    if (!isLit) {
        return TAG_MARK;
    }
    const service: Service = present(services[index], "service");
    const text = `${service.name} ${source ?? ""}`;

    return TAG_FRAME + text.length * TAG_CHARACTER;
}

/** The x-ray styles. */
const styles = style.create({
    root: {
        containerType: "inline-size",
        gridTemplateRows: "auto minmax(0, 1fr) auto",
        position: "relative",
    },
    url: {
        flexGrow: 0,
        flexShrink: 1,
    },
    push: {
        flexGrow: 1,
    },
    bar: {
        alignItems: "center",
        gridRow: "3",
        backgroundColor: color.muted,
        borderTopColor: color.border,
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        display: "flex",
        flexShrink: 0,
        flexWrap: "wrap",
        gap: "0.375rem",
        paddingBlock: "0.5rem",
        paddingInline: "0.75rem",
    },
    barTitle: {
        color: color.mutedForeground,
        fontSize: typeScale.label,
        marginInlineEnd: "0.25rem",
    },
    chip: {
        alignItems: "center",
        borderColor: `color-mix(in srgb, ${swatch.accentSolid} 40%, transparent)`,
        borderRadius: "4px",
        borderStyle: "solid",
        borderWidth: stroke.border,
        color: color.foreground,
        display: "inline-flex",
        fontSize: typeScale.label,
        gap: "0.25rem",
        paddingBlock: "0.125rem",
        paddingInline: "0.375rem",
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color, color",
        transitionTimingFunction: motion.easingStandard,
    },
    chipLit: {
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
    },
    chipGlyph: {
        backgroundColor: "currentColor",
        flexShrink: 0,
        height: "12px",
        maskPosition: "center",
        maskRepeat: "no-repeat",
        maskSize: "contain",
        width: "12px",
    },
    overlay: {
        inset: 0,
        pointerEvents: "none",
        position: "absolute",
    },
    mark: {
        borderRadius: "6px",
        borderStyle: "solid",
        borderWidth: "1.5px",
        boxSizing: "border-box",
        left: 0,
        pointerEvents: "auto",
        position: "absolute",
        top: 0,
        transitionDuration: motion.durationMedium,
        transitionProperty: "opacity, background-color, border-color, transform",
        transitionTimingFunction: motion.easingStandard,
    },
    markLit: {
        backgroundColor: `color-mix(in srgb, ${swatch.accentSolid} 16%, transparent)`,
        borderColor: swatch.accentSolid,
    },
    markQuiet: {
        backgroundColor: "transparent",
        borderColor: `color-mix(in srgb, ${swatch.accentSolid} 60%, transparent)`,
        opacity: 0.45,
    },
    tag: {
        alignItems: "center",
        backgroundColor: swatch.accentSolid,
        borderRadius: "4px",
        color: swatch.accentLabel,
        boxShadow: `0 1px 2px color-mix(in srgb, ${color.foreground} 18%, transparent)`,
        display: "inline-flex",
        fontSize: typeScale.label,
        fontWeight: 600,
        gap: "0.25rem",
        height: "20px",
        boxSizing: "border-box",
        lineHeight: 1,
        pointerEvents: "auto",
        paddingBlock: "0.125rem",
        paddingInlineEnd: { default: "0.375rem", [NARROW]: "0.125rem" },
        paddingInlineStart: "0.125rem",
        left: 0,
        position: "absolute",
        top: 0,
        transitionDuration: motion.durationMedium,
        transitionProperty: "opacity, transform",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "nowrap",
    },
    tagLit: {
        zIndex: 1,
    },
    tagQuiet: {
        opacity: 0.75,
    },
    tagHidden: {
        display: "none",
    },
    tagGlyph: {
        backgroundColor: swatch.accentLabel,
        flexShrink: 0,
        height: "12px",
        marginInline: "2px",
        maskPosition: "center",
        maskRepeat: "no-repeat",
        maskSize: "contain",
        width: "12px",
    },
    tagName: {
        display: { default: "inline", [NARROW]: "none" },
    },
    tagSource: {
        color: `color-mix(in srgb, ${swatch.accentLabel} 78%, transparent)`,
        display: { default: "inline", [NARROW]: "none" },
        fontFamily: font.text,
        fontVariantNumeric: "tabular-nums",
        fontSize: typeScale.label,
        fontWeight: 400,
    },
});
