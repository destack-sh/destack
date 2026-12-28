import { useShell } from "../frame/shell.tsx";
import { useLocationState } from "../location/state.ts";
import { type Accessor, createEffect } from "../solid/reactive.ts";

/** Tell the shell whether the panel around is empty. */
export function useEmptyPanel(isEmpty: Accessor<boolean>): void {
    const shell = useShell();
    const { key } = useLocationState();

    createEffect(
        () => ({ entry: key(), isEmpty: isEmpty() }),
        (shown) => shell?.setEmpty(shown.entry, shown.isEmpty),
    );
}
