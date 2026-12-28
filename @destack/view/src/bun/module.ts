/** The paths of modules with JSX or a style's variables. */
const PATH = /\.(?:tsx|stylex\.ts)$/u;

/** The calls the style compiler replaces. */
const CALL =
    /\b(?:style|stylex)\.(?:create|createTheme|defaultMarker|defineConsts|defineMarker|defineVars|keyframes|positionTry|props|viewTransitionClass)\(/u;

/** The modules of a view. */
export const ViewModule = {
    /** Whether a module runs only once Solid or StyleX compiled it. */
    isCompiled(code: string, path: string): boolean {
        return PATH.test(path) || CALL.test(code);
    },
};
