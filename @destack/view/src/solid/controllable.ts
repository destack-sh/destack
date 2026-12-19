import { type Accessor, action, createOptimistic, createSignal, untrack } from "@solidjs/signals";

/** A value its keeper keeps unless its owner controls it by passing it. */
export interface ControllableValue<Value> {
    /** Whether the owner passes the value, which makes it controlled. */
    readonly isControlled: () => boolean;
    /** The value the owner passes. */
    readonly value: () => Value;
    /** The value the holder starts from while uncontrolled. */
    readonly defaultValue: Value;
    /** Tell the owner of a change, giving its write. */
    readonly onChange?: (value: Value) => unknown;
}

/** Follow the value the owner controls, else the holder's own, telling the owner of each change. */
export function createControllableSignal<Value>(
    controllable: ControllableValue<Value>,
): [Accessor<Value>, (value: Value) => void] {
    // keep the holder's own value, and show the owner's with a change awaiting its write
    const [own, setOwn] = createSignal<{ readonly value: Value }>({
        value: controllable.defaultValue,
    });
    const [shown, setShown] = createOptimistic(() => controllable.value(), { lazy: true });
    const [writes, setWrites] = createSignal(0, { ownedWrite: true });

    // show a change until the owner's write of it settles
    const show = action(function* (value: Value, written: Promise<unknown>) {
        setShown(() => value);
        yield written;
    });

    return [
        () => {
            // read the owner's value, through the change shown while a write is pending
            if (!controllable.isControlled()) {
                return own().value;
            }

            return writes() > 0 ? shown() : controllable.value();
        },
        (value) => {
            // keep the change while uncontrolled and tell the owner either way
            setOwn({ value });
            const written = controllable.onChange?.(value);

            // show a controlled change until a write the owner gives settles
            if (isPromiseLike(written) && untrack(controllable.isControlled)) {
                setWrites((count) => count + 1);
                show(value, Promise.resolve(written))
                    .catch(reportError)
                    .finally(() => setWrites((count) => count - 1));
            }
        },
    ];
}

/** Check whether an owner gave a write to wait for, as a promise or a submission is. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        "then" in value &&
        typeof value.then === "function"
    );
}
