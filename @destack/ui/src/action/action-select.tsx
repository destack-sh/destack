import type { Action, ActionInputs, Choice } from "@destack/object";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { color, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    Show,
    useAction,
    useActions,
    useLocale,
    onSettled,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { LazyIcon } from "../icon/index.ts";
import { mergeProperties } from "../render/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";

/** The styles of an action's select. */
const styles = style.create({
    empty: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    mark: {
        color: color.mutedForeground,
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
    /** What it shows while it has no value, the action's title by default. */
    readonly placeholder?: string;
    /** The icon before a value without its own and before the placeholder, none by default. */
    readonly icon?: IconName | undefined;
    /** Render the values it has, each with its icon and title by default. */
    readonly children?: (chosen: readonly Choice[]) => JSX.Element;
}

/** Render a button that shows the value an action sets, and picks another beside it. */
export function ActionSelect<Inputs extends ActionInputs>(
    properties: ActionSelectProperties<Inputs>,
): JSX.Element {
    // read the input it asks for, and the choices where the button stands
    const actions = useActions();
    const locale = useLocale();
    const rest = omit(properties, "action", "placeholder", "icon", "children");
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

        return element === undefined ? undefined : { action: properties.action, element };
    });
    const chosen = createMemo(() => {
        // take the listed choices it has, else title each value set of an input without a list
        const input = own.input();

        return own.isListed() || input === undefined
            ? own.choices().filter((choice) => own.isChosen(choice))
            : own
                  .chosen()
                  .filter((value) => value !== null)
                  .map((value) => input.choice(value, locale));
    });

    // show what it is set to, else what stands for nothing
    const isSet = () => chosen().some((choice) => choice.value !== null);
    const nothing = () =>
        properties.placeholder ?? chosen()[0]?.title ?? locale.render(properties.action.title);
    const label = () =>
        [
            locale.render(properties.action.title),
            locale.list(chosen().map((choice) => choice.title)),
        ]
            .filter((each) => each !== "")
            .join(": ");
    const mark = () => (
        <Show when={properties.icon}>
            {(name) => <LazyIcon name={name()} xstyle={styles.mark} />}
        </Show>
    );
    const standard = () => (
        <For each={chosen()}>
            {(choice) => (
                <>
                    <Show
                        when={choice.icon !== undefined || choice.color !== undefined}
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
        <Button
            variant="ghost"
            size="sm"
            data-slot="action-select"
            data-action={properties.action.name}
            aria-haspopup="dialog"
            aria-label={label()}
            {...mergeProperties(
                {
                    ref: (element: HTMLElement) => {
                        created = element;
                    },
                    onClick: (event: MouseEvent & { readonly currentTarget: HTMLElement }) =>
                        actions.start(properties.action, event.currentTarget),
                },
                rest,
            )}
        >
            <Show
                when={isSet() || (chosen().length > 0 && properties.children !== undefined)}
                fallback={
                    <>
                        {mark()}
                        <span {...style.attrs(styles.text, styles.empty)}>{nothing()}</span>
                    </>
                }
            >
                {properties.children === undefined ? standard() : properties.children(chosen())}
            </Show>
        </Button>
    );
}
