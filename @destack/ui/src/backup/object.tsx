import type { ObjectDifference } from "@destack/installation/object";
import { argument, t } from "@destack/locale";
import { ObjectAppearance, type ObjectType } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectTypeReference } from "@destack/sync";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    type JSX,
    LayoutCatalog,
    Show,
    useContext,
    useLocale,
    useObjectType,
    useView,
} from "@destack/view";
import { SubjectAvatar } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Item, ItemButton, ItemContent, ItemTitle } from "../item/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { RevisionChange, RevisionTitle } from "../revision/index.ts";

/** The number of others past the listed ones. */
export const MORE = t.context("label")`${argument("count")} more`;

/** The styles of an object of a backup. */
const styles = style.create({
    // line the signs up below the icon of the heading
    row: { paddingInline: 0, paddingBlock: space[1] },
    content: { flexDirection: "row", alignItems: "center", gap: space[2], minInlineSize: 0 },
    title: {
        display: "block",
        overflow: "hidden",
        fontWeight: weight.regular,
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    quiet: {
        minInlineSize: 0,
        overflow: "hidden",
        color: color.mutedForeground,
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    last: {
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
    },
});

/** Render an object of a backup: what changes in it, by whom and when it was changed last. */
export function BackupObject(properties: {
    /** The object. */
    readonly object: ObjectDifference;
    /** Its type. */
    readonly type: ObjectTypeReference | undefined;
    /** What starts the row, such as the sign of its change. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read its title and its icon as they come back
    const locale = useLocale();
    const navigation = useContext(ObjectNavigationContext);
    const view = useView();
    const title = () => properties.object.title ?? ObjectAppearance.untitled(locale());
    const renamed = () => {
        // read the title after a change of the title alone
        const { edit, title: former } = properties.object;
        const [only, ...others] = Object.values(edit?.fields ?? {});
        const isAlone = others.length === 0 && edit?.texts.length === 0 && edit.others === 0;

        return isAlone && only?.before === former && typeof only.after === "string"
            ? only.after
            : undefined;
    };
    const words = () => (
        <Show when={renamed()} fallback={title()}>
            {(next) => <RevisionTitle before={title()} after={next()} />}
        </Show>
    );
    const reference = () => {
        const { type } = properties;

        return type && { ...type, scope: view().space, id: properties.object.id };
    };
    const edit = () => {
        // write the change as an update of the person who changed the object last
        const { object, type } = properties;
        const { author: caller, edit: changed } = object;

        return type === undefined || caller === null || changed === null
            ? undefined
            : { type, row: { ...changed, kind: "update" as const, caller, share: null } };
    };
    const isPresent = () => navigation !== null && properties.object.kind !== "added";
    const appearance = (): ObjectAppearance => ({
        title: title(),
        isUntitled: properties.object.title === null,
        ...(properties.object.icon === undefined ? {} : { icon: properties.object.icon }),
        card: {},
    });

    return (
        <Item size="xs" data-slot="backup-object" xstyle={styles.row}>
            {properties.children}
            <Show when={reference()} fallback={<Icon icon="shapes" />}>
                {(object) => <ObjectIcon reference={object()} appearance={appearance()} />}
            </Show>
            <ItemContent xstyle={styles.content}>
                <Show
                    when={isPresent() ? reference() : undefined}
                    fallback={<ItemTitle xstyle={styles.title}>{words()}</ItemTitle>}
                >
                    {(object) => (
                        <ItemButton onClick={() => navigation?.open(object(), "here")}>
                            <ItemTitle xstyle={styles.title}>{words()}</ItemTitle>
                        </ItemButton>
                    )}
                </Show>
                <Show
                    when={properties.object.kind === "changed" && renamed() === undefined}
                    fallback={
                        <span {...style.attrs(styles.quiet)}>{properties.object.description}</span>
                    }
                >
                    <Show
                        when={edit()}
                        fallback={
                            <span {...style.attrs(styles.quiet)}>
                                {locale().render(t.context("option")`Edited`)}
                            </span>
                        }
                    >
                        {(shown) => <BackupEdit type={shown().type} row={shown().row} />}
                    </Show>
                    <Show when={properties.object.edit?.others}>
                        {(count) => (
                            <span {...style.attrs(styles.quiet)}>
                                {locale().render(MORE, { count: count() })}
                            </span>
                        )}
                    </Show>
                </Show>
            </ItemContent>

            {/* Last change */}
            <span {...style.attrs(styles.last)}>
                <Show when={properties.object.author}>
                    {(author) => <SubjectAvatar subject={author()} size="xs" />}
                </Show>
                <Show when={properties.object.updatedAt}>
                    {(time) => <RelativeTime value={time()} />}
                </Show>
            </span>
        </Item>
    );
}

/** Render the fields that a restore changes in an object, as its history shows them. */
function BackupEdit(properties: {
    /** The type of the object. */
    readonly type: ObjectTypeReference;
    /** The change. */
    readonly row: Parameters<ObjectType["lines"]>[0];
}): JSX.Element {
    // declare the type and its properties
    const view = useView();
    const type = useObjectType(
        () => properties.type,
        () => view().space,
    );
    const catalog = createMemo(() => new LayoutCatalog(type()));

    return (
        <RevisionChange
            object={catalog().type}
            properties={catalog().properties()}
            row={properties.row}
        />
    );
}
