import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { omit } from "@destack/view";
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "./select.tsx";

/** The sort order of a note list. */
export const selectDefault = defineScenario({
    of: Select,
    name: "default",
    description: t`The sort order of a note list.`,
    render: (properties) => (
        <Select {...properties}>
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectGroup>
                    <SelectLabel>Date</SelectLabel>
                    <SelectItem value="updated">Last edited</SelectItem>
                    <SelectItem value="created">Created</SelectItem>
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="title">Title</SelectItem>
            </SelectContent>
        </Select>
    ),
    when: [
        {
            set: {
                name: "sort",
                "aria-label": "Sort by",
            },
        },
    ],
});

/** The sort order of a note list before one is chosen. */
export const selectEmpty = defineScenario({
    of: Select,
    name: "empty",
    description: t`The sort order of a note list before one is chosen.`,
    render: (properties) => (
        <Select {...properties}>
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="updated">Last edited</SelectItem>
                <SelectItem value="title">Title</SelectItem>
            </SelectContent>
        </Select>
    ),
    when: [
        {
            set: {
                name: "sort",
                "aria-label": "Sort by",
                placeholder: "Sort by…",
            },
        },
    ],
});

/** The tags of a note, several chosen at once. */
export const selectMultiple = defineScenario({
    of: Select,
    name: "multiple",
    description: t`The tags of a note, several chosen at once.`,
    render: (properties) => (
        <Select
            {...omit(properties, "multiple", "value", "defaultValue", "onValueChange")}
            name="tags"
            aria-label="Tags"
            multiple
            defaultValue={["travel", "family"]}
        >
            <SelectItem value="travel">Travel</SelectItem>
            <SelectItem value="food">Food</SelectItem>
            <SelectItem value="family">Family</SelectItem>
        </Select>
    ),
});

/** The sort order of a note list marked invalid. */
export const selectInvalid = defineScenario({
    of: Select,
    name: "invalid",
    description: t`The sort order of a note list marked invalid.`,
    render: (properties) => (
        <Select {...properties}>
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="updated">Last edited</SelectItem>
                <SelectItem value="title">Title</SelectItem>
            </SelectContent>
        </Select>
    ),
    when: [
        {
            set: {
                name: "sort",
                "aria-label": "Sort by",
                placeholder: "Sort by…",
                "aria-invalid": "true",
            },
        },
    ],
});
