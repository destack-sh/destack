import { type Accessor, createDeferred, createMemo, untrack } from "@destack/view";
import type { Widget, WidgetPreset } from "@destack/view/declare";

/** The preset of a widget without others: the widget as declared. */
const PLAIN: readonly WidgetPreset[] = [{}];

/** Follow the presets of a widget that a person adds to a screen, none while they load. */
export function useWidgetPresets(widget: Widget): Accessor<readonly WidgetPreset[]> {
    // load the hook once, and follow the presets from there on
    const hook = createMemo(async () => await widget.presets?.());
    const presets = createMemo(() => {
        const follow = hook();

        return follow === undefined ? undefined : untrack(follow);
    });

    return createDeferred(() => presets()?.() ?? PLAIN, { loadingValue: [] });
}
