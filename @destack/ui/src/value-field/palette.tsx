import { t } from "@destack/locale";
import type { Choice } from "@destack/object";
import { schema } from "@destack/schema";
import { PaletteSources } from "@destack/view/palette";
import { createMemo, type JSX, useDescription, useLocale } from "@destack/view";
import { App } from "./app.tsx";
import { ChoicesInput } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render the command palette's sources as a toggle each, on unless the person turned it off. */
export function PaletteSourcesInput(properties: ValueInputProperties): JSX.Element {
    // read the sources: windows, spaces and recent objects, then each app once the description loads
    const locale = useLocale();
    const description = useDescription();
    const apps = createMemo(async () => await App.of(description()));
    const sources = (): Choice[] => [
        { value: "windows", title: locale.render(t.context("option")`Windows`) },
        { value: "spaces", title: locale.render(t.context("option")`Spaces`) },
        { value: "recent", title: locale.render(t.context("option")`Recent`) },
        ...App.choices(apps(), locale),
    ];
    const off = (): ReadonlySet<string> =>
        new Set(
            Object.entries(PaletteSources.safeParse(properties.value).data ?? {})
                .filter(([, isOn]) => isOn === false)
                .map(([source]) => source),
        );
    const all = (): string[] => sources().map((source) => schema.string().parse(source.value));

    // show the sources on, and write each one left off as off, as every other one is on
    return (
        <ChoicesInput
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
