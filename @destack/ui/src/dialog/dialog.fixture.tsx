import { Button } from "../button/index.ts";
import { type OpenChange } from "../layer/index.ts";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "./index.ts";

/** A dialog the browser opens and closes by commands, whose owner may refuse it opening. */
export function Commanded(properties: {
    /** Handle the dialog opening or closing. */
    readonly onOpenChange?: ((open: boolean, change: OpenChange) => void) | undefined;
}) {
    return (
        <Dialog onOpenChange={properties.onOpenChange}>
            <DialogTrigger command="show-modal" render={(attributes) => <Button {...attributes} />}>
                Open
            </DialogTrigger>
            <DialogContent keepMounted showCloseButton={false}>
                <DialogClose command="close">Close</DialogClose>
            </DialogContent>
        </Dialog>
    );
}
