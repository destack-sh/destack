import { expect, onTestFinished, test, vi } from "@destack/test";
import { flush, type JSX } from "@destack/view";
import { PreviewCaptureContext } from "@destack/view";
import { render } from "@destack/view/test";
import { note } from "../test/wiki.ts";
import { onNear } from "./index.ts";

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
            <PreviewCaptureContext value={CAPTURED}>
                <Picture name="capture" />
            </PreviewCaptureContext>
        </>
    ));
    flush();

    expect(ran).toEqual(["capture"]);
});
