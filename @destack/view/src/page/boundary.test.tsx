import { expect, test, vi } from "@destack/test";
import { ViewState } from "../declare/state.ts";
import { ViewError } from "../error/error.ts";
import { ObjectError } from "@destack/object";
import { render } from "../test/index.ts";
import { Boundary } from "./boundary.ts";
import { OutdatedContext } from "./context.ts";

/** Render a failing child under a boundary, answering the state it shows. */
function shownState(failure: Error, isOutdated: boolean): string {
    // throw the failure in place, showing the state its boundary reads
    vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    const Failing = () => {
        throw failure;
    };
    const { container } = render(() => (
        <OutdatedContext value={() => isOutdated}>
            <Boundary
                ungranted="show"
                fallback={(properties) => <p>{ViewState.of(properties.failure)}</p>}
            >
                <Failing />
            </Boundary>
        </OutdatedContext>
    ));

    return container.textContent ?? "";
}

/** Fail a view module's import. */
function unreachable(): Error {
    return ViewError.of("MODULE_UNREACHABLE", "could not load view module");
}

test("read an unloadable module on an outdated page as its build", () => {
    // fail a module's import on an outdated page and on a current one
    expect([shownState(unreachable(), true), shownState(unreachable(), false)]).toEqual([
        "outdated",
        "failed",
    ]);
});

test("keep other failures of an outdated page as they are", () => {
    // refuse a read on an outdated page
    const refused = ObjectError.of("OBJECT_NOT_FOUND", "cannot read page 'page-1': not found");

    expect(shownState(refused, true)).toEqual("not-found");
});
