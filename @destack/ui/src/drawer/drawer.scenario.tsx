import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import {
    Drawer,
    DrawerClose,
    DrawerContent,
    DrawerDescription,
    DrawerFooter,
    DrawerHeader,
    DrawerTitle,
    DrawerTrigger,
} from "./drawer.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The sharing options of a note in a drawer from the bottom. */
export const drawerShareNote = defineScenario({
    of: Drawer,
    name: "shareNote",
    description: t`The sharing options of a note in a drawer from the bottom.`,
    render: () => (
        <Drawer>
            <DrawerTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Share
            </DrawerTrigger>
            <DrawerContent>
                <DrawerHeader>
                    <DrawerTitle>Share Groceries</DrawerTitle>
                    <DrawerDescription>People with the link can view the note.</DrawerDescription>
                </DrawerHeader>
                <DrawerFooter>
                    <DrawerClose
                        render={(attributes) => <Button {...attributes} variant="outline" />}
                    >
                        Cancel
                    </DrawerClose>
                    <DrawerClose render={(attributes) => <Button {...attributes} />}>
                        Copy link
                    </DrawerClose>
                </DrawerFooter>
            </DrawerContent>
        </Drawer>
    ),
});

/** The sharing drawer of a note open from the bottom. */
export const drawerContentDefault = defineScenario({
    of: DrawerContent,
    name: "default",
    description: t`The sharing drawer of a note open from the bottom.`,
    render: (properties) => (
        <Drawer defaultOpen>
            <DrawerTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Share
            </DrawerTrigger>
            <DrawerContent {...properties}>
                <DrawerHeader>
                    <DrawerTitle>Share Groceries</DrawerTitle>
                    <DrawerDescription>People with the link can view the note.</DrawerDescription>
                </DrawerHeader>
                <DrawerFooter>
                    <DrawerClose
                        render={(attributes) => <Button {...attributes} variant="outline" />}
                    >
                        Cancel
                    </DrawerClose>
                    <DrawerClose render={(attributes) => <Button {...attributes} />}>
                        Copy link
                    </DrawerClose>
                </DrawerFooter>
            </DrawerContent>
        </Drawer>
    ),
    when: [{ set: { showHandle: true } }],
});

/** The comments of a note in a drawer that rests at half the screen or all of it. */
export const drawerNoteComments = defineScenario({
    of: Drawer,
    name: "noteComments",
    description: t`The comments of a note in a drawer that rests at half the screen or all of it.`,
    render: () => (
        <Drawer defaultOpen snapPoints={[0.5, 1]} defaultActiveSnapPoint={0.5}>
            <DrawerTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Comments
            </DrawerTrigger>
            <DrawerContent>
                <DrawerHeader>
                    <DrawerTitle>Comments</DrawerTitle>
                    <DrawerDescription>Drag up to read every comment.</DrawerDescription>
                </DrawerHeader>
            </DrawerContent>
        </Drawer>
    ),
});

/** A drawer that shares a note, and opens another one over it to pick a person. */
export const drawerPickPerson = defineScenario({
    of: Drawer,
    name: "pickPerson",
    description: t`A drawer that shares a note, and opens another one over it to pick a person.`,
    render: () => (
        <Drawer defaultOpen>
            <DrawerContent>
                <DrawerHeader>
                    <DrawerTitle>Share Groceries</DrawerTitle>
                    <DrawerDescription>Choose who can see the note.</DrawerDescription>
                </DrawerHeader>
                <DrawerFooter>
                    <Drawer>
                        <DrawerTrigger
                            render={(attributes) => <Button {...attributes} variant="outline" />}
                        >
                            Add person
                        </DrawerTrigger>
                        <DrawerContent>
                            <DrawerHeader>
                                <DrawerTitle>Add person</DrawerTitle>
                                <DrawerDescription>They can read and change it.</DrawerDescription>
                            </DrawerHeader>
                            <DrawerFooter>
                                <DrawerClose render={(attributes) => <Button {...attributes} />}>
                                    Add Grace
                                </DrawerClose>
                            </DrawerFooter>
                        </DrawerContent>
                    </Drawer>
                </DrawerFooter>
            </DrawerContent>
        </Drawer>
    ),
});

/** The open drawer's content. */
const content = { css: "[data-slot=drawer-content]" };

/** Swipe a drawer closed with a finger. */
export const drawerSwipeClosed = defineScenario({
    of: Drawer,
    interaction: viewInteraction,
    name: "swipeClosed",
    description: t`Swipe an open drawer toward its edge with a finger and see it closed.`,
    from: drawerContentDefault,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        {
            pointerMove: content,
            position: { x: 200, y: 16 },
            then: [{ visible: content, is: true }],
        },
        { pointerDown: {} },
        {
            pointerMove: content,
            position: { x: 200, y: 140 },
            then: [{ attribute: "data-swiping", of: content, is: "" }],
        },
        { pointerUp: {}, then: [{ visible: content, is: false }] },
    ],
});
