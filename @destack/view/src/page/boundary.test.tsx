import { expect, test, vi } from "@destack/test";
import { present } from "@destack/schema";
import type { ViewErroredProperties } from "../declare/view.ts";
import { ViewState } from "../declare/state.ts";
import { ViewError } from "../error/error.ts";
import { ObjectError } from "@destack/object";
import { For } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { createMemo, flush } from "../solid/reactive.ts";
import { testWorld } from "../test/browser.ts";
import { render } from "../test/index.ts";
import { Boundary } from "./boundary.ts";
import { ReloadReleasesContext } from "./context.ts";

/** Render a failing child under a boundary, answering the state it shows. */
function shownState(failure: Error, isOutdated: boolean): string {
    // throw the failure in place, showing the state its boundary reads
    vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    const { container } = render(() => (
        <ReloadReleasesContext
            value={() => (isOutdated ? [{ package: null, version: "2026.12.2" }] : [])}
        >
            <Boundary
                ungranted="show"
                fallback={(properties) => <p>{ViewState.of(properties.failure)}</p>}
            >
                <Failing failure={failure} />
            </Boundary>
        </ReloadReleasesContext>
    ));

    return container.textContent ?? "";
}

/** Throw a failure while drawing. */
function Failing(properties: { readonly failure: Error }): never {
    throw properties.failure;
}

/** Fail a view module's import. */
function unreachable(): Error {
    return ViewError.of("MODULE_UNREACHABLE", "could not load view module");
}

test("read an unloadable module on an outdated page as its build", () => {
    // fail a module's import on an outdated page and on a current one
    expect([shownState(unreachable(), true), shownState(unreachable(), false)]).toEqual([
        "outdated",
        "unreachable",
    ]);
});

test("read a refused store format on an outdated page as its build", () => {
    // refuse the store format of an outdated page and of a current one
    const refused = ObjectError.of(
        "STORE_FORMAT_UNSUPPORTED",
        "format 'store.26' is not supported",
    );
    expect([shownState(refused, true), shownState(refused, false)]).toEqual([
        "outdated",
        "old-computer",
    ]);
});

test("show other failures of an outdated page", () => {
    // refuse a read on an outdated page
    const refused = ObjectError.of("OBJECT_NOT_FOUND", "cannot read page 'page-1': not found");

    expect(shownState(refused, true)).toEqual("not-found");
});

test("record drawn failures except cancelled reads", () => {
    // draw a failure and a cancelled read, each in its own boundary
    const { simulation, tab } = testWorld();
    const failures = [
        ObjectError.of("OBJECT_NOT_FOUND", "cannot read page 'page-1': not found"),
        new RangeError("invalid time value"),
        new DOMException("signal is aborted without reason", "AbortError"),
    ];
    render(
        () => (
            <For each={failures}>
                {(failure) => (
                    <Boundary ungranted="show" fallback={() => <p>Failed</p>}>
                        <Failing failure={failure} />
                    </Boundary>
                )}
            </For>
        ),
        { environment: tab },
    );

    // expect the refusal's state and the captured exception
    const recorded = simulation.telemetry.logs.map(({ eventName, attributes }) => [
        eventName,
        attributes["destack.view.state"] ?? attributes["exception.message"],
    ]);
    expect(recorded).toEqual([
        ["destack.view.failed", "not-found"],
        ["exception", "invalid time value"],
    ]);
});

test("load, fail and retry a section beside its page", async () => {
    // read outside the section what only the section shows, failing at first
    vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    const reads = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    let count = 0;
    const retries: ViewErroredProperties["retry"][] = [];
    const { container } = render(() => {
        const links = createMemo(async () => await present(reads[count++], "the read").promise);

        return (
            <main>
                <h1>Task</h1>
                <Boundary
                    ungranted="ask"
                    fallback={(properties) => {
                        retries.push(properties.retry);

                        return <p>{ViewState.of(properties.failure)}</p>;
                    }}
                >
                    <Loading fallback="loading">
                        <p>{links()}</p>
                    </Loading>
                </Boundary>
            </main>
        );
    });
    const shows = async (text: string) => {
        await expect
            .poll(() => {
                flush();

                return container.textContent;
            })
            .toBe(text);
    };

    // load the section, fail it, then load it again with the page in place
    await shows("Taskloading");
    reads[0]?.reject(new RangeError("invalid link"));
    await shows("Taskfailed");
    present(retries.at(-1), "the retry")();
    reads[1]?.resolve("linked");
    await shows("Tasklinked");
    expect(count).toBe(2);
});
