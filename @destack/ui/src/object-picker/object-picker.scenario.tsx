import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { type Choice, defineObject, field, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { createSignal } from "@destack/view";
import { Command } from "../command/index.ts";
import { Stack } from "../stack/index.ts";
import {
    ObjectPicker,
    ObjectPickerInput,
    ObjectPickerItem,
    ObjectPickerItems,
    ObjectPickerList,
    ObjectPickerValues,
} from "./object-picker.tsx";

/** A project, with an icon and a color people choose. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the project is called. */
            name: field.string(schema.string()).labeled(t.context("label")`Name`),
        },
        access: { permissions: { write: none() } },
        traits: [presentable({ icon: true, color: true })],
    },
    (method) => ({ edit: method.update() }),
);

/** A search for a project, its list empty until projects are found. */
export const objectPickerProjects = defineScenario({
    of: ObjectPicker,
    name: "projects",
    description: t`A search for a project, its list empty until projects are found.`,
    render: () => {
        // show the project picked under the picker
        const [picked, setPicked] = createSignal<Choice | undefined>(undefined);

        return (
            <Stack space="2">
                <Command>
                    <ObjectPicker types={[project]}>
                        <ObjectPickerInput />
                        <ObjectPickerList>
                            <ObjectPickerItems>
                                {(choice) => (
                                    <ObjectPickerItem choice={choice} onSelect={setPicked}>
                                        <ObjectPickerValues choice={choice} />
                                    </ObjectPickerItem>
                                )}
                            </ObjectPickerItems>
                        </ObjectPickerList>
                    </ObjectPicker>
                </Command>
                <p>{picked()?.title}</p>
            </Stack>
        );
    },
});
