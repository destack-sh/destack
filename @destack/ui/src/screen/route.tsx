import { screen } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JSX, Show, untrack, useAppearance, useClient, useQuery } from "@destack/view";
import { Breadcrumb, BreadcrumbList, ObjectTrail } from "../breadcrumb/index.ts";
import { FrameHeader, FrameObjectActions } from "../frame/index.ts";
import { useFrame } from "../frame/context.ts";
import { ObjectTitleInput } from "../object-header/index.ts";
import { PageMain, PageTitle } from "../page/index.ts";
import { type ScreenRow, useSpaceScreen } from "./arrangement.ts";
import { ScreenEditButton, ScreenGrid, ScreenPage } from "./grid.tsx";

/** Render a screen of the space: the title, then the widgets. */
export default function ScreenRoute(properties: {
    readonly parameters: { readonly screen: ObjectReference };
}): JSX.Element {
    // follow the screen that the address opens
    const client = useClient({ screen });
    const shown = useQuery(() =>
        client.screen.get({
            scope: properties.parameters.screen.scope,
            id: screen.identifier(properties.parameters.screen.id),
        }),
    );

    return (
        <Show when={shown()}>
            {(row) => <ScreenContent row={row()} reference={properties.parameters.screen} />}
        </Show>
    );
}

/** Render the header and the widgets of a screen. */
function ScreenContent(properties: {
    /** The screen. */
    readonly row: ScreenRow;
    /** The reference to the screen. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // read the widgets of the app, and follow the arrangement
    const view = untrack(useFrame);
    const arrangement = useSpaceScreen(() => properties.row);
    const appearance = useAppearance(screen);

    return (
        <>
            <FrameHeader>
                <Breadcrumb>
                    <BreadcrumbList>
                        <ObjectTrail view={view} reference={properties.reference} />
                    </BreadcrumbList>
                </Breadcrumb>
                <FrameObjectActions object={screen} row={properties.row}>
                    <ScreenEditButton arrangement={arrangement} />
                </FrameObjectActions>
            </FrameHeader>
            <ScreenPage arrangement={arrangement}>
                <PageMain width="wide">
                    <PageTitle>
                        <ObjectTitleInput
                            object={screen}
                            row={properties.row}
                            autofocus={untrack(() => appearance(properties.row).isUntitled)}
                        />
                    </PageTitle>
                    <ScreenGrid arrangement={arrangement} widgets={view.widgets} />
                </PageMain>
            </ScreenPage>
        </>
    );
}
