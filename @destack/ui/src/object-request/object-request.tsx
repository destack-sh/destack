import { Role } from "@destack/access";
import { t } from "@destack/locale";
import { accessRequest, Place } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { type Identifier, JsonValue } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import {
    For,
    type JSX,
    Loading,
    place,
    Show,
    useActions,
    useClient,
    useLocale,
    useMount,
    useObjectAppearance,
    useQuery,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from "../popover/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { Stack } from "../stack/index.ts";

/** The styles of an object's requests. */
const styles = style.create({
    // stand for the button while the request loads
    waiting: {
        blockSize: space[8],
    },
    // title the requests as quietly as the share menu's other groups
    heading: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // line the rows' media up with the heading
    rows: {
        marginInline: `calc(-1 * ${space[4]})`,
    },
});

/** The properties of a person's request for an object. */
export interface ObjectRequestProperties {
    /** The object. */
    readonly object: ObjectReference;
    /** The role to ask for, a viewer's by default. */
    readonly role?: ObjectReference;
    /** The label of the button that asks, for access by default. */
    readonly label?: string;
}

/** Render a button asking for access to an object, then what became of the request. */
export function ObjectRequest(properties: ObjectRequestProperties): JSX.Element {
    // follow the person's own request, open or answered
    const locale = useLocale();
    const actions = useActions();
    const mount = useMount();
    const scope = () => properties.object.scope;
    const client = useClient({ accessRequest }, { scope });
    const requests = useQuery(() =>
        client.accessRequest.findMany({ where: { object: { id: properties.object.id } } }),
    );
    const own = () => requests().find((row) => Subject.same(row.requester, mount().context.user));
    const isOpen = () => own()?.state === "open";

    // ask, or ask again once answered
    const ask = () => {
        const { object, role = Role.VIEWER } = properties;
        actions.start(accessRequest.action("create"), null, JsonValue.object({ object, role }));
    };

    return (
        <Show
            when={isOpen() ? own() : undefined}
            fallback={
                <>
                    <Show when={own()?.state === "rejected"}>
                        <span role="status">{locale().render(t`Your request was declined.`)}</span>
                    </Show>
                    <Button onClick={ask}>
                        {properties.label ?? locale().render(t.context("action")`Request access`)}
                    </Button>
                </>
            }
        >
            {(asked) => (
                <>
                    <span role="status">{locale().render(t`You requested access.`)}</span>
                    <span
                        ref={place(() =>
                            Place.objects([accessRequest.reference(scope(), asked().id)]),
                        )}
                    >
                        <ActionButton action={accessRequest.action("withdraw")} variant="outline" />
                    </span>
                </>
            )}
        </Show>
    );
}

/** The properties of the label of an object one may not edit. */
export interface ObjectViewOnlyProperties {
    /** The object. */
    readonly object: ObjectReference;
    /** Whether the person comments on it too. */
    readonly isCommenter: boolean;
}

/** Render that a person only views or comments on an object, with a way to ask to edit it. */
export function ObjectViewOnly(properties: ObjectViewOnlyProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
            >
                <Icon icon={properties.isCommenter ? "message-circle" : "eye"} />
                {locale().render(
                    properties.isCommenter
                        ? t.context("label")`Can comment`
                        : t.context("label")`View only`,
                )}
            </PopoverTrigger>
            <PopoverContent align="end">
                <Stack space="3">
                    <PopoverDescription>
                        {locale().render(
                            properties.isCommenter
                                ? t`You have comment access.`
                                : t`You have view access.`,
                        )}
                    </PopoverDescription>
                    {/* Open at once, before the person's own request is read */}
                    <Loading fallback={<Skeleton xstyle={styles.waiting} />}>
                        <ObjectRequest
                            object={properties.object}
                            role={Role.EDITOR}
                            label={locale().render(t.context("action")`Ask to edit`)}
                        />
                    </Loading>
                </Stack>
            </PopoverContent>
        </Popover>
    );
}

/** Render the open requests for an object, with the answers of whoever shares it. */
export function ObjectRequests(properties: {
    /** The object. */
    readonly object: ObjectReference;
    /** Title a role as the share menu does. */
    readonly titleOf: (role: Identifier<"role">) => string;
}): JSX.Element {
    // follow the requests the person may answer
    const locale = useLocale();
    const scope = () => properties.object.scope;
    const client = useClient({ accessRequest }, { scope });
    const requests = useQuery(() =>
        client.accessRequest.findMany({
            where: { object: { id: properties.object.id }, state: "open" },
            orderBy: { createdAt: "asc" },
        }),
    );

    return (
        <Show when={requests().length > 0}>
            <Stack space="1">
                <h3 {...style.attrs(text.xs, styles.heading)}>
                    {locale().render(t.context("title")`Requests`)}
                </h3>
                <ItemGroup xstyle={styles.rows}>
                    <For each={requests()} keyed={(row) => row.id}>
                        {(row) => (
                            <Item size="xs">
                                <ItemMedia>
                                    <ObjectAvatar reference={row().requester} size="sm" />
                                </ItemMedia>
                                <ItemContent>
                                    <ItemTitle>
                                        <RequesterName requester={row().requester} />
                                    </ItemTitle>
                                    <ItemDescription>
                                        {[properties.titleOf(row().role.id), row().note]
                                            .filter((each) => each !== null)
                                            .join(" · ")}
                                    </ItemDescription>
                                </ItemContent>
                                <ItemActions
                                    ref={place(() =>
                                        Place.objects([accessRequest.reference(scope(), row().id)]),
                                    )}
                                >
                                    <For each={["approve", "reject"] as const}>
                                        {(name) => (
                                            <ActionButton
                                                action={accessRequest.action(name)}
                                                variant="outline"
                                                size="sm"
                                            />
                                        )}
                                    </For>
                                </ItemActions>
                            </Item>
                        )}
                    </For>
                </ItemGroup>
            </Stack>
        </Show>
    );
}

/** Render the name of who asks. */
function RequesterName(properties: { readonly requester: Subject }): JSX.Element {
    const appearance = useObjectAppearance(() => Subject.object(properties.requester));

    return <>{appearance()?.title}</>;
}
