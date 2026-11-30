import { expect, test } from "@destack/test";
import { PageHost } from "./host.ts";

/** Read the host a tasks page's address names. */
function hostOf(host?: string): string | undefined {
    const url = new URL("http://tasks--home--ada.localhost:4100/tasks");
    if (host !== undefined) {
        url.searchParams.set("host", host);
    }

    return PageHost.of(url)?.origin;
}

test("take a page's host only from an installation of the page's own space", () => {
    // read the host the address names: the space's Home, another space's, a site, or none
    expect([
        hostOf("http://home--home--ada.localhost:4100"),
        hostOf("http://home--work--ada.localhost:4100"),
        hostOf("https://evil.example"),
        hostOf("not a url"),
        hostOf(),
    ]).toEqual([
        "http://home--home--ada.localhost:4100",
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});
