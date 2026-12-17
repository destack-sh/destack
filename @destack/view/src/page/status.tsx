import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import type { Action, ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { button, buttonColors, buttonSizes } from "@destack/theme/button";
import { state } from "@destack/theme/state";
import { color, motion, space } from "@destack/theme/tokens.stylex";
import { ViewState } from "../declare/state.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import { isServer, type JSX } from "../solid/component.ts";
import { onCleanup } from "../solid/reactive.ts";
import { useActions } from "./action.ts";
import { useEnvironment, useMount } from "./context.ts";
import { useLocale } from "./locale.ts";

/** The wait before a starting view shows it starts: a start within 100 ms reads as instant. */
const STARTING_DELAY = "100ms";

/** A starting view's state as it appears, from nothing. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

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
    // show a start only once it takes a while
    starting: {
        opacity: 0,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: STARTING_DELAY,
        animationFillMode: "forwards",
    },
    // set the ways out side by side
    actions: {
        display: "flex",
        gap: space[2],
    },
    // set the way out below the description
    action: {
        marginBlockStart: space[2],
        font: "inherit",
    },
});

/** The way out of a failure, as the main action. */
const ACTION = [button.base, buttonColors.default, buttonSizes.default, styles.action];

/** A way out beside the main action. */
const SECONDARY = [button.base, buttonColors.outline, buttonSizes.default, styles.action];

/** Hold a view's place while its code or data is pending, empty as most loads are local. */
export function ViewLoading(): JSX.Element {
    return <div aria-busy="true" {...style.attrs(styles.place)} />;
}

/** Show that the view's object is in the trash, with the ways to restore or purge it. */
export function ViewTrashed(properties: {
    /** The trashed object's type, which restores and purges it. */
    readonly type: ObjectType;
}): JSX.Element {
    // run the type's restore and purge
    const locale = useLocale();
    const actions = useActions();
    const restore = properties.type.action("restore");
    const purge = properties.type.action("purge");
    const run = (action: Action, element: Element) => actions.start(action, element);

    return (
        <div role="status" data-state="trashed" {...style.attrs(styles.place)}>
            <div {...style.attrs(styles.state)}>
                <h1 {...style.attrs(styles.title)}>
                    {locale().render(t.context("title")`In trash`)}
                </h1>
                <p {...style.attrs(styles.description)}>
                    {locale().render(t`Restore it to edit it again.`)}
                </p>

                {/* Restore it, or delete it for good */}
                <div {...style.attrs(styles.actions)}>
                    <button
                        type="button"
                        onClick={(event) => run(restore, event.currentTarget)}
                        {...style.attrs(state.focus, ...ACTION)}
                    >
                        {locale().render(restore.title)}
                    </button>
                    <button
                        type="button"
                        onClick={(event) => run(purge, event.currentTarget)}
                        {...style.attrs(state.focus, ...SECONDARY)}
                    >
                        {locale().render(purge.title)}
                    </button>
                </div>
            </div>
        </div>
    );
}

/** Show the state a failure left a view in, and the way out where there is one. */
export function ViewErrored(properties: ViewErroredProperties): JSX.Element {
    // read the state the failure left, and how it reads: its own description, else the state's
    const locale = useLocale();
    const environment = useEnvironment();
    const actions = useActions();
    const shown = () => ViewState.of(properties.failure);
    const described = () => ViewState.describe(shown());
    const description = () => {
        const declared = actions.describe(properties.failure, []);

        return declared.description === null
            ? locale().render(described().description)
            : locale().render(declared.description, declared.arguments);
    };

    // retry a passing failure once the wait it asks for passes
    const wait = properties.failure.retryAfter;
    if (!isServer && Failure.isTransient(properties.failure) && wait !== undefined) {
        const handle = environment.clock.setTimeout(() => properties.retry(), wait);
        onCleanup(() => environment.clock.clearTimeout(handle));
    }

    // ask the person for the grant, on the page itself
    const mount = useMount();
    const consent = () => mount().consent(properties.failure);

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
            <p {...style.attrs(styles.description)}>{description()}</p>

            {/* Ask for the grant, sign in, reload, or retry what does not start by itself */}
            {shown() === "ungranted" ? (
                <button type="button" onClick={consent} {...style.attrs(state.focus, ...ACTION)}>
                    {locale().render(t.context("action")`Continue`)}
                </button>
            ) : shown() === "unauthorized" ? (
                <button type="button" onClick={signIn} {...style.attrs(state.focus, ...ACTION)}>
                    {locale().render(t.context("action")`Sign in`)}
                </button>
            ) : shown() === "outdated" ? (
                <button
                    type="button"
                    onClick={() => environment.navigation.reload()}
                    {...style.attrs(state.focus, ...ACTION)}
                >
                    {locale().render(t.context("action")`Reload`)}
                </button>
            ) : shown() !== "starting" && Failure.isTransient(properties.failure) ? (
                <button
                    type="button"
                    onClick={() => properties.retry()}
                    {...style.attrs(state.focus, ...ACTION)}
                >
                    {locale().render(t.context("action")`Try again`)}
                </button>
            ) : undefined}
        </div>
    );

    return (
        <div
            role={shown() === "starting" ? "status" : "alert"}
            aria-busy={shown() === "starting" ? "true" : undefined}
            data-state={shown()}
            data-reason={properties.failure.reason}
            {...style.attrs(styles.place, shown() === "starting" && styles.starting)}
        >
            {body}
        </div>
    );
}
