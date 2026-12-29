import { testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { CallError } from "@destack/object";
import { OriginView } from "./view.ts";

/** The universe's origin. */
const UNIVERSE = "https://destack.app";

test("let a page's own space frame it, and nobody the universe's pages", () => {
    // name a host of the page's space, one of another space, and lookalikes of the universe
    const pages = [
        ["https://notes--home--ada.destack.space", "https://home--ada.destack.space"],
        ["https://notes--home--ada.destack.space", "https://home--bob.destack.space"],
        [UNIVERSE, UNIVERSE],
        [UNIVERSE, "https://home--destack.app"],
        [UNIVERSE, "https://notes--home--destack.app"],
    ] as const;
    const ancestors = pages.map(([origin, host]) => {
        const page = new URL("/approval", origin);
        page.searchParams.set("host", host);

        return OriginView.ancestors(page, UNIVERSE);
    });

    expect(ancestors).toEqual([
        "'self' https://home--ada.destack.space",
        "'self'",
        "'none'",
        "'none'",
        "'none'",
    ]);
});

test("refuse a request by who ended it", async () => {
    // refuse a stream the server aborts, and one its caller left
    await using simulation = testSimulation();
    const { telemetry } = simulation.environment("test");
    const stopped = new DOMException("the connection closed", "AbortError");
    const open = new Request("https://notes--home--ada.destack.space/.destack/reload");
    const left = new Request(open, { signal: AbortSignal.abort() });
    const refusals = [open, left].map((request) => OriginView.refuse(request, stopped, telemetry));
    const answers = refusals.map(async (refusal) => {
        const body = CallError.fromJson(await refusal.json());

        return [refusal.status, body?.code, body?.message];
    });

    // answer the first as unavailable, so its page opens the stream again
    expect(await Promise.all(answers)).toEqual([
        [503, "SERVICE_UNAVAILABLE", "the server stopped the call"],
        [499, "CLIENT_CLOSED_REQUEST", "the caller closed the call"],
    ]);
});
