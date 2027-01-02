import { Place } from "@destack/object";
import {
    createEffect,
    LocationState,
    untrack,
    useActions,
    useEnvironment,
    useLocation,
    useLocationState,
} from "@destack/view";
import type { View } from "@destack/view/declare";

/** Open the next object of the list once an action removes the shown one. */
export function useNextObject(view: View): void {
    // follow the newest run from now on
    const actions = useActions();
    const entry = useLocationState();
    const { navigation } = useEnvironment();
    const [, navigate] = useLocation(view);
    const { newest } = actions.undo();
    let handled = untrack(newest);
    createEffect(newest, (run) => {
        // wait for a new run that removes objects
        const isNew = run !== handled;
        handled = run;
        const { objects, next = [], peek } = untrack(entry.state);
        const shown = Object.values(objects).at(-1);
        const [following, ...others] = next;
        const isRemoval = isNew && run?.action.isRemoval === true && peek === undefined;
        if (!isRemoval || shown === undefined || following === undefined) {
            return;
        }

        // skip a run on another object
        const places = untrack(() => actions.targetAt(run.place))?.places ?? [];
        const destination = view.destination(following);
        if (Place.one(places)?.id !== shown.id || destination === undefined) {
            return;
        }

        // show the next object instead
        navigate(destination, { history: "replace" });
        LocationState.update(navigation, navigation.currentEntry.key, { next: others });
    });
}
