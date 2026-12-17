import type { ViewErroredProperties } from "../declare/view.ts";
import type { PageDeclarations } from "../page/view.ts";
import type { JSX } from "../solid/component.ts";

/** Hold a view's place while it waits, as a test page draws it. */
export function TestLoading(): JSX.Element {
    return <div aria-busy="true" />;
}

/** Show a failure's code as a button that retries, as a test page draws it. */
export function TestErrored(properties: ViewErroredProperties): JSX.Element {
    return (
        <button type="button" role="alert" onClick={() => properties.retry()}>
            {properties.failure.code}
        </button>
    );
}

/** The declarations of a test page. */
export const TEST_DECLARED: PageDeclarations = {
    actions: [],
    icons: [],
    loading: TestLoading,
    error: TestErrored,
};
