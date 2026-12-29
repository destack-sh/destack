import type { AccessExpression } from "@destack/access";
import { type ObjectType, Presentation } from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { icon, space, weight } from "@destack/theme/tokens.stylex";
import {
    type JSX,
    Loading,
    type LookupObject,
    CoverCaptureContext,
    Show,
    useContext,
    useLookup,
    useObject,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { ObjectChip, ObjectChipIcon, ObjectChipTitle } from "../object-chip/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";

/** The styles of an embedded object's card. */
const styles = style.create({
    // center the icon and the title in the height it is given, cutting a long title
    card: {
        [icons.size]: icon.base,
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        gap: space[2],
        inlineSize: "100%",
        blockSize: "100%",
        minInlineSize: 0,
        overflow: "hidden",
        paddingInline: space[4],
        fontWeight: weight.medium,
    },
    title: {
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The properties of an embedded object. */
export interface ObjectEmbedProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render an embedded object: its picture, else a card of its icon and title. */
export function ObjectEmbed(properties: ObjectEmbedProperties): JSX.Element {
    // read the object for its cover
    const found = useObject(() => properties.reference);

    // show in a stored cover only what each of its readers may read
    const captured = useContext(CoverCaptureContext);
    const lookup = useLookup();
    const isWaiting = () => captured !== null && lookup.isOffline(properties.reference);
    const isShown = () => {
        const object = found();

        return captured === null || (object !== undefined && isReadThrough(object, captured));
    };

    return (
        <Loading fallback={<ObjectEmbedCard reference={properties.reference} />}>
            <Show
                when={isShown()}
                fallback={
                    <span
                        data-slot="object-embed-icon"
                        aria-busy={isWaiting() ? "true" : undefined}
                        {...style.attrs(styles.card)}
                    >
                        <Icon icon="box" />
                    </span>
                }
            >
                <Show
                    when={found()}
                    fallback={<ObjectEmbedCard reference={properties.reference} />}
                >
                    {(object) => (
                        <ObjectPicture object={object().type} row={object().row}>
                            <ObjectEmbedCard reference={properties.reference} />
                        </ObjectPicture>
                    )}
                </Show>
            </Show>
        </Loading>
    );
}

/** Report whether every reader of a parent may read how an object under it looks. */
function isReadThrough({ type, row }: LookupObject, parent: ObjectReference): boolean {
    // read it by the parent's permission
    const read = type.policy.definition.permissions["read"];
    const isRead =
        read !== undefined &&
        isThroughParent(read) &&
        ObjectReference.isSame(parent, type.parentReference(row));

    return isRead && type.titleReference(row) === undefined && !isConcealable(type);
}

/** Report whether a reader of a type's objects may lack a field its looks read. */
function isConcealable(type: ObjectType): boolean {
    // count each concealable field for a color by conditions, which may read any
    const concealable = type.concealable("read");
    const { color } = type.presentation;
    const isConditional = color !== undefined && "conditions" in color;

    return isConditional
        ? concealable.length > 0
        : Presentation.columns(type.presentation).some((name) => concealable.includes(name));
}

/** Report whether an expression permits every reader of the parent, in one of a union's terms. */
function isThroughParent(expression: AccessExpression): boolean {
    return expression.kind === "union"
        ? expression.expressions.some((each) => isThroughParent(each))
        : expression.kind === "through" &&
              expression.relation === "parent" &&
              expression.permission === "read";
}

/** Render an embedded object as a card of its icon and title. */
function ObjectEmbedCard(properties: ObjectEmbedProperties): JSX.Element {
    return (
        <ObjectChip reference={properties.reference}>
            <span data-slot="object-embed-card" {...style.attrs(text.sm, styles.card)}>
                <ObjectChipIcon />
                <span {...style.attrs(styles.title)}>
                    <ObjectChipTitle />
                </span>
            </span>
        </ObjectChip>
    );
}
