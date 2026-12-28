import { type Accessor, createSignal, untrack } from "solid-js";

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
    // store the own value and the pending change
    const [own, setOwn] = createSignal<{ readonly value: Value }>({
        value: controllable.defaultValue,
    });
    const [change, setChange] = createSignal<{ readonly value: Value } | undefined>(undefined, {
        ownedWrite: true,
    });

    return [
        () => {
            // read the holder's own value while uncontrolled
            if (!controllable.isControlled()) {
                return own().value;
            }

            // read the pending change or the owner's value
            const current = change();

            return current === undefined ? controllable.value() : current.value;
        },
        (value) => {
            // keep the change while uncontrolled and tell the owner either way
            setOwn({ value });
            const written = controllable.onChange?.(value);

            // show the change until its write settles
            const isPending = isPromiseLike(written) && untrack(controllable.isControlled);
            const next = isPending ? { value } : undefined;
            setChange(next);
            if (isPending) {
                Promise.resolve(written)
                    .catch(reportError)
                    .finally(() =>
                        setChange((current) => (current === next ? undefined : current)),
                    );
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
