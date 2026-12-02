import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { isServer } from "@solidjs/web";
import { ViewState } from "../declare/state.ts";
import type { ErrorFallbackProperties, ViewFallbacks } from "../declare/view.ts";
import { type Component, createComponent, type JSX } from "../solid/component.ts";
import { Errored, Loading } from "../solid/flow.ts";
import { onCleanup } from "../solid/reactive.ts";
import type { Clock } from "@destack/environment";
import { useEnvironment } from "./context.ts";
import { useLocale } from "./locale.ts";

/** The styles of a view's fallbacks: a page of its own or a region in place, its state centred. */
const styles = style.create({
    region: {
        display: "grid",
        placeItems: "center",
        padding: space[6],
    },
    page: {
        display: "grid",
        placeItems: "center",
        minBlockSize: "100dvh",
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

/** The properties of a region: what it draws, and what it draws while pending or failed. */
export interface RegionProperties {
    /** The part drawn while the region's data is pending, an empty busy element by default. */
    readonly loading?: JSX.Element;
    /** The part drawn when the region fails, its state and a way to try again by default. */
    readonly error?: Component<ErrorFallbackProperties>;
    /** What the region draws. */
    readonly children?: JSX.Element;
}

/** Draw a part of a page, drawing its wait and its failure in its place apart from the rest. */
export function Region(properties: RegionProperties): JSX.Element {
    const { clock } = useEnvironment();

    return (
        <Errored
            fallback={(error: () => unknown, reset: () => void) => {
                // report an unexpected failure in a browser, as a server's stream reports its own
                const failure = Failure.of(error());
                if (!isServer && ViewState.of(failure) === "failed") {
                    globalThis.reportError(error());
                }

                // retry a passing failure once the wait it asks for passes
                if (!isServer && Failure.isTransient(failure)) {
                    retryWhenAsked(failure, reset, clock);
                }

                return createComponent(properties.error ?? RegionError, { failure, retry: reset });
            }}
        >
            <Loading fallback={properties.loading ?? <div aria-busy="true" />}>
                {properties.children}
            </Loading>
        </Errored>
    );
}

/** Show the state a failure left a region in, and the way out where there is one. */
export function RegionError(properties: ErrorFallbackProperties): JSX.Element {
    return <FailureState {...properties} size="region" />;
}

/** Hold a view's place while its code or data is pending, empty as most loads are local. */
export function LoadingFallback(): JSX.Element {
    return <main aria-busy="true" {...style.attrs(styles.page)} />;
}

/** Show the state a failure left a view in, and the way out where there is one. */
export function ErrorFallback(properties: ErrorFallbackProperties): JSX.Element {
    return <FailureState {...properties} size="page" />;
}

/** Show the state a failure left a page or a region in, and the way out where there is one. */
function FailureState(
    properties: ErrorFallbackProperties & {
        /** Whether the state fills the page or sits in a region's place. */
        readonly size: "page" | "region";
    },
): JSX.Element {
    // read the state the failure left, and how it reads
    const locale = useLocale();
    const environment = useEnvironment();
    const state = () => ViewState.of(properties.failure);
    const described = () => ViewState.describe(state());

    // show the title, the description, and a way out
    const body = (
        <div {...style.attrs(styles.state)}>
            <h1 {...style.attrs(styles.title)}>{locale.render(described().title)}</h1>
            <p {...style.attrs(styles.description)}>{locale.render(described().description)}</p>

            {/* Sign in by loading the page again, else retry after a failure that may pass */}
            {state() === "unauthorized" ? (
                <button type="button" onClick={() => environment.navigation.reload()}>
                    {locale.render(t.context("action")`Sign in`)}
                </button>
            ) : Failure.isTransient(properties.failure) ? (
                <button type="button" onClick={() => properties.retry()}>
                    {locale.render(t.context("action")`Try again`)}
                </button>
            ) : undefined}
        </div>
    );

    // fill the page as its main part, or alert in the region's place
    return properties.size === "page" ? (
        <main data-state={state()} {...style.attrs(styles.page)}>
            {body}
        </main>
    ) : (
        <div role="alert" data-state={state()} {...style.attrs(styles.region)}>
            {body}
        </div>
    );
}

/** Retry once the wait a failure asks for passes, until the failure's part ends. */
function retryWhenAsked(failure: Failure, retry: () => void, clock: Clock): void {
    const wait = Failure.retryAfter(failure);
    if (wait !== undefined) {
        const handle = clock.setTimeout(retry, wait);
        onCleanup(() => clock.clearTimeout(handle));
    }
}

/** The runtime's parts, which a view draws where it declares none of its own. */
export const FALLBACKS: ViewFallbacks = {
    region: Region,
    loading: LoadingFallback,
    error: ErrorFallback,
};
