import { type Action, type ActionInputs, type ValuesOf } from "@destack/object";
import * as style from "@destack/style";
import { Icon, IconFillContext } from "@destack/ui/icon";
import type { IconName } from "@destack/icon";
import { JsonValue, present } from "@destack/schema";
import {
    createDeferred,
    createSignal,
    For,
    type JSX,
    omit,
    onFlush,
    Show,
    untrack,
    useAction,
    useActions,
    useLocale,
} from "@destack/view";
import { contentOr, mergeProperties, type RenderAttributes } from "../render/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";

/** The styles of a button by whether the person may run its action. */
const styles = style.create({
    // keep the room of a button until it is known
    unknown: { visibility: "hidden" },
    // win over the display its caller gives it
    refused: { display: "none !important" },
});

/** The properties of a button that runs an action. */
export interface ActionButtonProperties<Inputs extends ActionInputs = ActionInputs> extends Omit<
    ButtonProperties,
    "onClick"
> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** The values the button gives, the rest from where the person is. */
    readonly given?: Partial<ValuesOf<Inputs>>;
    /** Where it runs, where the button stands or the person last was by default. */
    readonly element?: Element | null;
    /** The icon, beside the title, or alone where it shows only its icon. */
    readonly icon?: IconName | undefined;
    /** Whether the started work goes on after the run, false by default. */
    readonly loading?: boolean;
    /** Whether it shows only its icon, square, its title in its tooltip. */
    readonly isIconOnly?: boolean;
    /** The address a press follows as a link, doing what the action does. */
    readonly href?: string;
    /** The name a press saves the address under, followed instead by default. */
    readonly download?: string;
}

/** Render a button that runs an action where it stands, else where the person last was. */
export function ActionButton<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    // read the action's title and the keys that run it
    const actions = useActions();
    const locale = useLocale();
    const rest = omit(
        properties,
        "action",
        "given",
        "element",
        "icon",
        "href",
        "download",
        "variant",
        "children",
        "isIconOnly",
        "loading",
    );
    const title = () => actions.title(properties.action, locale(), properties.given);
    const keys = () => actions.shortcut(properties.action, properties.given);

    // show the icon alone where asked, or the title without one
    const alone = () =>
        properties.isIconOnly === true ? (properties.icon ?? properties.action.icon) : undefined;
    const isAlone = () => alone() !== undefined;
    const icon = () => properties.icon ?? alone();
    const [button, setButton] = createSignal<Element | undefined>(undefined, { ownedWrite: true });
    const place = () => {
        // find where a press would run it
        const own = button();

        return properties.element !== undefined || own === undefined
            ? (properties.element ?? null)
            : actions.placeOf(properties.action, own, JsonValue.object(properties.given ?? {}));
    };
    const own = useAction(() => ({
        action: properties.action,
        element: place(),
        trigger: button() ?? null,
        given: properties.given,
        isFollowed: false,
    }));

    // keep the last decision while the next one comes
    const isPermitted = createDeferred(own.isPermitted, { loadingValue: undefined });
    const isDisabled = () =>
        properties.disabled === true || (button() !== undefined && !own.isEnabled());
    const pressed = () => {
        const on = own.isOn();

        return on === undefined ? undefined : on ? "true" : "false";
    };
    const run = (event: MouseEvent) => {
        // leave an action that does not run, whose button stays in the tab order
        if (isDisabled()) {
            event.preventDefault();
        }
        // run it, where the browser follows no link
        else if (properties.href === undefined) {
            own.start();
        }
    };

    // keep the page where a browser opens what it does not save, as it does of another origin
    const link = (attributes: RenderAttributes): JSX.Element => (
        <a
            {...attributes}
            href={properties.href}
            download={properties.download}
            target={properties.download === undefined ? undefined : "_blank"}
            rel={properties.download === undefined ? undefined : "noreferrer"}
        />
    );

    // render the button, chaining the caller's reference and handlers
    const render = (attributes: RenderAttributes) => (
        <Button
            {...mergeProperties(
                mergeProperties(attributes, {
                    ref: (element: HTMLElement) => onFlush(() => void setButton(element)),
                    "data-slot": "action-button",
                }),
                rest,
            )}
            {...(properties.href === undefined ? {} : { render: link })}
            data-action={properties.action.name}
            aria-label={properties["aria-label"] ?? (isAlone() ? title() : undefined)}
            isIconOnly={isAlone()}
            aria-pressed={pressed()}
            variant={own.isOn() === true ? "secondary" : (properties.variant ?? "default")}
            aria-keyshortcuts={
                keys() === undefined ? undefined : actions.keyboard().aria(keys() ?? "")
            }
            aria-disabled={isDisabled() ? "true" : undefined}
            loading={own.isRunning() || properties.loading === true}
            hidden={isPermitted() === false}
            xstyle={[
                isPermitted() === undefined && styles.unknown,
                isPermitted() === false && styles.refused,
                properties.xstyle,
            ]}
            onClick={run}
        >
            <Show when={icon()}>
                {(shown) => (
                    <IconFillContext value={() => own.isOn() === true}>
                        <Icon icon={shown()} />
                    </IconFillContext>
                )}
            </Show>
            <Show when={!isAlone()}>{contentOr(properties, () => title())}</Show>
        </Button>
    );

    // say its title and keys in a tooltip, where the button shows only its icon or has keys
    return (
        <Show when={isAlone() || keys() !== undefined} fallback={render({})}>
            <Tooltip>
                <TooltipTrigger render={render} />
                <TooltipContent>
                    {properties["aria-label"] ?? title()}
                    <Show when={keys()}>{(shortcut) => <KbdShortcut keys={shortcut()} />}</Show>
                </TooltipContent>
            </Tooltip>
        </Show>
    );
}

/** Render a quiet button per choice of an action's first input, such as each side to align to. */
export function ActionChoiceButtons(properties: {
    /** The action. */
    readonly action: Action;
}): JSX.Element {
    // read the input and its choices, which an action keeps
    const { action } = untrack(() => properties);
    const input = present(action.inputs[0], `the first input of action '${action.name}'`);
    if (input.type.kind !== "choice") {
        throw new TypeError(`input '${input.name}' of action '${action.name}' has no choices`);
    }
    const { choices } = input.type;

    return (
        <For each={choices}>
            {(choice) => (
                <ActionButton
                    action={action}
                    given={{ [input.name]: choice.value }}
                    {...(choice.icon === undefined ? {} : { icon: choice.icon })}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                />
            )}
        </For>
    );
}
