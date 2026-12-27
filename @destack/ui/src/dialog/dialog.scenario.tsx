import { defineScenario, type PropertiesOf } from "@destack/scenario";
import { type JSX, omit } from "@destack/view";
import { Button } from "../button/index.ts";
import { Field, FieldLabel } from "../field/index.ts";
import { Input } from "../input/index.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "./dialog.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The rename dialog. */
const dialog = { role: "dialog", name: "Rename note" };

/** A dialog that renames a note from a form. */
export const dialogDefault = defineScenario({
    of: Dialog,
    name: "default",
    render: (properties) => <RenameDialog {...properties} />,
});

/** The rename dialog open over the page. */
export const dialogContentDefault = defineScenario({
    of: DialogContent,
    name: "default",
    render: (properties) => <RenameDialog defaultOpen content={properties} />,
});

/** A title as wide as the dialog. */
export const dialogContentLongTitle = defineScenario({
    of: DialogContent,
    name: "longTitle",
    render: (properties) => (
        <Dialog defaultOpen>
            <DialogContent {...properties}>
                <DialogHeader>
                    <DialogTitle>
                        Rename the note about everything we still need for the summer in Lisbon?
                    </DialogTitle>
                </DialogHeader>
            </DialogContent>
        </Dialog>
    ),
});

/** Render a dialog that renames a note, open from the start or on its trigger. */
function RenameDialog(
    properties: PropertiesOf<typeof Dialog> & {
        /** The properties of the dialog's content. */
        readonly content?: PropertiesOf<typeof DialogContent>;
    },
): JSX.Element {
    return (
        <Dialog {...omit(properties, "content")}>
            <DialogTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Rename
            </DialogTrigger>
            <DialogContent {...properties.content}>
                <DialogHeader>
                    <DialogTitle>Rename note</DialogTitle>
                    <DialogDescription>
                        The new title shows everywhere the note is shared.
                    </DialogDescription>
                </DialogHeader>
                <Field>
                    <FieldLabel>Title</FieldLabel>
                    <Input name="title" value="Groceries" />
                </Field>
                <DialogFooter>
                    <DialogClose
                        render={(attributes) => <Button {...attributes} variant="outline" />}
                    >
                        Cancel
                    </DialogClose>
                    <DialogClose render={(attributes) => <Button {...attributes} type="submit" />}>
                        Save
                    </DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Open a dialog from its trigger, dismiss it with Escape, and return the focus to the trigger. */
export const dialogOpenAndEscape = defineScenario({
    of: Dialog,
    interaction: viewInteraction,
    name: "openAndEscape",
    from: dialogDefault,
    parameters: {},
    when: [
        { click: { role: "button", name: "Rename" }, then: [{ visible: dialog, is: true }] },
        {
            press: "Escape",
            then: [
                { visible: dialog, is: false },
                { focused: {}, is: "Rename" },
            ],
        },
    ],
});
