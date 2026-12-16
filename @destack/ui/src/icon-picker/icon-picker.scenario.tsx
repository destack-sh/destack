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
    render: (properties) => (
        <IconPicker {...properties} onIconSelect={() => undefined}>
            <IconPickerSearch defaultValue="qqqqq" />
            <IconPickerContent />
        </IconPicker>
    ),
});
