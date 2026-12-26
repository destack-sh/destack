import { type OpenChange } from "../layer/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./index.ts";

/** A popover whose owner may refuse it opening. */
export function Shared(properties: {
    /** Handle the popover opening or closing. */
    readonly onOpenChange?: ((open: boolean, change: OpenChange) => void) | undefined;
}) {
    return (
        <Popover onOpenChange={properties.onOpenChange}>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent>
                <button type="button">Copy</button>
            </PopoverContent>
        </Popover>
    );
}
