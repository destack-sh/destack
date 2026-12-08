import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { ViewState } from "../declare/state.ts";
import type { ErrorFallbackProperties, ViewFallbacks } from "../declare/view.ts";
import { isServer, type JSX } from "../solid/component.ts";
import { onCleanup } from "../solid/reactive.ts";
import { useEnvironment } from "./context.ts";
import { useLocale } from "./locale.ts";

/** The styles of a view's fallbacks: its state centred in the place the host gives the view. */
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
});

/** Hold a view's place while its code or data is pending, empty as most loads are local. */
export function LoadingFallback(): JSX.Element {
    return <main aria-busy="true" {...style.attrs(styles.place)} />;
}

/** Show the state a failure left a view in, and the way out where there is one. */
export function ErrorFallback(properties: ErrorFallbackProperties): JSX.Element {
    // read the state the failure left, and how it reads
    const locale = useLocale();
    const environment = useEnvironment();
    const state = () => ViewState.of(properties.failure);
    const described = () => ViewState.describe(state());

    // log the failure in the browser, which shows it only as its state, as a server's render logs its own
    if (!isServer) {
        const { code, reason, domain, message } = properties.failure;
        TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.info(
            "destack.view.failed",
            {
                "destack.failure.code": code,
                "destack.failure.reason": reason,
                "destack.failure.domain": domain,
                "destack.failure.message": message,
            },
        );
    }

    // retry a passing failure once the wait it asks for passes
    const wait = Failure.retryAfter(properties.failure);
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
            <h1 {...style.attrs(styles.title)}>{locale.render(described().title)}</h1>
            <p {...style.attrs(styles.description)}>{locale.render(described().description)}</p>

            {/* Ask for the grant, sign in, or retry */}
            {state() === "ungranted" ? (
                <button type="button" onClick={() => properties.retry()}>
                    {locale.render(t.context("action")`Continue`)}
                </button>
            ) : state() === "unauthorized" ? (
                <button type="button" onClick={signIn}>
                    {locale.render(t.context("action")`Sign in`)}
                </button>
            ) : Failure.isTransient(properties.failure) ? (
                <button type="button" onClick={() => properties.retry()}>
                    {locale.render(t.context("action")`Try again`)}
                </button>
            ) : undefined}
        </div>
    );

    return (
        <main role="alert" data-state={state()} {...style.attrs(styles.place)}>
            {body}
        </main>
    );
}

/** The runtime's parts, which a view draws where it declares none of its own. */
export const FALLBACKS: ViewFallbacks = {
    loading: LoadingFallback,
    error: ErrorFallback,
};
