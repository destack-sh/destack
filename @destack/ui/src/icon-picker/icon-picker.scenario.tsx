import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import {
    IconPicker,
    IconPickerCategories,
    IconPickerContent,
    IconPickerFooter,
    IconPickerSearch,
} from "./icon-picker.tsx";

/** A project's icon picked from the icon set by category. */
export const iconPickerProjectIcon = defineScenario({
    of: IconPicker,
    name: "projectIcon",
    description: t`A project's icon picked from the icon set by category, with a search, a bar of the categories, the active icon's name and a note while nothing matches.`,
    render: (properties) => (
        <IconPicker {...properties} onIconSelect={() => undefined}>
            <IconPickerSearch />
            <IconPickerContent />
            <IconPickerCategories />
            <IconPickerFooter />
        </IconPicker>
    ),
    when: [
        {
            set: {
                columns: 9,
            },
        },
    ],
});

/** A picker whose search finds no icon, showing its note. */
export const iconPickerEmpty = defineScenario({
    of: IconPicker,
    name: "empty",
    description: t`A picker whose search finds no icon, showing its note.`,
    render: (properties) => (
        <IconPicker {...properties} onIconSelect={() => undefined}>
            <IconPickerSearch defaultValue="qqqqq" />
            <IconPickerContent />
        </IconPicker>
    ),
});
