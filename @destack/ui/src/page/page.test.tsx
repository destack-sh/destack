import { expect, test } from "@destack/test";
import { createMemo, type JSX, Loading } from "@destack/view";
import { render } from "@destack/view/test";
import { AsyncBoundary } from "../boundary/index.ts";
import { Page, PageMain } from "./index.ts";

/** Render a text once it loads. */
function Text(properties: { readonly of: Promise<string> }): JSX.Element {
    const text = createMemo(async () => await properties.of);

    return <>{text()}</>;
}

/** Show a page of a title above two parts that load, reading its text and its failures. */
function openPage(first: Promise<string>, second: Promise<string>): () => string {
    const { container } = render(() => (
        <Loading fallback="Loading">
            <Page>
                <PageMain>
                    <h1>Notes.</h1>
                    <AsyncBoundary fallback="First…">
                        <Text of={first} />
                    </AsyncBoundary>
                    <AsyncBoundary fallback="Second…">
                        <Text of={second} />
                    </AsyncBoundary>
                </PageMain>
            </Page>
        </Loading>
    ));

    return () => {
        const failures = container.querySelectorAll("[data-slot=boundary-failure]").length;

        return `${container.textContent} (${String(failures)} failed)`;
    };
}

test("show each part of a page once those above it show", async () => {
    // load the second part before the first
    const [first, second] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    const shown = openPage(first.promise, second.promise);
    await expect.poll(shown).toBe("Notes.First… (0 failed)");
    second.resolve("Links.");
    await second.promise;
    await expect.poll(shown).toBe("Notes.First… (0 failed)");

    // show both once the first loads
    first.resolve("Description.");
    await expect.poll(shown).toBe("Notes.Description.Links. (0 failed)");
});

test("show the parts of a page below one that fails", async () => {
    const [first, second] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    const shown = openPage(first.promise, second.promise);
    second.resolve("Links.");
    await expect.poll(shown).toBe("Notes.First… (0 failed)");

    // mark the failed part and show the next
    first.reject(new TypeError("description not found"));
    await expect.poll(shown).toBe("Notes.Something went wrongLinks. (1 failed)");
});
