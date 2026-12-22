import { defineScenario } from "@destack/scenario";
import { createSignal, For } from "@destack/view";
import { Button } from "../button/index.ts";
import { Field, FieldLabel } from "../field/index.ts";
import { Stack } from "../stack/index.ts";
import { Input } from "../input/index.ts";
import type { AnchorBox } from "../position/index.ts";
import { Toolbar, ToolbarButton } from "../toolbar/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Popover,
    PopoverClose,
    PopoverContent,
    PopoverState,
    PopoverDescription,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
    PopoverViewport,
} from "./index.ts";
import { viewInteraction } from "@destack/view/scenario";

/** The people of a list. */
const PEOPLE = [
    { name: "Ada", role: "Writes the plans" },
    { name: "Ben", role: "Books the trains and finds the rooms" },
    { name: "Cleo", role: "Takes the photos" },
];

/** A popover that edits the size of an image in a note. */
export const popoverImageSize = defineScenario({
    of: Popover,
    name: "imageSize",
    render: () => (
        <Popover>
            <PopoverTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Size
            </PopoverTrigger>
            <PopoverContent align="start">
                <Field orientation="horizontal">
                    <FieldLabel>Width</FieldLabel>
                    <Input type="number" name="width" value="640" />
                </Field>
            </PopoverContent>
        </Popover>
    ),
});

/** The image size popover open beside its trigger. */
export const popoverContentDefault = defineScenario({
    of: PopoverContent,
    name: "default",
    render: (properties) => (
        <Popover defaultOpen>
            <PopoverTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Size
            </PopoverTrigger>
            <PopoverContent align="start" {...properties}>
                <Field orientation="horizontal">
                    <FieldLabel>Width</FieldLabel>
                    <Input type="number" name="width" value="640" />
                </Field>
            </PopoverContent>
        </Popover>
    ),
});

/** A modal popover that renames a note, the page behind it inert while it is open. */
export const popoverRenameModal = defineScenario({
    of: Popover,
    name: "renameModal",
    render: (properties) => (
        <Popover {...properties}>
            <PopoverTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Rename
            </PopoverTrigger>
            <PopoverContent align="start">
                <Stack>
                    <Field>
                        <FieldLabel>Title</FieldLabel>
                        <Input name="title" value="Groceries" />
                    </Field>
                    <PopoverClose render={(attributes) => <Button {...attributes} />}>
                        Save
                    </PopoverClose>
                </Stack>
            </PopoverContent>
        </Popover>
    ),
    when: [
        {
            set: {
                modal: true,
                defaultOpen: true,
            },
        },
    ],
});

/** A popover titled and described for assistive technology, with a button that closes it. */
export const popoverLinkSharing = defineScenario({
    of: Popover,
    name: "linkSharing",
    render: (properties) => (
        <Popover {...properties}>
            <PopoverTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Share
            </PopoverTrigger>
            <PopoverContent align="end">
                <PopoverHeader>
                    <PopoverTitle>Link sharing</PopoverTitle>
                    <PopoverDescription>
                        Anyone with the link can view this note.
                    </PopoverDescription>
                </PopoverHeader>
                <PopoverClose render={(attributes) => <Button {...attributes} variant="outline" />}>
                    Done
                </PopoverClose>
            </PopoverContent>
        </Popover>
    ),
    when: [
        {
            set: {
                defaultOpen: true,
            },
        },
    ],
});

/** The people of a list, who share one popover that glides from one to the next. */
export const popoverPeople = defineScenario({
    of: Popover,
    name: "people",
    render: () => {
        const card = new PopoverState<(typeof PEOPLE)[number]>();

        return (
            <>
                <Stack space="2">
                    <For each={PEOPLE}>
                        {(person) => (
                            <PopoverTrigger
                                state={card}
                                payload={person}
                                render={(attributes) => (
                                    <Button {...attributes} variant="ghost">
                                        {person.name}
                                    </Button>
                                )}
                            />
                        )}
                    </For>
                </Stack>
                <Popover state={card}>
                    {(person) => (
                        <PopoverContent side="right" align="start">
                            <PopoverViewport>
                                <PopoverHeader>
                                    <PopoverTitle>{person()?.name}</PopoverTitle>
                                    <PopoverDescription>{person()?.role}</PopoverDescription>
                                </PopoverHeader>
                            </PopoverViewport>
                        </PopoverContent>
                    )}
                </Popover>
            </>
        );
    },
});

/** The toolbar of a text's selection, beside the words a person selects. */
export const popoverSelection = defineScenario({
    of: Popover,
    name: "selection",
    layout: "padded",
    render: () => {
        // follow the words selected, once the press that selects them ends
        const [box, setBox] = createSignal<AnchorBox>();
        const select = (event: { readonly currentTarget: HTMLElement }) => {
            const selection = event.currentTarget.ownerDocument.getSelection();
            const isEmpty = selection === null || selection.isCollapsed;
            setBox(isEmpty ? undefined : selection.getRangeAt(0).getBoundingClientRect());
        };

        return (
            <>
                <p onClick={select} onKeyUp={select}>
                    Take the early tram to the lake, then walk up to the pass before noon.
                </p>
                <Popover
                    open={box() !== undefined}
                    onOpenChange={(isOpen) => {
                        if (!isOpen) {
                            setBox(undefined);
                        }
                    }}
                >
                    <PopoverContent anchor={box()} side="top" width="fit">
                        <Toolbar aria-label="Format">
                            <ToolbarButton isIconOnly size="sm" variant="ghost" aria-label="Bold">
                                <Icon icon="letter-b" />
                            </ToolbarButton>
                            <ToolbarButton isIconOnly size="sm" variant="ghost" aria-label="Italic">
                                <Icon icon="italic" />
                            </ToolbarButton>
                            <ToolbarButton isIconOnly size="sm" variant="ghost" aria-label="Link">
                                <Icon icon="link" />
                            </ToolbarButton>
                        </Toolbar>
                    </PopoverContent>
                </Popover>
            </>
        );
    },
});

/** A wide popover whose trigger has room for it only above, and to neither side. */
export const popoverAbove = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "above",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <div style={{ position: "absolute", top: "440px", left: "500px" }}>
            <Popover>
                <PopoverTrigger render={(attributes) => <Button {...attributes}>Emoji</Button>} />
                <PopoverContent width="fit" align="end">
                    <div style={{ width: "900px", height: "380px" }}>Smileys</div>
                </PopoverContent>
            </Popover>
        </div>
    ),
    when: [
        { click: { role: "button", name: "Emoji" }, then: [{ count: { text: "Smileys" }, is: 1 }] },

        // press the trigger again, which the popover leaves free
        { click: { role: "button", name: "Emoji" }, then: [{ count: { text: "Smileys" }, is: 0 }] },
    ],
});

/** Hand the focus back to a modal popover's trigger as it closes. */
export const popoverRefocusTriggerOnClose = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "refocusTriggerOnClose",
    from: popoverRenameModal,
    parameters: {},
    when: [
        {
            focus: { role: "textbox", name: "Title" },
            then: [
                { focused: {}, is: "Title" },
                { state: "expanded", of: { role: "button", name: "Rename" }, is: true },
            ],
        },
        {
            click: { role: "button", name: "Save" },
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Rename" }, is: false },
            ],
        },
    ],
});
