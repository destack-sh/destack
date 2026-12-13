import { t } from "@destack/locale";
import type { Choice } from "@destack/object";
import { schema } from "@destack/schema";
import { PaletteSources } from "@destack/view/palette";
import { createMemo, type JSX, useObjectStoreDescription, useLocale } from "@destack/view";
import { ChoiceItems } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render a switch row per command palette source. */
export function PaletteSourcesInput(properties: ValueInputProperties): JSX.Element {
    // read the sources: windows, spaces, recent objects and each package with views
    const locale = useLocale();
    const description = useObjectStoreDescription();
    const packages = createMemo(async () => {
        const served = description();

        return await Promise.all(
            served.packages.map(async (each) => ({ each, declared: await served.package(each) })),
        );
    });
    const sources = (): Choice[] => [
        { value: "windows", title: locale().render(t.context("option")`Windows`) },
        { value: "spaces", title: locale().render(t.context("option")`Spaces`) },
        { value: "recent", title: locale().render(t.context("option")`Recent`) },
        ...packages().flatMap(({ each, declared }) =>
            declared === undefined || declared.views.length === 0
                ? []
                : [{ value: each.packageId, title: locale().render(declared.title) }],
        ),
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
