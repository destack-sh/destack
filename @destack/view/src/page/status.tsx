import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import {
    color,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { ViewState } from "../declare/state.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import { isServer, type JSX } from "../solid/component.ts";
import { onCleanup } from "../solid/reactive.ts";
import { useEnvironment } from "./context.ts";
import { useLocale } from "./locale.ts";

/** The styles of a page's states: each centred in the place the host gives the view. */
const styles = style.create({
    place: {
        display: "grid",
        placeItems: "center",
        minBlockSize: "100%",
        padding: space[6],
        boxSizing: "border-box",
    },
    state: {
        display: "grid",
        justifyItems: "center",
        gap: space[2],
        maxInlineSize: "32rem",
        textAlign: "center",
    },
    title: {
        margin: 0,
        fontSize: "1.25rem",
        fontWeight: 600,
    },
    description: {
        margin: 0,
        color: color.mutedForeground,
    },
    // draw the one way out as the main action of the place, as the kit's default button
    // NOTE #Cleanup: copies the kit Button's look, which view cannot import, so it has two sources
    action: {
        marginBlockStart: space[2],
        height: size[2],
        paddingInline: `calc(${space.controlBase} - ${stroke.border})`,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: "transparent",
        borderRadius: radius[3],
        font: "inherit",
        fontWeight: weight.medium,
        backgroundColor: {
            default: swatch.accentSolid,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${swatch.accentSolid} 90%, transparent)`,
            },
        },
        color: swatch.accentLabel,
        transitionProperty: "background-color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
});

/** Hold a view's place while its code or data is pending, empty as most loads are local. */
export function ViewLoading(): JSX.Element {
    return <div aria-busy="true" {...style.attrs(styles.place)} />;
}

/** Show the state a failure left a view in, and the way out where there is one. */
export function ViewErrored(properties: ViewErroredProperties): JSX.Element {
    // read the state the failure left, and how it reads
    const locale = useLocale();
    const environment = useEnvironment();
    const shown = () => ViewState.of(properties.failure);
    const described = () => ViewState.describe(shown());

    // retry a passing failure once the wait it asks for passes
    const wait = properties.failure.retryAfter;
    if (!isServer && Failure.isTransient(properties.failure) && wait !== undefined) {
        const handle = environment.clock.setTimeout(() => properties.retry(), wait);
        onCleanup(() => environment.clock.clearTimeout(handle));
    }

    // sign in again where the failure asks for it, else by loading the page again
    const signIn = () => {
        if (ViewState.request(properties.failure) === undefined) {
            environment.navigation.reload();
        } else {
            properties.retry();
        }
    };

    // show the title, the description, and a way out
    const body = (
        <div {...style.attrs(styles.state)}>
            <h1 {...style.attrs(styles.title)}>{locale().render(described().title)}</h1>
            <p {...style.attrs(styles.description)}>{locale().render(described().description)}</p>

            {/* Ask for the grant, sign in, or retry */}
            {shown() === "ungranted" ? (
                <button
                    type="button"
                    onClick={() => properties.retry()}
                    {...style.attrs(state.focus, styles.action)}
                >
                    {locale().render(t.context("action")`Continue`)}
                </button>
            ) : shown() === "unauthorized" ? (
                <button type="button" onClick={signIn} {...style.attrs(state.focus, styles.action)}>
                    {locale().render(t.context("action")`Sign in`)}
                </button>
            ) : Failure.isTransient(properties.failure) ? (
                <button
                    type="button"
                    onClick={() => properties.retry()}
                    {...style.attrs(state.focus, styles.action)}
                >
                    {locale().render(t.context("action")`Try again`)}
                </button>
            ) : undefined}
        </div>
    );

    return (
        <div
            role="alert"
            data-state={shown()}
            data-reason={properties.failure.reason}
            {...style.attrs(styles.place)}
        >
            {body}
        </div>
    );
}
