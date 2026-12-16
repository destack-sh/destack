import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Kbd } from "../kbd/index.ts";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
    InputGroupText,
} from "./input-group.tsx";

/** A note search with a leading icon, its shortcut and a clear button. */
export const inputGroupNoteSearch = defineScenario({
    of: InputGroup,
    name: "noteSearch",
    render: () => (
        <InputGroup>
            <InputGroupInput type="search" placeholder="Search notes" aria-label="Search notes" />
            <InputGroupAddon>
                <InputGroupText>
                    <Icon icon="search" />
                </InputGroupText>
            </InputGroupAddon>
            <InputGroupAddon align="inline-end">
                <Kbd>⌘K</Kbd>
                <InputGroupButton isIconOnly size="sm" aria-label="Clear search">
                    <Icon icon="x" />
                </InputGroupButton>
            </InputGroupAddon>
        </InputGroup>
    ),
});

/** The note search marked invalid. */
export const inputGroupNoteSearchInvalid = defineScenario({
    of: InputGroup,
    name: "noteSearchInvalid",
    render: () => (
        <InputGroup>
            <InputGroupInput
                type="search"
                placeholder="Search notes"
                aria-label="Search notes"
                aria-invalid="true"
            />
            <InputGroupAddon>
                <InputGroupText>
                    <Icon icon="search" />
                </InputGroupText>
            </InputGroupAddon>
        </InputGroup>
    ),
});

/** A note's link with its address beside the field. */
export const inputGroupAddonDefault = defineScenario({
    of: InputGroupAddon,
    name: "default",
    render: (properties) => (
        <InputGroup>
            <InputGroupInput defaultValue="groceries" aria-label="Link" />
            <InputGroupAddon {...properties}>
                <InputGroupText>notes.example/</InputGroupText>
            </InputGroupAddon>
        </InputGroup>
    ),
});

/** A note's title typed into its group, beside its character limit. */
export const inputGroupInputDefault = defineScenario({
    of: InputGroupInput,
    name: "default",
    render: (properties) => (
        <InputGroup>
            <InputGroupInput aria-label="Title" {...properties} />
            <InputGroupAddon align="inline-end">
                <InputGroupText>40</InputGroupText>
            </InputGroupAddon>
        </InputGroup>
    ),
    when: [{ set: { placeholder: "Untitled" } }],
});
