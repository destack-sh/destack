import { type Message, t } from "@destack/locale";
import { type Choice, PACKAGE_KIND } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { schema } from "@destack/schema";
import { PaletteSources } from "@destack/view/palette";
import { createMemo, type JSX, useDescription, useLocale } from "@destack/view";
import { ChoiceItems } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render a switch row per command palette source. */
export function PaletteSourcesInput(properties: ValueInputProperties): JSX.Element {
    // read the sources: windows, spaces, recent objects and each app
    const locale = useLocale();
    const description = useDescription();
    const apps = createMemo(async () => await packagesWithViews(description()));
    const sources = (): Choice[] => [
        { value: "windows", title: locale.render(t.context("option")`Windows`) },
        { value: "spaces", title: locale.render(t.context("option")`Spaces`) },
        { value: "recent", title: locale.render(t.context("option")`Recent`) },
        ...apps().map((app) => ({ value: app.packageId, title: locale.render(app.title) })),
    ];
    const off = (): ReadonlySet<string> =>
        new Set(
            Object.entries(PaletteSources.safeParse(properties.value).data ?? {})
                .filter(([, isOn]) => isOn === false)
                .map(([source]) => source),
        );
    const all = (): string[] => sources().map((source) => schema.string().parse(source.value));

    // show the sources on, and write the sources turned off
    return (
        <ChoiceItems
            {...properties}
            choices={sources()}
            value={all().filter((source) => !off().has(source))}
            onValueChange={(on) => {
                const kept = new Set(schema.array(schema.string()).safeParse(on).data);
                properties.onValueChange(
                    Object.fromEntries(
                        all()
                            .filter((source) => !kept.has(source))
                            .map((source) => [source, false]),
                    ),
                );
            }}
        />
    );
}

/** Read the served packages with views, with their titles. */
async function packagesWithViews(
    served: ObjectStoreDescription,
): Promise<{ readonly packageId: string; readonly title: Message }[]> {
    // read each build's package, and take the ones with views
    const declared = await Promise.all(
        served.packages.map(async (each) => ({
            each,
            packages: await served.declarations(each, PACKAGE_KIND),
        })),
    );

    return declared.flatMap(({ each, packages }) =>
        packages
            .filter(({ description: app }) => app.views.length > 0)
            .map(({ description: app }) => ({ packageId: each.packageId, title: app.title })),
    );
}
