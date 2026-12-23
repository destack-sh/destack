import { Catalog, type Message, t } from "@destack/locale";
import { ModuleMetadata, PackageId } from "@destack/package";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { createRoot } from "solid-js";
import { testMount } from "../test/index.ts";
import { createEffect } from "../solid/effect.ts";
import { ViewError } from "../error/index.ts";
import { PageLocalization } from "./localization.ts";

/** The page's own package. */
const PAGE = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

/** A library of the page's build. */
const LIBRARY = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** An app of the page's space. */
const APP = PackageId.parse("package-01996ab0-0000-7000-8000-000000000003");

/** Another app of the page's space. */
const MAIL = PackageId.parse("package-01996ab0-0000-7000-8000-000000000004");

test("ask for the catalogs of an app alone, once per language", async () => {
    // open a page in Swiss English, whose builds have German catalogs
    const asked: string[] = [];
    const context = {
        ...testMount(null).context,
        catalogs: ["locale/de.json", `locale/${LIBRARY}/de.json`],
        locale: "en-CH",
    };
    const page = await PageLocalization.open(context, "", PAGE, {
        catalog: async (_url, path) => {
            asked.push(path);
            throw ViewError.peer("CATALOG", 404, "catalog not found");
        },
    });

    // render a message of each package twice
    for (const id of [PAGE, LIBRARY, APP, PAGE, LIBRARY, APP]) {
        page.localization().render(closeOf(id));
    }

    expect(asked.toSorted()).toEqual([
        `locale/${APP}/en-001.json`,
        `locale/${APP}/en-150.json`,
        `locale/${APP}/en-CH.json`,
    ]);
});

test("change the language in one render, leaving out an app that fails", async () => {
    // open a German page whose mail app cannot read French at first
    const context = {
        ...testMount(null).context,
        catalogs: ["locale/de.json", "locale/fr.json"],
        locale: "de",
    };
    const unread = [`locale/${MAIL}/fr.json`];
    const broken = new TypeError("broken");
    const page = await PageLocalization.open(context, "", PAGE, {
        catalog: async (_url, path) => {
            if (unread.at(-1) === path) {
                unread.pop();
                throw broken;
            }
            const { dependency = PAGE, locale } = present(Catalog.at(path), "a catalog's path");
            const messages = { [closeOf(dependency).id]: `Close (${locale})` };

            return { package: dependency, locale, messages };
        },
    });

    // record each render of a message of the page and of both apps
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    onTestFinished(() => reported.mockRestore());
    const renders: string[] = [];
    const draw = () => [PAGE, APP, MAIL].map((id) => page.localization().render(closeOf(id)));
    onTestFinished(
        createRoot((dispose) => {
            createEffect(draw, (drawn) => void renders.push(drawn.join(", ")));

            return dispose;
        }),
    );
    const change = async (locale: string, last: string) => {
        renders.length = 0;
        await page.change({ locale, timeZone: "UTC" });
        await vi.waitFor(() => expect(renders.at(-1)).toBe(last));

        return [...renders];
    };
    await vi.waitFor(() => expect(renders.at(-1)).toBe("Close (de), Close (de), Close (de)"));

    // expect French at once but for mail, which its next message loads, then German at once
    const french = await change("fr", "Close (fr), Close (fr), Close (fr)");
    const german = await change("de", "Close (de), Close (de), Close (de)");
    expect({ french, german, reported: reported.mock.calls }).toEqual({
        french: ["Close (fr), Close (fr), Close", "Close (fr), Close (fr), Close (fr)"],
        german: ["Close (de), Close (de), Close (de)"],
        reported: [[broken]],
    });
});

/** Write the same message in a package. */
function closeOf(id: PackageId): Message {
    const module = ModuleMetadata.parse({
        package: { id, name: "@example/any", version: "2026.12.0" },
    });

    return t.withModule(module)`Close`;
}
