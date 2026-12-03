import durationIcon from "@destack/icon/phosphor/timer";
import delayIcon from "@destack/icon/phosphor/hourglass";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import { EASINGS, type Transition } from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { TimingField } from "../timing-field/index.ts";
import { ValueNone, ValueSet } from "./group.tsx";
import type { InputProperties } from "./input.tsx";
import { TimeInput } from "./time.tsx";

/** The transition a person adds, a quick ease out. */
const NEW_TRANSITION: Transition = {
    duration: { milliseconds: 200 },
    delay: {},
    timingFunction: EASINGS["ease-out"].curve,
};

/** Render the input of a transition: how long it takes and waits, and how it eases. */
export function TransitionInput(properties: InputProperties<Transition>): JSX.Element {
    // read the transition, a quick ease out where none is given
    const change = (next: Partial<Transition>): void =>
        properties.onValueChange({
            ...present(properties.value, "the value changed"),
            ...next,
        });
    const locale = useLocale();

    return (
        <Show
            when={properties.value}
            fallback={
                <ValueNone
                    label={properties.label}
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    onAdd={() => properties.onValueChange(NEW_TRANSITION)}
                />
            }
        >
            {(current) => (
                <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
                    {/* How long it takes and waits */}
                    <FieldGroup columns={2}>
                        <TimeInput
                            aria-label={locale.render(t.context("label")`Duration`)}
                            icon={durationIcon}
                            disabled={properties.disabled}
                            value={current().duration}
                            onValueChange={(duration) => change({ duration })}
                        />
                        <TimeInput
                            aria-label={locale.render(t.context("label")`Delay`)}
                            icon={delayIcon}
                            disabled={properties.disabled}
                            value={current().delay}
                            onValueChange={(delay) => change({ delay })}
                        />
                    </FieldGroup>

                    {/* How it eases */}
                    <FieldGroup columns={1}>
                        <TimingField
                            aria-label={locale.render(t.context("label")`Easing`)}
                            disabled={properties.disabled}
                            value={current().timingFunction}
                            onValueChange={(timingFunction) => change({ timingFunction })}
                        />
                    </FieldGroup>
                </ValueSet>
            )}
        </Show>
    );
}
