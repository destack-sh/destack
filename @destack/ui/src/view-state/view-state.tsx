import { OUTAGE_WAIT } from "@destack/environment";
import { PermissionReference } from "@destack/access";
import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { motion, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    isServer,
    type JSX,
    onCleanup,
    reload,
    Show,
    useActions,
    useEnvironment,
    useLocale,
    useMount,
    useOutdated,
    ViewBoundary,
    ViewErroredContext,
    ViewLoadingContext,
} from "@destack/view";
import { useConnectivity } from "@destack/view/primitives/connectivity";
import { Timeout } from "@destack/view/primitives/timer";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../empty/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Planet } from "../mark/index.ts";
import { OUTDATED_TOAST, useToastMaybe } from "../toast/index.ts";
import { ObjectRequest } from "../object-request/index.ts";
import { loading } from "../loader/loader.stylex.ts";
import { Spinner } from "../spinner/index.ts";

/** The fade-in of a starting view. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The styles of a view's states. */
const styles = style.create({
    // show a start only once it takes a while
    starting: {
        opacity: 0,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: loading.delay,
        animationFillMode: "forwards",
    },
    page: { inlineSize: "100%" },
    // fill the height of its host
    view: { minBlockSize: "100cqh" },
    planet: {
        inlineSize: "6.5rem",
        blockSize: "6.5rem",
        marginBlockEnd: space[4],
    },
});

/** The words of a page whose person never signed in, apart from an ended session. */
const SIGN_IN = {
    title: t.context("title")`Sign in`,
    description: t`Sign in to see this page.`,
};

/** Hold a view's place while it waits. */
export function ViewLoading(): JSX.Element {
    return <Empty status="complete" aria-busy="true" />;
}

/** Show a failure in a part of the page, such as a panel, and the way out of it. */
export function ViewErrored(properties: ViewErroredProperties): JSX.Element {
    return <Errored {...properties} room="part" />;
}

/** Show a failure that fills the page: a planet over its words, and the way out of it. */
export function PageErrored(properties: ViewErroredProperties): JSX.Element {
    return <Errored {...properties} room="page" />;
}

/** Show the wait for an app whose server gives no answer yet, or that the browser is offline. */
export function PageWaiting(): JSX.Element {
    // tell what it waits for before the person gives up
    const locale = useLocale();
    const isOnline = useConnectivity();
    const [isLong, setLong] = createSignal(false, { ownedWrite: true });
    new Timeout().set(() => setLong(true), OUTAGE_WAIT);
    const described = ViewState.describe("starting");

    return (
        <Empty
            status={isOnline() ? "complete" : "offline"}
            data-state="starting"
            role="status"
            aria-busy="true"
            xstyle={[styles.page, styles.starting]}
        >
            <EmptyHeader>
                <EmptyMedia>
                    <Planet state={described.planet} isOrbited xstyle={styles.planet} />
                </EmptyMedia>
                <EmptyTitle xstyle={text.title}>{locale().render(described.title)}</EmptyTitle>
                <EmptyDescription>
                    {isLong() ? locale().render(t`Waiting for Destack…`) : "\u00a0"}
                </EmptyDescription>
            </EmptyHeader>
        </Empty>
    );
}

/** Show a failure and the way out of it, in a part of the page, all of it, or the whole view. */
function Errored(
    properties: ViewErroredProperties & {
        /** The room it fills. */
        readonly room: "part" | "page" | "view";
    },
): JSX.Element {
    // read the failure's state, the object the person may ask for, and its description
    const locale = useLocale();
    const environment = useEnvironment();
    const actions = useActions();
    const isOnline = useConnectivity();
    const shown = () => ViewState.of(properties.failure);
    const isPassing = () =>
        shown() === "failed" || (shown() !== "starting" && Failure.isTransient(properties.failure));
    const requiresReload = () => ViewState.requiresReload(properties.failure);
    const isRetried = () => isPassing() && (properties.retry !== null || requiresReload());
    const isPage = () => properties.room !== "part";
    const isSignedOut = () =>
        shown() === "unauthorized" && properties.failure.reason !== "SESSION_UNAUTHENTICATED";
    const described = () => (isSignedOut() ? SIGN_IN : ViewState.describe(shown()));
    const denied = () => PermissionReference.unreadable(properties.failure);
    const picture = () =>
        denied() !== undefined
            ? "lock"
            : shown() === "unauthorized"
              ? "key"
              : shown() === "not-found"
                ? "compass"
                : "life-buoy";
    const description = () => {
        // tell who can help where the person may ask
        if (denied() !== undefined) {
            return locale().render(t`Ask the owner for access.`);
        }

        // read any other failure's own words
        const declared = actions.describe(properties.failure, []);

        // describe an outdated page by its state, any other by its own words first
        const own = isSignedOut()
            ? SIGN_IN.description
            : ViewState.description(shown(), {
                  isRecovering: properties.retry === null,
                  isOnline: isOnline(),
              });

        return declared.description !== null && shown() !== "outdated"
            ? locale().render(declared.description, declared.arguments)
            : own === null
              ? undefined
              : locale().render(own);
    };

    // retry a passing failure once the wait it asks for passes
    const wait = properties.failure.retryAfter;
    if (!isServer && Failure.isTransient(properties.failure) && wait !== undefined) {
        const handle = environment.clock.setTimeout(() => properties.retry?.(), wait);
        onCleanup(() => environment.clock.clearTimeout(handle));
    }

    // ask the person for the grant, on the page itself
    const mount = useMount();
    const consent = () => mount().consent(properties.failure);

    // mute the reload toast
    const toaster = useToastMaybe();
    const [content, setContent] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const isInView = createVisibilityObserver(content, { initialValue: true });
    createEffect(
        () => shown() === "outdated" && isInView(),
        (isOffering) => (isOffering ? toaster?.mute(OUTDATED_TOAST) : undefined),
    );

    // leave a missing page by the history
    const { navigation } = environment;
    const leave = () => {
        // step back in the history
        if (navigation.canGoBack) {
            navigation.back();
        }
        // open the view's start
        else {
            navigation.navigate(`${mount().context.root}/`);
        }
    };

    // draw again, or load the page again where only a new page recovers
    const retry = () => {
        if (requiresReload()) {
            navigation.reload();
        } else {
            properties.retry?.();
        }
    };

    // sign in again on the page, else load it again
    const signIn = () => {
        if (!consent()) {
            navigation.reload();
        }
    };

    return (
        <Empty
            status="complete"
            data-state={shown()}
            data-reason={properties.failure.reason}
            role={shown() === "starting" ? "status" : "alert"}
            aria-busy={shown() === "starting" ? "true" : undefined}
            xstyle={[
                isPage() && styles.page,
                properties.room === "view" && styles.view,
                shown() === "starting" && styles.starting,
            ]}
        >
            {/* Mark, title and description */}
            <EmptyHeader>
                <Show
                    when={isPage()}
                    fallback={
                        <EmptyMedia>
                            {shown() === "starting" ? (
                                <Spinner />
                            ) : (
                                <Emblem icon={picture()} look="bare" />
                            )}
                        </EmptyMedia>
                    }
                >
                    <EmptyMedia>
                        <Planet
                            state={ViewState.describe(shown()).planet}
                            isOrbited={shown() === "starting"}
                            xstyle={styles.planet}
                        />
                    </EmptyMedia>
                </Show>
                <EmptyTitle xstyle={isPage() && text.title}>
                    {locale().render(described().title)}
                </EmptyTitle>
                <Show when={description()}>
                    {(words) => <EmptyDescription>{words()}</EmptyDescription>}
                </Show>
            </EmptyHeader>

            {/* Way out */}
            <EmptyContent ref={setContent}>
                {denied() !== undefined ? (
                    <Show when={denied()}>{(object) => <ObjectRequest object={object()} />}</Show>
                ) : shown() === "ungranted" || shown() === "unconfirmed" ? (
                    <Button onClick={consent}>
                        {locale().render(t.context("action")`Continue`)}
                    </Button>
                ) : shown() === "unauthorized" ? (
                    <Button onClick={signIn}>
                        {locale().render(t.context("action")`Sign in`)}
                    </Button>
                ) : shown() === "outdated" ? (
                    <Button
                        onClick={(event) =>
                            void actions.run(reload, event.currentTarget).catch(reportError)
                        }
                    >
                        {locale().render(t.context("action")`Reload`)}
                    </Button>
                ) : shown() === "not-found" ? (
                    <Button variant="outline" onClick={leave}>
                        {locale().render(
                            navigation.canGoBack
                                ? t.context("action")`Go back`
                                : t.context("action")`Go to start`,
                        )}
                    </Button>
                ) : isRetried() ? (
                    <Button variant="outline" onClick={retry}>
                        {locale().render(
                            requiresReload()
                                ? t.context("action")`Reload`
                                : t.context("action")`Try again`,
                        )}
                    </Button>
                ) : undefined}
            </EmptyContent>
        </Empty>
    );
}

/** Draw a failure of the whole view, loading a page a new version broke again. */
function RootErrored(properties: ViewErroredProperties): JSX.Element {
    // leave a view in a shell to its person, as the page around it may have unsaved text
    const { navigation } = useEnvironment();
    const isOutdated = useOutdated();
    const mount = useMount();
    createEffect(
        () =>
            isOutdated() &&
            ViewState.of(properties.failure) === "outdated" &&
            mount().host === null,
        (isStale) => {
            if (isStale) {
                navigation.reload();
            }
        },
    );

    return <Errored {...properties} room="view" />;
}

/** Draw the failures of the views below in a part of the page, as a panel does. */
export function ViewStateInline(properties: { readonly children: JSX.Element }): JSX.Element {
    return <ViewErroredContext value={ViewErrored}>{properties.children}</ViewErroredContext>;
}

/** Draw the kit's wait and failure parts for every view below. */
export function ViewStateRoot(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <ViewLoadingContext value={ViewLoading}>
            <ViewErroredContext value={RootErrored}>
                <ViewBoundary>
                    <ViewErroredContext value={PageErrored}>
                        {properties.children}
                    </ViewErroredContext>
                </ViewBoundary>
            </ViewErroredContext>
        </ViewLoadingContext>
    );
}
