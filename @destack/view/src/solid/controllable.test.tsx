import { expect, test } from "@destack/test";
import {
    createControllableSignal,
    createEffect,
    createRoot,
    createSignal,
    flush,
} from "@destack/view";

test("show the last of overlapping writes", async () => {
    // write twice to a slow owner
    const [stored, store] = createSignal(0, { ownedWrite: true });
    const writes: (() => void)[] = [];
    const seen: number[] = [];
    const [value, setValue] = createRoot(() => {
        const signal = createControllableSignal<number>({
            isControlled: () => true,
            value: stored,
            defaultValue: 0,
            onChange: (next) => {
                const written = Promise.withResolvers<void>();
                writes.push(() => {
                    store(next);
                    written.resolve();
                });

                return written.promise;
            },
        });
        createEffect(signal[0], (each) => void seen.push(each));

        return signal;
    });
    flush();
    const settle = async (index: number) => {
        // settle a write
        writes[index]?.();
        for (let turn = 0; turn < 5; turn += 1) {
            await Promise.resolve();
        }
        flush();

        return value();
    };
    setValue(1);
    flush();
    const first = value();
    setValue(2);
    flush();
    const second = value();

    expect([first, second, await settle(0), await settle(1), seen]).toEqual([
        1,
        2,
        2,
        2,
        [0, 1, 2, 2],
    ]);
});
