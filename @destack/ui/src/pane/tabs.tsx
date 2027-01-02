import { ObjectPermalink } from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color } from "@destack/theme/tokens.stylex";
import { For, type JSX, omit, Show, untrack } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { contentOr, mergeProperties, type RenderAttributes } from "../render/index.ts";
import { SortableContainer, SortableItem } from "../sortable/index.ts";
import {
    TabsClose,
    TabsItem,
    type TabsItemProperties,
    TabsList,
    type TabsListProperties,
    TabsTitle,
    TabsTrigger,
} from "../tabs/index.ts";
import { usePane } from "./state.ts";
import { PANE_TYPE, TAB_TYPE } from "./drag.ts";
import { type PaneItem, PaneLayout } from "@destack/view/frame/pane";

/** The styles of a pane's tabs. */
const styles = style.create({
    // step back as the selected tab of a pane the person is not in
    quiet: {
        color: { default: color.mutedForeground, [media.forcedColors]: "HighlightText" },
    },
});

/** The properties of the list of a pane's tabs. */
export type PaneTabsListProperties = Pick<TabsListProperties, "variant" | "sizing"> & {
    /** Render an item's tab, the standard one by default. */
    readonly children?: (item: () => PaneItem) => JSX.Element;
};

/** Render the tabs of a pane's items, which move within it and to others. */
export function PaneTabsList(properties: PaneTabsListProperties): JSX.Element {
    // take what the pane takes among its tabs, besides panes
    const { pane, group } = usePane();
    const types = (): readonly string[] =>
        [TAB_TYPE, ...(group.entry(pane().id)?.accepts() ?? [])].filter(
            (type, index, all) => type !== PANE_TYPE && all.indexOf(type) === index,
        );

    // list the tabs of every pane where only the active one shows
    const items = (): readonly PaneItem[] => {
        if (!group.isSingle()) {
            return pane().items;
        }

        return group.layout().active === pane().id
            ? PaneLayout.panes(group.layout()).flatMap((each) => each.items)
            : [];
    };

    return (
        <SortableContainer
            id={untrack(() => pane().id)}
            orientation="horizontal"
            accepts={types()}
            height={group.placement(pane().id)?.height ?? 0}
            render={(list) => (
                <TabsList
                    {...list}
                    variant={properties.variant ?? "card"}
                    sizing={properties.sizing ?? "shrink"}
                />
            )}
        >
            <For each={items()} keyed={(item) => item.id}>
                {(item) =>
                    properties.children === undefined ? (
                        <PaneTab item={item()} />
                    ) : (
                        properties.children(item)
                    )
                }
            </For>
        </SortableContainer>
    );
}

/** The properties of a pane's tab. */
export type PaneTabProperties = Omit<TabsItemProperties, "value"> & {
    /** The item. */
    readonly item: PaneItem;
};

/** Render the tab of an item, with its value and a close button by default. */
export function PaneTab(properties: PaneTabProperties): JSX.Element {
    // drag the tab by itself
    const rest = omit(properties, "item", "children");
    const { pane, group } = usePane();
    const id = untrack(() => properties.item.id);

    // step back as the selected tab while another pane is active
    const isQuiet = (): boolean =>
        group.layout().active !== pane().id &&
        PaneLayout.panes(group.layout()).length > 1 &&
        PaneLayout.selected(pane())?.id === id;
    const item = (part: RenderAttributes): JSX.Element => (
        <TabsItem
            {...part}
            {...rest}
            value={id}
            xstyle={[isQuiet() && styles.quiet, properties.xstyle]}
        />
    );

    return (
        <SortableItem
            id={id}
            type={TAB_TYPE}
            disabled={group.isLocked()}
            activator="item"
            sensors={["pointer"]}
            render={item}
        >
            {contentOr(properties, () => (
                <>
                    <PaneTabLink item={properties.item}>
                        <Show when={group.options.icon?.(properties.item)}>
                            {(icon) => <Icon icon={icon()} />}
                        </Show>
                        <TabsTitle>
                            {group.options.label?.(properties.item) ?? properties.item.value}
                        </TabsTitle>
                    </PaneTabLink>
                    <TabsClose />
                </>
            ))}
        </SortableItem>
    );
}

/** Render what a tab shows of its item, a link where its item has an address. */
export function PaneTabLink(properties: {
    /** The item. */
    readonly item: PaneItem;
    /** What it shows, such as an icon and a title. */
    readonly children: JSX.Element;
}): JSX.Element {
    // leave a press with a modifier to the browser, which opens the address elsewhere
    const { group } = usePane();
    const hasAddress = untrack(() => group.options.href !== undefined);
    const link = (part: RenderAttributes): JSX.Element => (
        <a
            {...mergeProperties(part, {
                get href() {
                    return group.options.href?.(properties.item);
                },
                get [ObjectPermalink.attribute]() {
                    const object = group.options.reference?.(properties.item.id);

                    return object === undefined ? undefined : ObjectPermalink.of(object);
                },
                type: undefined,
                onKeyDown: (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
                    if (event.key === " ") {
                        event.preventDefault();
                        event.currentTarget.click();
                    }
                },
            })}
            onClick={(event) => {
                if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
                    event.preventDefault();
                    group.select(properties.item.id);
                }
            }}
        />
    );

    return hasAddress ? (
        <TabsTrigger render={link}>{properties.children}</TabsTrigger>
    ) : (
        <TabsTrigger>{properties.children}</TabsTrigger>
    );
}
