import type { ESTree, Rule } from "@oxlint/plugins";
import { packageOf } from "./package.ts";
import { eachCreatedObject, eachCreatedProperty, isCreateCall, keyOf } from "./style.ts";

/** What moves in a style, with the curve it moves on. */
const CURVES: readonly (readonly [string, string, string])[] = [
    ["transitionProperty", "transitionDuration", "transitionTimingFunction"],
    ["animationName", "animationDuration", "animationTimingFunction"],
];

/** The properties whose values are timing, which only the theme's motion tokens give. */
const TIMING: ReadonlySet<string> = new Set([
    "transitionDuration",
    "transitionTimingFunction",
    "transitionDelay",
    "animationDuration",
    "animationTimingFunction",
    "animationDelay",
]);

/** The literal timings a part may write: zero, and the even pace of a spin. */
const LITERAL_TIMINGS: ReadonlySet<string> = new Set(["0s", "linear"]);

/** A time written out, such as `150ms` or `1.6s`. */
const TIME = /\d(?:m?s)\b/u;

/** A property that moves layout, which parts transition only through the theme's lists. */
const LAYOUT =
    /^(?:width|height|(?:min|max)-(?:width|height)|(?:inline|block)-size|top|right|bottom|left|inset(?:-.+)?|margin(?:-.+)?|padding(?:-.+)?|flex(?:-.+)?|grid-template-.+|gap)$/u;

/** The package that owns motion, whose styles define it. */
const THEME = "@destack/theme";

/** Move only through the theme's motion: its tokens for timing, and its lists for layout. */
export const styleMotion: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "move only through the theme's motion" },
        messages: {
            curve: "set {{curve}}, such as motion.easingStandard, beside {{name}}",
            timing: "take {{name}} from the theme's motion tokens",
            layout: "transition '{{property}}' through transitionProperty of @destack/theme/motion.stylex",
        },
    },
    create(context) {
        // find whether the file is the theme's
        const isTheme = packageOf(context.filename, context.settings)?.name === THEME;

        return {
            CallExpression(node) {
                // skip calls other than style.create
                if (!isCreateCall(node)) {
                    return;
                }

                // require a curve beside each duration
                eachCreatedObject(node, (object) => {
                    const keys = new Set(keysOf(object));
                    for (const [name, duration, curve] of CURVES) {
                        if (keys.has(name) && keys.has(duration) && !keys.has(curve)) {
                            context.report({
                                node: object,
                                messageId: "curve",
                                data: { name, curve },
                            });
                        }
                    }
                });
                // leave the theme to define motion
                if (isTheme) {
                    return;
                }

                // refuse written timing and moving layout
                eachCreatedProperty(node, (property) => {
                    const name = keyOf(property);

                    // refuse each written timing
                    if (name !== undefined && TIMING.has(name)) {
                        for (const value of valuesOf(property.value)) {
                            if (isWritten(value)) {
                                context.report({
                                    node: value,
                                    messageId: "timing",
                                    data: { name },
                                });
                            }
                        }
                    }
                    // refuse each layout property outside the theme's lists
                    else if (name === "transitionProperty") {
                        for (const value of valuesOf(property.value)) {
                            const moved =
                                value.type === "Literal" && typeof value.value === "string"
                                    ? value.value.split(",").map((each) => each.trim())
                                    : [];
                            const layout = moved.find((each) => LAYOUT.test(each));
                            if (layout !== undefined) {
                                context.report({
                                    node: value,
                                    messageId: "layout",
                                    data: { property: layout },
                                });
                            }
                        }
                    }
                });
            },
        };
    },
};

/** List the keys of a style. */
function keysOf(object: ESTree.ObjectExpression): string[] {
    return object.properties.flatMap((property) => {
        const key = property.type === "Property" ? keyOf(property) : undefined;

        return key === undefined ? [] : [key];
    });
}

/** List a style value's leaves: itself, else each condition's value. */
function valuesOf(value: ESTree.Node): ESTree.Node[] {
    return value.type === "ObjectExpression"
        ? value.properties.flatMap((each) => (each.type === "Property" ? valuesOf(each.value) : []))
        : [value];
}

/** Decide whether a timing is written out, not read from a token. */
function isWritten(value: ESTree.Node): boolean {
    // refuse literals other than zero and linear
    if (value.type === "Literal") {
        return typeof value.value !== "string" || !LITERAL_TIMINGS.has(value.value);
    }
    // refuse templates with a time of their own
    else if (value.type === "TemplateLiteral") {
        return value.quasis.some((quasi) => TIME.test(quasi.value.raw));
    }
    // allow tokens and the variables of parts
    else {
        return false;
    }
}
