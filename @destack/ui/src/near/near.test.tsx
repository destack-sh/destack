import { expect, onTestFinished, test, vi } from "@destack/test";
import { CoverCaptureContext, createSignal, flush, type JSX } from "@destack/view";
import { render } from "@destack/view/test";
import { note } from "../test/wiki.ts";
import { NearContext, onNear } from "./index.ts";

/** The object the capture is for. */
const CAPTURED = note.reference("space-1", "note-1");

test("run at once in a capture, whatever the observer reports", () => {
    // report no element as near the screen
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            /** Observe an element without a report. */
            readonly observe = vi.fn();
            /** Stop observing. */
            readonly disconnect = vi.fn();
        },
    );
    onTestFinished(() => void vi.unstubAllGlobals());

    // render the same picture on a page and in a capture
    const ran: string[] = [];
    function Picture(properties: { readonly name: string }): JSX.Element {
        let element: HTMLSpanElement | undefined;
        onNear(
            () => element,
            () => ran.push(properties.name),
        );

        return <span ref={(created) => (element = created)} />;
    }
    render(() => (
        <>
            <Picture name="page" />
            <CoverCaptureContext value={CAPTURED}>
                <Picture name="capture" />
            </CoverCaptureContext>
        </>
    ));
    flush();

    expect(ran).toEqual(["capture"]);
});

test("run once all of a page renders", () => {
    // report no element as near the screen
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            /** Observe an element without a report. */
            readonly observe = vi.fn();
            /** Stop observing. */
            readonly disconnect = vi.fn();
        },
    );
    onTestFinished(() => void vi.unstubAllGlobals());

    // render a picture far from the screen
    const ran: string[] = [];
    const [isWhole, setWhole] = createSignal(false);
    function Picture(): JSX.Element {
        let element: HTMLSpanElement | undefined;
        onNear(
            () => element,
            () => ran.push("picture"),
        );

        return <span ref={(created) => (element = created)} />;
    }
    render(() => (
        <NearContext value={isWhole}>
            <Picture />
        </NearContext>
    ));
    flush();
    const before = [...ran];

    // render everything, twice
    for (const next of [true, false, true]) {
        setWhole(next);
        flush();
    }

    expect({ before, ran }).toEqual({ before: [], ran: ["picture"] });
});
