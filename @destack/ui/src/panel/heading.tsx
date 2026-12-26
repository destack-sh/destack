import { TextSpan, type ObjectType } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import {
    createMemo,
    createProjection,
    For,
    type JSX,
    Show,
    untrack,
    useLocationState,
    useLocale,
    useLocation,
    useTextBlocks,
} from "@destack/view";
import { color, stroke } from "@destack/theme/tokens.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import { CollapsibleContent } from "../collapsible/index.ts";
import { indentAt } from "../disclosure/index.ts";
import { useFrame } from "../frame/context.ts";
import { TextHeading } from "../text/outline.ts";
import { PanelGroupCollapsible } from "./group.tsx";
import { PanelGroupTrigger, PanelMenu, PanelMenuButton, PanelMenuItem } from "./panel.tsx";

/** The styles of a page's headings. */
const styles = style.create({
    // stay in view below a long tree, and scroll apart from it
    group: {
        position: "sticky",
        insetBlockEnd: 0,
        zIndex: 1,
        flexShrink: 0,
        maxHeight: "calc(100% / 3)",
        overflow: "auto",
        backgroundColor: surfaces.ground,
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    // indent a heading under the larger ones
    heading: (depth: number) => ({
        paddingInlineStart: indentAt(depth),
    }),
});

/** The properties of the headings of the open object's text. */
export interface PanelHeadingsProperties {
    /** The type of the object. */
    readonly type: ObjectType;
    /** The field of the text. */
    readonly field: string;
}

/** Render the headings of the open object's text, each scrolling the page to it by a press. */
export function PanelHeadings(properties: PanelHeadingsProperties): JSX.Element {
    // find the open object
    const [location] = useLocation(useFrame());
    const open = createMemo(() =>
        Object.values(location().objects).find((each) => properties.type.isTypeOf(each)),
    );

    return (
        <For each={[open()].filter((each) => each !== undefined)} keyed={(each) => each.id}>
            {(object) => (
                <AsyncBoundary fallback={null} ungranted="show">
                    <HeadingList {...properties} object={object()} />
                </AsyncBoundary>
            )}
        </For>
    );
}

/** Render the headings of one object's text, nothing without any. */
function HeadingList(
    properties: PanelHeadingsProperties & {
        /** The object. */
        readonly object: ObjectReference;
    },
): JSX.Element {
    // follow the headings with text, and the smallest indent among them
    const locale = useLocale();
    const { type, field, object } = untrack(() => ({
        type: properties.type,
        field: properties.field,
        object: properties.object,
    }));
    const blocks = useTextBlocks(type, object.id, field, { scope: () => object.scope });
    const headings = createMemo(
        () =>
            TextHeading.list(blocks()).filter(
                ({ block }) => TextSpan.plain(block.spans).trim() !== "",
            ),
        { equals: (left, right) => TextHeading.isSame(left, right) },
    );
    const top = () => Math.min(...headings().map(({ level }) => level));

    // mark the heading the person is at, redrawing it and the one before alone
    const entry = useLocationState();
    const scroll = () => entry.state().scroll;
    const current = createProjection<Record<string, boolean>>((draft) => {
        const key = scroll()?.anchor?.key;
        for (const each of Object.keys(draft).filter((marked) => marked !== key)) {
            delete draft[each];
        }
        if (key !== undefined) {
            draft[key] = true;
        }
    }, {});

    // scroll the page to a heading
    const show = (key: string) =>
        entry.change({ scroll: { top: scroll()?.top ?? 0, anchor: { key, offset: 0 } } });

    return (
        <Show when={headings().length > 0}>
            <PanelGroupCollapsible name="headings" xstyle={styles.group}>
                <PanelGroupTrigger>
                    {locale().render(t.context("title")`On this page`)}
                </PanelGroupTrigger>
                <CollapsibleContent>
                    <PanelMenu>
                        <For each={headings()} keyed={({ block }) => block.key}>
                            {(heading) => (
                                <PanelMenuItem xstyle={styles.heading(heading().level - top())}>
                                    <PanelMenuButton
                                        size="sm"
                                        active={current[heading().block.key] === true}
                                        onClick={() => show(heading().block.key)}
                                    >
                                        <span>{TextSpan.plain(heading().block.spans)}</span>
                                    </PanelMenuButton>
                                </PanelMenuItem>
                            )}
                        </For>
                    </PanelMenu>
                </CollapsibleContent>
            </PanelGroupCollapsible>
        </Show>
    );
}
