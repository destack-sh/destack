import type { ViewErroredProperties } from "../declare/view.ts";
import { ViewErroredContext, ViewLoadingContext } from "../page/context.ts";
import type { PageDeclarations } from "../page/view.ts";
import type { JSX } from "../solid/component.ts";

/** Hold a view's place while it waits, as a test page draws it. */
export function TestLoading(): JSX.Element {
    return <div aria-busy="true" />;
}

/** Show a failure's code as a button that retries, as a test page draws it. */
export function TestErrored(properties: ViewErroredProperties): JSX.Element {
    return (
        <button type="button" role="alert" onClick={() => properties.retry?.()}>
            {properties.failure.code}
        </button>
    );
}

/** Draw the test parts for every view below, as the kit draws its own. */
export function TestStates(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <ViewLoadingContext value={TestLoading}>
            <ViewErroredContext value={TestErrored}>{properties.children}</ViewErroredContext>
        </ViewLoadingContext>
    );
}

/** The declarations of a test page. */
export const TEST_DECLARED: PageDeclarations = { package: null, actions: [], icons: [] };
