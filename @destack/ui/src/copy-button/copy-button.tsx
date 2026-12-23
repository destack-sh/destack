import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, font, radius, space, swatch, text } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { createMemo, createSignal, type JSX, Loading, omit, Show, useLocale } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Timeout } from "@destack/view/primitives/timer";
import { Button, type ButtonProperties } from "../button/index.ts";
import { useToastShow } from "../toast/index.ts";
import type { RenderAttributes } from "../render/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";

/** How long the button tells what came of a press, long enough to read it. */
const TOLD_MILLISECONDS = 3000;

/** The styles of what came of a press. */
const styles = style.create({
    line: {
        display: "flex",
        flexGrow: 1,
        minInlineSize: 0,
        alignItems: "center",
        gap: space[2],
        paddingInlineStart: space[3],
        borderRadius: radius[2],
        backgroundColor: color.muted,
    },
    command: {
        flexGrow: 1,
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "pre",
        fontFamily: font.code,
        fontSize: text.xsFontSize,
        color: color.mutedForeground,
    },
    copied: { color: swatch.successText },
    refused: { color: swatch.destructiveText },
});

/** The properties of a button that copies, with the button's own. */
export interface CopyButtonProperties extends Omit<ButtonProperties, "onClick" | "value"> {
    /** The text it copies, or how to read it once pressed. */
    readonly value: string | (() => PromiseLike<string>);
    /** What it copies, such as a link, shown as a tooltip and told to assistive technology. */
    readonly label?: string;
    /** The icon it shows until pressed, a copy icon by default. */
    readonly icon?: IconName;
}

/** What came of a press: nothing yet, the text was copied, or the browser refused. */
type Outcome = "none" | "copied" | "refused";

/** Render a button that copies text and says so for a while. */
export function CopyButton(properties: CopyButtonProperties): JSX.Element {
    // say what came of a press for a while, again from the start at each press
    const locale = useLocale();
    const timeout = new Timeout();
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
    const [outcome, setOutcome] = createSignal<Outcome>("none", { ownedWrite: true });
    const rest = omit(properties, "value", "label", "icon", "children", "variant", "size");
    const tell = (next: Outcome): void => {
        setOutcome(next);
        timeout.set(() => setOutcome("none"), TOLD_MILLISECONDS);
    };
    const copy = (): void => {
        const { value } = properties;
        void writeClipboard(typeof value === "string" ? value : value()).then(
            () => tell("copied"),
            () => tell("refused"),
        );
    };

    // label a lone icon without building the children
    const isAlone = !("children" in properties);
    const label = (): string => properties.label ?? locale().render(t.context("action")`Copy`);
    const told = (): string =>
        outcome() === "none"
            ? ""
            : locale().render(
                  outcome() === "copied"
                      ? t.context("option")`Copied`
                      : t.context("option")`Not copied`,
              );
    const button = (attributes: RenderAttributes): JSX.Element => (
        <Button
            {...attributes}
            data-slot="copy-button"
            data-outcome={outcome()}
            aria-label={isAlone ? label() : undefined}
            {...rest}
            variant={properties.variant ?? "ghost"}
            size={properties.size ?? "default"}
            isIconOnly={isAlone}
            onClick={copy}
        >
            <Show when={outcome() !== "none"} fallback={<Icon icon={properties.icon ?? "copy"} />}>
                <Icon
                    icon={outcome() === "copied" ? "check" : "triangle-exclamation-point"}
                    xstyle={outcome() === "copied" ? styles.copied : styles.refused}
                />
            </Show>
            {properties.children}
        </Button>
    );

    return (
        <>
            <Show when={isAlone} fallback={button({})}>
                <Tooltip open={isOpen() || outcome() !== "none"} onOpenChange={setOpen}>
                    <TooltipTrigger render={(attributes) => button(attributes)} />
                    <TooltipContent>{told() === "" ? label() : told()}</TooltipContent>
                </Tooltip>
            </Show>
            <span role="status" {...style.attrs(visuallyHiddenStyle())}>
                {told()}
            </span>
        </>
    );
}

/** The properties of a command shown to copy. */
export interface CommandLineProperties {
    /** Write the command, at once or once read, again as what it reads changes. */
    readonly value: () => string | PromiseLike<string>;
}

/** Render the command a form or a list writes, with a button copying it, once written. */
export function CommandLine(properties: CommandLineProperties): JSX.Element {
    // write the command, again as what it reads changes
    const locale = useLocale();
    const command = createMemo(() => properties.value());

    return (
        <Loading fallback={null}>
            <div data-slot="command-line" {...style.attrs(styles.line)}>
                <code title={command()} {...style.attrs(styles.command)}>
                    {command()}
                </code>
                <CopyButton
                    variant="ghost"
                    size="sm"
                    icon="terminal"
                    value={command()}
                    label={locale().render(t.context("action")`Copy command`)}
                />
            </div>
        </Loading>
    );
}

/** Copy a command, telling the person the command copied. */
export type CommandCopy = (command: PromiseLike<string>) => void;

/** Read how to copy a command where nothing shows it, telling it in a toast once copied. */
export function useCommandCopy(): CommandCopy {
    const locale = useLocale();
    const show = useToastShow();

    return (command) => {
        // write the command, then show it in the place of the last one copied
        void writeClipboard(command).then(async () => {
            show({
                id: "command",
                type: "default",
                title: locale().render(t.context("title")`Copied command`),
                description: await command,
                button: null,
            });
        }, reportError);
    };
}
