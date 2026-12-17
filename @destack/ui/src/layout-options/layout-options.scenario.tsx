import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type Layout } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { createSignal, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Popover } from "../popover/index.ts";
import { Separator } from "../separator/index.ts";
import {
    LayoutOptions,
    LayoutOptionsContent,
    LayoutOptionsEmptyGroups,
    LayoutOptionsFields,
    LayoutOptionsFooter,
    LayoutOptionsGrouping,
    LayoutOptionsDisplay,
    LayoutOptionsChildren,
    LayoutOptionsNote,
    LayoutOptionsOrdering,
    LayoutOptionsGroup,
    LayoutOptionsTrigger,
} from "./layout-options.tsx";

/** A note, with how much it matters and when it is due. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`title`),
            /** How much the note matters. */
            priority: field
                .integer({
                    1: { title: t.context("option")`High`, icon: "signal-high" },
                    2: { title: t.context("option")`Low`, icon: "signal-low" },
                })
                .labeled(t.context("label")`priority`),
            /** When the note is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
        access: { permissions: { write: none() } },
    },
    (method) => ({
        edit: method.update({ fields: ["title", "priority", "dueOn"] }),
    }),
);

/** The notes by priority, as a list, showing when each is due. */
const VIEW: Layout = {
    name: "priorities",
    title: t.context("title")`Notes by priority`,
    groupBy: ["priority"],
    display: { kind: "list" },
    fields: ["dueOn"],
};

/** A layout of notes the person arranged, its options open. */
export const layoutOptionsNotes = defineScenario({
    of: LayoutOptions,
    name: "notes",
    render: () => {
        // keep the layout as the person arranges it
        const [layout, setView] = createSignal(VIEW);
        const [isOpen, setOpen] = createSignal(true);
        const locale = useLocale();

        return (
            <LayoutOptions object={note} layout={layout()} onLayoutChange={setView}>
                <Popover open={isOpen()} onOpenChange={setOpen}>
                    <LayoutOptionsTrigger />
                    <LayoutOptionsContent>
                        <LayoutOptionsGroup>
                            <LayoutOptionsDisplay displays={["list", "board"]} />
                        </LayoutOptionsGroup>
                        <Separator />
                        <LayoutOptionsGroup>
                            <LayoutOptionsGrouping />
                            <LayoutOptionsOrdering />
                        </LayoutOptionsGroup>
                        <Separator />
                        <LayoutOptionsGroup>
                            <LayoutOptionsEmptyGroups />
                            <LayoutOptionsChildren />
                        </LayoutOptionsGroup>
                        <Separator />
                        <LayoutOptionsGroup>
                            <LayoutOptionsFields fields={["priority", "dueOn"]} properties={{}} />
                        </LayoutOptionsGroup>
                        <Show when={layout() !== VIEW}>
                            <Separator />
                            <LayoutOptionsFooter>
                                <LayoutOptionsNote>
                                    {locale().render(t`Changed by you`)}
                                </LayoutOptionsNote>
                                <Button variant="ghost" size="sm" onClick={() => setView(VIEW)}>
                                    {locale().render(t.context("action")`Reset`)}
                                </Button>
                                <Button variant="outline" size="sm" onClick={() => setView(VIEW)}>
                                    {locale().render(t.context("action")`Use for everyone`)}
                                </Button>
                            </LayoutOptionsFooter>
                        </Show>
                    </LayoutOptionsContent>
                </Popover>
            </LayoutOptions>
        );
    },
});
