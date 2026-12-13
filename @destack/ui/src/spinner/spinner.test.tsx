import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { Catalog, CatalogSource, Localization, t } from "@destack/locale";
import { LocaleContext } from "@destack/view";
import { expect, test } from "@destack/test";
import { Spinner } from "./index.ts";
import { markup, render } from "@destack/view/test";

/** The German catalog this package ships of its built-in messages. */
const GERMAN = Catalog.of(
    "locale/de.json",
    CatalogSource.compile(
        CatalogSource.parse(
            JSON.parse(
                await testHost().files.readTextFile(
                    join(import.meta.dirname, "../../locale/de.json"),
                ),
            ),
        ),
    ),
    t`Loading`.package,
);

test("announce loading", () => {
    const { container } = render(() => <Spinner />);
    expect(markup(container)).toBe(
        '<span data-slot="spinner" role="status" aria-label="Loading">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></span>',
    );
});

test("announce in German", () => {
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of("de-AT", [GERMAN], { timeZone: "UTC" })}>
            <Spinner />
        </LocaleContext>
    ));
    expect(container.firstElementChild?.getAttribute("aria-label")).toBe("Wird geladen");
});
