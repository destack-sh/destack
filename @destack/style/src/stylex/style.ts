import * as stylex from "@stylexjs/stylex";

// styles
export { firstThatWorks, props } from "@stylexjs/stylex";
export type {
    CompiledStyles,
    CSSProperties,
    InlineStyles,
    StaticStyles,
    StaticStylesWithout,
    StyleXArray as StyleArray,
    StyleXClassNameFor as ClassNameFor,
    StyleXStylesWithout as StylesWithout,
} from "@stylexjs/stylex";

// variables and themes
export { createTheme, defineConsts, defineVars, types } from "@stylexjs/stylex";
export type { StyleXVar as Variable, Theme, VarGroup as Variables } from "@stylexjs/stylex";

// conditions
export { defaultMarker, defineMarker, env, when } from "@stylexjs/stylex";

// animations
export { keyframes, positionTry, viewTransitionClass } from "@stylexjs/stylex";
export type { Keyframes, PositionTry } from "@stylexjs/stylex";

/** The border shorthands the style compiler drops without an error, which need their longhands. */
type DroppedShorthand =
    | "border"
    | "borderTop"
    | "borderRight"
    | "borderBottom"
    | "borderLeft"
    | "borderBlock"
    | "borderInline"
    | "borderBlockStart"
    | "borderBlockEnd"
    | "borderInlineStart"
    | "borderInlineEnd";

/** A style's rules, refusing the shorthands the compiler drops. */
type Refused = { readonly [Property in DroppedShorthand]?: never };

/** The styles a module creates, each rule or rule function refusing the dropped shorthands. */
type Checked<Styles> = {
    readonly [Name in keyof Styles]: Styles[Name] extends (...values: infer Values) => infer Rule
        ? (...values: Values) => Rule & Refused
        : Styles[Name] & Refused;
};

/** Create a module's styles, refusing the border shorthands the compiler drops. */
export const create: <const Styles extends Parameters<typeof stylex.create>[0]>(
    styles: Styles & Checked<Styles>,
) => ReturnType<typeof stylex.create<Styles>> = stylex.create;
