import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";

/** Render a page with an open dialog that opens another page, which counts its presses. */
function Pages(): JSX.Element {
    const [isMoved, setMoved] = createSignal(false);
    const [presses, setPresses] = createSignal(0);

    return (
        <>
            {/* The first page, hidden once the other shows */}
            <div hidden={isMoved()}>
                <Dialog defaultOpen>
                    <DialogContent>
                        <DialogTitle>Add Calendar</DialogTitle>
                        <Button onClick={() => setMoved(true)}>Add</Button>
                    </DialogContent>
                </Dialog>
            </div>

            {/* The other page */}
            <div hidden={!isMoved()}>
                <Button onClick={() => setPresses((count) => count + 1)}>
                    Pressed {String(presses())}
                </Button>
            </div>
        </>
    );
}

/** Close an open dialog with its page, so the page shown instead takes a press. */
export const dialogCloseWithPage = defineScenario({
    of: Dialog,
    interaction: viewInteraction,
    name: "closeWithPage",
    render: () => <Pages />,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Add" },
            then: [{ visible: { role: "dialog", name: "Add Calendar" }, is: false }],
        },
        {
            click: { role: "button", name: "Pressed 0" },
            then: [{ visible: { role: "button", name: "Pressed 1" }, is: true }],
        },
    ],
});
