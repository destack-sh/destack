import { t } from "@destack/locale";
import { ModuleMetadata, PackageId } from "@destack/package";
import { expect, test } from "@destack/test";
import { testMount } from "../test/index.ts";
import { ViewError } from "../error/index.ts";
import { PageLocalization } from "./localization.ts";

/** The page's own package. */
const PAGE = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

/** A library of the page's build. */
const LIBRARY = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** An app of the page's space. */
const APP = PackageId.parse("package-01996ab0-0000-7000-8000-000000000003");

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
        const module = ModuleMetadata.parse({
            package: { id, name: "@example/any", version: "2026.12.0" },
        });
        page.localization().render(t.withModule(module)`Close`);
    }

    expect(asked.toSorted()).toEqual([
        `locale/${APP}/en-001.json`,
        `locale/${APP}/en-150.json`,
        `locale/${APP}/en-CH.json`,
    ]);
});
