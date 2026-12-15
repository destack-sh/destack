import { present } from "@destack/schema";
import type { MotionProperty, MotionValue } from "@destack/style";
import { type JSX, untrack } from "@destack/view";
import { CornersInput } from "../value-field/box.tsx";
import { ColorInput } from "../value-field/color.tsx";
import { FilterStackInput } from "../value-field/filter.tsx";
import type { InputProperties } from "../value-field/input.tsx";
import { OpacityInput } from "../value-field/opacity.tsx";
import { ShadowStackInput } from "../value-field/shadow.tsx";
import { SizingInput } from "../value-field/size.tsx";
import { TransformInput } from "../value-field/transform.tsx";

/** Render the input of a motion value by its property, such as an opacity's slider. */
export function MotionValueInput(properties: InputProperties<MotionValue>): JSX.Element {
    // take the property the value animates, which stays while the input shows
    const { property } = untrack(() => present(properties.value, "a motion value"));
    const of = <Property extends MotionProperty>(
        expected: Property,
    ): Extract<MotionValue, { property: Property }> => {
        const current = present(properties.value, "a motion value");
        if (!isOf(current, expected)) {
            throw new TypeError(`a motion value of '${expected}' changed to '${current.property}'`);
        }

        return current;
    };
    const input = {
        get label() {
            return properties.label;
        },
        get "aria-label"() {
            return properties["aria-label"];
        },
        get disabled() {
            return properties.disabled;
        },
    };

    // render the input of the property, giving back a value of the same property
    switch (property) {
        case "opacity":
            return (
                <OpacityInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("opacity").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "opacity", value: next })
                    }
                />
            );
        case "transform":
            return (
                <TransformInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("transform").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "transform", value: next })
                    }
                />
            );
        case "filters":
            return (
                <FilterStackInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("filters").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "filters", value: next })
                    }
                />
            );
        case "shadows":
            return (
                <ShadowStackInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("shadows").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "shadows", value: next })
                    }
                />
            );
        case "corners":
            return (
                <CornersInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("corners").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "corners", value: next })
                    }
                />
            );
        case "background":
            return (
                <ColorInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("background").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "background", value: next })
                    }
                />
            );
        case "color":
            return (
                <ColorInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("color").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "color", value: next })
                    }
                />
            );
        case "width":
            return (
                <SizingInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("width").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "width", value: next })
                    }
                />
            );
        case "height":
            return (
                <SizingInput
                    mixed={properties.mixed}
                    {...input}
                    value={of("height").value}
                    onValueChange={(next) =>
                        properties.onValueChange({ property: "height", value: next })
                    }
                />
            );
    }
}

/** Report whether a motion value animates a property. */
function isOf<Property extends MotionProperty>(
    value: MotionValue,
    property: Property,
): value is Extract<MotionValue, { property: Property }> {
    return value.property === property;
}
