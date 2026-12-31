import { createContext, type JSX } from "@destack/view";
import { FieldActionsContext, FieldContext } from "../field/state.ts";
import { SearchContext } from "../highlight/context.ts";
import { JoinContext } from "../join/index.ts";
import type { OpenState } from "./open.ts";

/** The open state of the overlay around, null outside one. */
export const OverlayContext = createContext<OpenState | null>(null);

/** Render an overlay's content apart from the field, fieldset and group its trigger sits in. */
export function Overlay(properties: {
    /** The open state of the overlay. */
    readonly state: OpenState;
    /** The content. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <OverlayContext value={properties.state}>
            <FieldContext value={null}>
                <FieldActionsContext value={null}>
                    <JoinContext value={() => undefined}>
                        <SearchContext value={null}>{properties.children}</SearchContext>
                    </JoinContext>
                </FieldActionsContext>
            </FieldContext>
        </OverlayContext>
    );
}
