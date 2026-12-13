import { type Message, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    For,
    type JSX,
    Show,
    type SettingTarget,
    type SettingTargetKind,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";

/** The label of each place a setting's value applies. */
const TARGET_LABELS: Readonly<Record<SettingTargetKind, Message>> = {
    default: t.context("option")`Default`,
    everywhere: t.context("option")`Everywhere`,
    space: t.context("option")`This space`,
    app: t.context("option")`This app`,
    device: t.context("option")`This device`,
};

/** The menu's look. */
const styles = style.create({
    // start the trigger's label at the text beside it, past the ghost button's padding
    trigger: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
});

/** The properties of a menu of where a setting's value applies. */
export interface SettingTargetMenuProperties {
    /** Where the setting's value applies, and where a person may move it. */
    readonly target: SettingTarget;
}

/** Render a menu of where a setting's value applies, moving the value to one of several. */
export function SettingTargetMenu(properties: SettingTargetMenuProperties): JSX.Element {
    // move the value to the chosen target, one of the offered options
    const locale = useLocale();
    const choose = (value: string) => {
        const chosen = present(
            properties.target.options.find((each) => each === value),
            `the setting target '${value}'`,
        );
        properties.target.move(chosen).catch(reportError);
    };

    return (
        <Show when={properties.target.options.length > 1}>
            <DropdownMenu>
                {/* Current target */}
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button {...attributes} variant="ghost" size="sm" xstyle={styles.trigger} />
                    )}
                >
                    {locale().render(TARGET_LABELS[properties.target.current()])}
                    <Icon icon="chevron-down" />
                </DropdownMenuTrigger>

                {/* Targets to move to */}
                <DropdownMenuContent>
                    <DropdownMenuRadioGroup
                        value={properties.target.current()}
                        onValueChange={choose}
                    >
                        <For each={properties.target.options}>
                            {(option) => (
                                <DropdownMenuRadioItem value={option}>
                                    {locale().render(TARGET_LABELS[option])}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </Show>
    );
}
