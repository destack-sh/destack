import { expect, onTestFinished, test, vi } from "@destack/test";
import { flush, type JSX } from "@destack/view";
import { PreviewCaptureContext } from "@destack/view/media";
import { render } from "@destack/view/test";
import { onNear } from "./index.ts";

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
            <PreviewCaptureContext value={true}>
                <Picture name="capture" />
            </PreviewCaptureContext>
        </>
    ));
    flush();

    expect(ran).toEqual(["capture"]);
});
