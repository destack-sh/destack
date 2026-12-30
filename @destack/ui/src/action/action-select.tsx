import { t } from "@destack/locale";
import type { Action, ActionInputs, Choice } from "@destack/object";
import type { IconName } from "@destack/icon";
import type { JsonValue } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    createSignal,
    For,
    type JSX,
    Match,
    omit,
    Show,
    Switch,
    useAction,
    useLocale,
    onSettled,
} from "@destack/view";
import { Autocomplete } from "../autocomplete/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuActionInput } from "./action-menu.tsx";
import { Icon } from "../icon/index.ts";
import { mergeProperties } from "../render/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Skeleton } from "../skeleton/index.ts";

/** The styles of an action's select. */
const styles = style.create({
    empty: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    mark: {
        color: color.mutedForeground,
    },
    // a short value's line
    loading: {
        blockSize: space[3],
        inlineSize: "8ch",
    },
    text: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
});

/** The properties of an action's select, the native button's attributes included. */
export interface ActionSelectProperties<Inputs extends ActionInputs = ActionInputs> extends Omit<
    ButtonProperties,
    "children"
> {
    /** The action, which asks for one input. */
    readonly action: Action<Inputs>;
    /** The values it has where the caller shows them, followed from its objects by default. */
    readonly values?: readonly JsonValue[] | undefined;
    /** What it shows while it has no value, the action's title by default. */
    readonly placeholder?: string;
    /** The icon before a value without its own and before the placeholder, none by default. */
    readonly icon?: IconName | undefined;
    /** Render the values it has, several where they differ, by default as icon and title. */
    readonly children?: (chosen: readonly Choice[]) => JSX.Element;
    /** Move the focus once its menu closes, to the button without one. */
    readonly finalFocus?: (() => void) | undefined;
}

/** Render a button that shows the value an action sets, and picks another in its menu. */
export function ActionSelect<Inputs extends ActionInputs>(
    properties: ActionSelectProperties<Inputs>,
): JSX.Element {
    // follow the action where the button stands
    const locale = useLocale();
    const rest = omit(
        properties,
        "action",
        "values",
        "placeholder",
        "icon",
        "children",
        "finalFocus",
    );
    const [button, setButton] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    let created: HTMLElement | undefined;
    onSettled(() => {
        // look for what runs it once it is in the page
        setButton(created);
    });
    const own = useAction(() => {
        const element = button();
        const { action, values } = properties;

        return element === undefined
            ? undefined
            : { action, element, ...(values === undefined ? {} : { values }) };
    });

    // show what it is set to, that its objects differ, else what stands for nothing
    const isMixed = () => own.values().length > 1;
    const isSet = () => own.current().some((choice) => choice.value !== null);
    const nothing = () =>
        properties.placeholder ??
        own.current()[0]?.title ??
        locale().render(properties.action.title);
    const label = () =>
        [
            locale().render(properties.action.title),
            isMixed()
                ? locale().render(t.context("option")`Mixed`)
                : locale().list(own.current().map((choice) => choice.title)),
        ]
            .filter((each) => each !== "")
            .join(": ");
    const mark = () => (
        <Show when={properties.icon}>{(name) => <Icon icon={name()} xstyle={styles.mark} />}</Show>
    );
    // show an icon the value has of its own, unlike the input's beside any text
    const isPicked = () => own.input()?.isPicked === true;
    const standard = () => (
        <For each={own.current()}>
            {(choice) => (
                <>
                    <Show
                        when={
                            isPicked() &&
                            (choice.icon !== undefined ||
                                choice.color !== undefined ||
                                ObjectReference.safeParse(choice.value).success)
                        }
                        fallback={mark()}
                    >
                        <ChoiceIcon choice={choice} />
                    </Show>
                    <span {...style.attrs(styles.text)}>{choice.title}</span>
                </>
            )}
        </For>
    );

    return (
        <Autocomplete filter={null}>
            <DropdownMenu finalFocus={properties.finalFocus}>
                {/* Button that shows the values */}
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...mergeProperties(
                                mergeProperties(attributes, {
                                    variant: "ghost" as const,
                                    size: "sm" as const,
                                    "data-slot": "action-select",
                                    "data-action": properties.action.name,
                                    get "data-empty"() {
                                        return own.isLoaded() && !isSet() && !isMixed()
                                            ? ""
                                            : undefined;
                                    },
                                    get "aria-label"() {
                                        return label();
                                    },
                                    ref: (element: HTMLElement) => {
                                        created = element;
                                    },
                                }),
                                rest,
                            )}
                        />
                    )}
                >
                    <Switch
                        fallback={
                            <>
                                {mark()}
                                <span {...style.attrs(styles.text, styles.empty)}>{nothing()}</span>
                            </>
                        }
                    >
                        {/* Loading, blank until the loading delay */}
                        <Match when={!own.isLoaded()}>
                            <Skeleton aria-hidden="true" xstyle={styles.loading} />
                        </Match>

                        {/* Mixed */}
                        <Match when={isMixed() && properties.children === undefined}>
                            {mark()}
                            <span {...style.attrs(styles.text)}>
                                {locale().render(t.context("option")`Mixed`)}
                            </span>
                        </Match>

                        {/* Set */}
                        <Match
                            when={
                                isSet() ||
                                (own.current().length > 0 && properties.children !== undefined)
                            }
                        >
                            {properties.children === undefined
                                ? standard()
                                : properties.children(own.current())}
                        </Match>
                    </Switch>
                </DropdownMenuTrigger>

                {/* Menu that picks another */}
                <DropdownMenuContent align="start">
                    <MenuActionInput action={properties.action} />
                </DropdownMenuContent>
            </DropdownMenu>
        </Autocomplete>
    );
}
