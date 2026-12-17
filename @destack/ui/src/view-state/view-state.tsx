import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { motion, space } from "@destack/theme/tokens.stylex";
import {
    isServer,
    type JSX,
    onCleanup,
    useActions,
    useEnvironment,
    useLocale,
    useMount,
    ViewErroredContext,
    ViewLoadingContext,
} from "@destack/view";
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
import { Icon } from "../icon/index.ts";
import { loading } from "../loader/loader.stylex.ts";
import { Spinner } from "../spinner/index.ts";

/** The fade-in of a starting view. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The styles of a view's states. */
const styles = style.create({
    place: {
        display: "grid",
        placeItems: "center",
        minBlockSize: "100%",
        padding: space[6],
        boxSizing: "border-box",
    },
    // show a start only once it takes a while
    starting: {
        opacity: 0,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: loading.delay,
        animationFillMode: "forwards",
    },
});

/** Hold a view's place while it waits. */
export function ViewLoading(): JSX.Element {
    return <div aria-busy="true" {...style.attrs(styles.place)} />;
}

/** Show a view's failure and the way out of it. */
export function ViewErrored(properties: ViewErroredProperties): JSX.Element {
    // read the failure's state and its description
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

    // sign in again
    const signIn = () => {
        if (ViewState.request(properties.failure) === undefined) {
            environment.navigation.reload();
        } else {
            properties.retry();
        }
    };

    return (
        <div
            data-state={shown()}
            data-reason={properties.failure.reason}
            {...style.attrs(styles.place, shown() === "starting" && styles.starting)}
        >
            <Empty
                role={shown() === "starting" ? "status" : "alert"}
                aria-busy={shown() === "starting" ? "true" : undefined}
            >
                {/* Mark, title and description */}
                <EmptyHeader>
                    <EmptyMedia variant="icon">
                        {shown() === "starting" ? (
                            <Spinner />
                        ) : (
                            <Icon icon="triangle-exclamation-point" />
                        )}
                    </EmptyMedia>
                    <EmptyTitle>{locale().render(described().title)}</EmptyTitle>
                    <EmptyDescription>{description()}</EmptyDescription>
                </EmptyHeader>

                {/* Way out */}
                <EmptyContent>
                    {shown() === "ungranted" ? (
                        <Button onClick={consent}>
                            {locale().render(t.context("action")`Continue`)}
                        </Button>
                    ) : shown() === "unauthorized" ? (
                        <Button onClick={signIn}>
                            {locale().render(t.context("action")`Sign in`)}
                        </Button>
                    ) : shown() === "outdated" ? (
                        <Button onClick={() => environment.navigation.reload()}>
                            {locale().render(t.context("action")`Reload`)}
                        </Button>
                    ) : shown() !== "starting" && Failure.isTransient(properties.failure) ? (
                        <Button variant="outline" onClick={() => properties.retry()}>
                            {locale().render(t.context("action")`Try again`)}
                        </Button>
                    ) : undefined}
                </EmptyContent>
            </Empty>
        </div>
    );
}

/** Draw the kit's wait and failure parts for every view below. */
export function ViewStateRoot(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <ViewLoadingContext value={ViewLoading}>
            <ViewErroredContext value={ViewErrored}>{properties.children}</ViewErroredContext>
        </ViewLoadingContext>
    );
}
