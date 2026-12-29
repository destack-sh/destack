import type { Clock } from "@destack/environment";
import { Failure } from "@destack/error";
import { cover } from "@destack/object";
import { Subscription } from "@destack/object/client";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { text } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";
import type { JSX } from "@solidjs/web";
import { useEnvironment, useMount, useTelemetry } from "../page/context.ts";
import { CoverCaptureContext } from "../page/cover.ts";
import { DisplayContext, ThemeContext, useDisplay, useTheme } from "../page/theme.ts";
import { createPrefersDark } from "../primitives/media.ts";
import { useClient } from "../scope/query.ts";
import { dynamic } from "../solid/component.ts";
import { Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import {
    type Accessor,
    createEffect,
    createSignal,
    onSettled,
    untrack,
} from "../solid/reactive.ts";
import { type CoverObject, useCoverState } from "./cover.ts";
import { Drawing, type DrawingScheme } from "./drawing.ts";

/** The parts of a cover that still load. */
const BUSY = "[aria-busy=true]";

/** The parts of a cover that failed. */
const FAILED = "[role=alert]";

/** How long a cover waits for its parts to load, far above a page's first load. */
const COVER_TIMEOUT = 10_000;

/** The width a cover lays out at, as a wide gallery card. */
const COVER_WIDTH = 480;

/** The height a cover lays out at, a 3 by 2 frame that cards crop to their own ratio. */
const COVER_HEIGHT = 320;

/** The elements a person edits with, which a cover does not have. */
const CONTROLS = "[role=toolbar], input, textarea, [contenteditable=true]";

/** The styles of a drawn cover, laid out where no one sees it. */
const styles = style.create({
    // lay it out at a card's size, unseen in the viewport, where its pictures load
    holder: {
        display: "grid",
        position: "fixed",
        insetBlockStart: 0,
        insetInlineStart: 0,
        inlineSize: COVER_WIDTH,
        blockSize: COVER_HEIGHT,
        opacity: 0,
        pointerEvents: "none",
        color: color.foreground,
    },
});

/** Draw an object's cover and store it, unless another person did or this one may not write. */
export default function CoverCapture(properties: {
    /** The object. */
    readonly object: CoverObject;
    /** Go on once it is stored or left as it is. */
    readonly onEnd: () => void;
}): JSX.Element {
    // read the stored cover and the last change
    const { object, onEnd } = untrack(() => ({
        object: properties.object,
        onEnd: properties.onEnd,
    }));
    const { type, reference } = object;
    const state = useCoverState(object);
    const client = useClient({ cover }, { scope: () => reference.scope });
    const mount = useMount();
    const telemetry = useTelemetry();
    const environment = useEnvironment();

    // draw one that is outdated, for a person who may write the object
    const [isDue, setDue] = createSignal(false, { ownedWrite: true });
    const run = (work: () => Promise<boolean>) => {
        void environment.scheduler
            .task(async () => {
                if (!(await work())) {
                    onEnd();
                }
            })
            .catch((error: unknown) => {
                // leave a lost line to the next change or its return, and report the rest
                if (!Failure.isOutage(Failure.of(error))) {
                    telemetry.captureException(error);
                }
                onEnd();
            });
    };
    let isStarted = false;
    createEffect(
        () => (state.isRead() ? state.isOutdated() : undefined),
        (isOutdated) => {
            // decide once, when both are read
            if (isOutdated === undefined || isStarted) {
                return;
            }
            isStarted = true;
            run(async () => {
                // check that the person may write the object
                const replica = present(
                    mount().clients().get(reference.scope),
                    `the client of scope '${reference.scope}'`,
                );
                const isWritable =
                    isOutdated &&
                    (await Subscription.read(replica.$check(type, reference.id, "write")));
                setDue(isWritable);

                return isWritable;
            });
        },
    );

    // store both schemes once the cover paints
    const capture = async (holder: HTMLElement) => {
        // note which change it draws
        const changedAt = untrack(state.changedAt);

        // wait for its parts, and leave the stored cover where one fails or takes too long
        if (!(await isPainted(holder, environment.clock))) {
            telemetry.log.info("destack.view.cover.skipped", { "destack.object.type": type.name });

            return;
        }

        // remove the stored cover of an object with nothing to draw
        const element = holder.firstElementChild;
        const stored = untrack(state.stored);
        if (element === null) {
            if (stored !== undefined) {
                await client.cover.delete({ id: stored.id });
            }

            return;
        }

        // refuse an editor in place of a cover
        if (!(element instanceof HTMLElement)) {
            throw new TypeError(`cover of '${type.name}' is invalid: it draws no HTML`);
        }
        const control = element.querySelector(CONTROLS);
        if (control !== null) {
            const kind = control.getAttribute("role") ?? control.localName;
            throw new TypeError(`cover of '${type.name}' is invalid: it has a ${kind}`);
        }

        // draw it in both schemes, and leave one that changed meanwhile to its next pause
        const draw = async (scheme: DrawingScheme) =>
            await Drawing.capture(element, scheme, environment.network);
        const [light, dark] = [await draw("light"), await draw("dark")];
        if (untrack(state.changedAt) !== changedAt) {
            return;
        }

        // replace the stored cover
        const upload = async (blob: Blob, scheme: DrawingScheme) =>
            await client.cover.upload(blob, {
                name: `${scheme}.${blob.type.replace("image/", "")}`,
                type: blob.type,
            }).done;
        const [lightFile, darkFile] = await Promise.all([
            upload(light, "light"),
            upload(dark, "dark"),
        ]);
        await client.cover.create({
            parent: { packageId: reference.packageId, type: reference.type, id: reference.id },
            light: lightFile,
            dark: darkFile,
        });
    };
    const start = (holder: HTMLElement) => {
        // draw it in Destack's own theme, as everyone who reads the object sees it
        destackTheme.apply(holder.style, DEFAULT_DISPLAY);
        run(async () => {
            await capture(holder);

            return false;
        });
    };
    const drawn = untrack(() =>
        present(
            mount().covers.find((each) => each.type.same(type)),
            `the cover of '${type.name}'`,
        ),
    );
    const Cover = dynamic(() => drawn.component);

    // mark it busy until its first content is there
    const [isSettled, setSettled] = createSignal(false, { ownedWrite: true });

    return (
        <Show when={isDue()}>
            <div
                ref={start}
                aria-busy={isSettled() ? undefined : "true"}
                aria-hidden="true"
                inert
                {...style.attrs(text.base, styles.holder)}
            >
                <ThemeContext value={() => destackTheme}>
                    <DisplayContext value={() => DEFAULT_DISPLAY}>
                        <CoverCaptureContext value={reference}>
                            <Loading fallback={<span aria-busy="true" />}>
                                <Cover reference={reference} />
                                <CoverEnd onSettled={() => void setSettled(true)} />
                            </Loading>
                        </CoverCaptureContext>
                    </DisplayContext>
                </ThemeContext>
            </div>
        </Show>
    );
}

/** Tell once the content of its boundary is there. */
function CoverEnd(properties: {
    /** Go on with the content. */
    readonly onSettled: () => void;
}): JSX.Element {
    onSettled(() => {
        properties.onSettled();
    });

    return null;
}

/** Wait until an element's parts, fonts and two frames are there, answering whether all came. */
async function isPainted(element: HTMLElement, clock: Clock): Promise<boolean> {
    // wait again for parts that start to load meanwhile
    do {
        if (!(await isLoaded(element, clock))) {
            return false;
        }

        // wait for two frames, which a hidden page does not paint
        await document.fonts.ready;
        if (document.visibilityState === "visible") {
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
        }
    } while (isBusy(element));

    return element.querySelector(FAILED) === null;
}

/** Wait until nothing in an element loads, answering whether all of it came within the limit. */
async function isLoaded(element: HTMLElement, clock: Clock): Promise<boolean> {
    // look again on each change, as each part shows once it has loaded
    const isWhole = () => element.querySelector(FAILED) === null;
    const settled = Promise.withResolvers<boolean>();
    const observer = new MutationObserver(() => {
        if (!isBusy(element)) {
            settled.resolve(isWhole());
        }
    });
    observer.observe(element, { attributes: true, childList: true, subtree: true });
    const limit = clock.setTimeout(() => settled.resolve(false), COVER_TIMEOUT);
    if (!isBusy(element)) {
        settled.resolve(isWhole());
    }

    // stop looking once settled
    try {
        return await settled.promise;
    } finally {
        observer.disconnect();
        clock.clearTimeout(limit);
    }
}

/** Report whether an element or a part of it still loads. */
function isBusy(element: HTMLElement): boolean {
    return element.matches(BUSY) || element.querySelector(BUSY) !== null;
}

/** Follow the scheme an element draws in, as its theme, display or device changes. */
export function useDrawingScheme(element: Accessor<Element | undefined>): Accessor<DrawingScheme> {
    // read it again on each change of what sets it
    const theme = useTheme();
    const display = useDisplay();
    const prefersDark = createPrefersDark();
    const [scheme, setScheme] = createSignal<DrawingScheme>("light", { ownedWrite: true });
    createEffect(
        () => [element(), theme(), display(), prefersDark()] as const,
        ([shown]) => {
            if (shown !== undefined) {
                setScheme(Drawing.schemeOf(shown));
            }
        },
    );

    return scheme;
}
