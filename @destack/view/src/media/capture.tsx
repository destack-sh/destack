import type { Clock } from "@destack/environment";
import { type ObjectType, preview, revision } from "@destack/object";
import { Subscription } from "@destack/object/client";
import * as style from "@destack/style";
import type { JSX } from "@solidjs/web";
import { useEnvironment, useMount, useTelemetry } from "../page/context.ts";
import { PreviewCaptureContext } from "../page/preview.ts";
import { useDisplay, useTheme } from "../page/theme.ts";
import { createPrefersDark } from "../primitives/media.ts";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { debounce } from "../primitives/scheduled.ts";
import { useClient, useQuery } from "../scope/query.ts";
import { Show } from "../solid/flow.ts";
import { type Accessor, createEffect, createSignal, onCleanup } from "../solid/reactive.ts";
import { Preview, type PreviewScheme } from "./preview.ts";

/** The parts of a picture that still load. */
const BUSY = "[aria-busy=true]";

/** How long a preview waits for its picture to load, far above a page's first load. */
const PREVIEW_TIMEOUT = 10_000;

/** How long edits pause before a preview draws anew, so a burst of edits draws once. */
export const PREVIEW_PAUSE = 2000;

/** The width a picture lays out at, as a wide gallery card. */
const PICTURE_WIDTH = 480;

/** The height a picture lays out at, a 3 by 2 frame that cards crop to their own ratio. */
const PICTURE_HEIGHT = 320;

/** The elements a person edits with, which a picture does not have. */
const CONTROLS = "[role=toolbar], input, textarea, [contenteditable=true]";

/** The styles of a preview's picture, laid out where no one sees it. */
const styles = style.create({
    // lay it out at a card's size, unseen in the viewport, where its pictures load
    holder: {
        display: "grid",
        position: "fixed",
        insetBlockStart: 0,
        insetInlineStart: 0,
        inlineSize: PICTURE_WIDTH,
        blockSize: PICTURE_HEIGHT,
        opacity: 0,
        pointerEvents: "none",
    },
});

/** The properties of an object's preview capture. */
export interface PreviewCaptureProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly reference: Accessor<ObjectReference>;
    /** The picture to capture, as cards show the object. */
    readonly children: JSX.Element;
}

/** Capture an object's picture as its preview once edits pause, when it changed since the last. */
export function PreviewCapture(properties: PreviewCaptureProperties): JSX.Element {
    // refuse an object without a history, which dates its changes
    if (properties.object.declared.tracked === undefined) {
        throw new TypeError(
            `cannot capture a preview of '${properties.object.name}': it keeps no history`,
        );
    }

    // read the stored preview of the object
    const client = useClient({ preview, revision }, { scope: () => properties.reference().scope });
    const mount = useMount();
    const telemetry = useTelemetry();
    const environment = useEnvironment();
    const parent = () => {
        const { packageId, type, id } = properties.reference();

        return { packageId, type, id };
    };
    const stored = useQuery(() => client.preview.findMany({ where: { parent: parent() } }));

    // date the object's last change by its newest revision, once the stored preview is read
    const revisions = useQuery(() =>
        client.revision.findMany({
            where: { parent: parent() },
            orderBy: { endedAt: "desc" },
            limit: 1,
        }),
    );
    const changedAt = () => (stored.status() === "pending" ? undefined : revisions()[0]?.endedAt);

    // lay out the picture once edits pause, when the person may write the object
    const [isDue, setDue] = createSignal(false, { ownedWrite: true });
    const paused = debounce(
        (changed: number) => {
            void environment.scheduler
                .task(async () => {
                    // redraw when the stored picture is older than the last change
                    const [current] = stored();
                    const isStale = current === undefined || current.updatedAt < changed;

                    // draw only for a person who may write the object
                    const { scope, id } = properties.reference();
                    const replica = present(
                        mount().clients().get(scope),
                        `the client of scope '${scope}'`,
                    );
                    const isWritable = await Subscription.read(
                        replica.$check(properties.object, id, "write"),
                    );
                    setDue(isStale && isWritable);
                })
                .catch((error: unknown) => telemetry.captureException(error));
        },
        PREVIEW_PAUSE,
        environment.clock,
    );

    // follow the object's last change, from the start on
    createEffect(changedAt, (changed) => {
        if (changed !== undefined) {
            paused(changed);
        }
    });
    onCleanup(() => paused.clear());

    // capture both schemes once the picture paints, then replace the stored preview
    const capture = async (holder: HTMLElement) => {
        // wait for its fonts and two frames
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);

        // read the picture, the holder's one child
        const element = holder.firstElementChild;
        if (!(element instanceof HTMLElement)) {
            throw new TypeError("cannot capture a preview: its picture is no element");
        }

        // refuse an editor in place of a picture
        const control = element.querySelector(CONTROLS);
        if (control !== null) {
            const kind = control.getAttribute("role") ?? control.localName;
            throw new TypeError(`cannot capture a preview: its picture has a ${kind}`);
        }

        // wait for what loads in it, and keep the stored preview where that takes too long
        if (!(await isLoaded(element, environment.clock))) {
            telemetry.log.info("destack.view.preview.skipped", {
                "destack.object.type": properties.object.name,
            });

            return;
        }

        // draw and upload it in a scheme
        const upload = async (scheme: PreviewScheme) => {
            const blob = await Preview.capture(element, scheme, environment.network);
            const extension = blob.type.replace("image/", "");

            return await client.preview.upload(blob, {
                name: `${scheme}.${extension}`,
                type: blob.type,
            }).done;
        };
        const [light, dark] = await Promise.all([upload("light"), upload("dark")]);
        await client.preview.create({ parent: parent(), light, dark });
    };
    const start = (holder: HTMLElement) => {
        // capture the picture as the page's work, then lay it away
        void environment.scheduler
            .task(async () => await capture(holder))
            .catch((error: unknown) => telemetry.captureException(error))
            .finally(() => setDue(false));
    };

    return (
        <Show when={isDue()}>
            <div ref={start} aria-hidden="true" inert {...style.attrs(styles.holder)}>
                <PreviewCaptureContext value={properties.reference()}>
                    {properties.children}
                </PreviewCaptureContext>
            </div>
        </Show>
    );
}

/** Wait until nothing in an element loads, answering whether that came within the limit. */
async function isLoaded(element: HTMLElement, clock: Clock): Promise<boolean> {
    // look again on each change, as each part shows once it has loaded
    const isBusy = () => element.querySelector(BUSY) !== null;
    const settled = Promise.withResolvers<boolean>();
    const observer = new MutationObserver(() => {
        if (!isBusy()) {
            settled.resolve(true);
        }
    });
    observer.observe(element, { attributes: true, childList: true, subtree: true });
    const limit = clock.setTimeout(() => settled.resolve(false), PREVIEW_TIMEOUT);
    if (!isBusy()) {
        settled.resolve(true);
    }

    // stop looking once settled
    try {
        return await settled.promise;
    } finally {
        observer.disconnect();
        clock.clearTimeout(limit);
    }
}

/** Follow the scheme an element draws in, as its theme, display or device changes. */
export function usePreviewScheme(element: Accessor<Element | undefined>): Accessor<PreviewScheme> {
    // read it again on each change of what sets it
    const theme = useTheme();
    const display = useDisplay();
    const prefersDark = createPrefersDark();
    const [scheme, setScheme] = createSignal<PreviewScheme>("light", { ownedWrite: true });
    createEffect(
        () => [element(), theme(), display(), prefersDark()] as const,
        ([shown]) => {
            if (shown !== undefined) {
                setScheme(Preview.schemeOf(shown));
            }
        },
    );

    return scheme;
}
