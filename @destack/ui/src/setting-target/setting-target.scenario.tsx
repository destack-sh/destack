import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, type SettingTarget, type SettingTargetKind } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Field, FieldContent, FieldDescription, FieldLabel } from "../field/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { SettingTargetMenu } from "./setting-target.tsx";

/** A person's appearance applying everywhere, with the menu that moves it. */
export const settingTargetMenuDefault = defineScenario({
    of: SettingTargetMenu,
    name: "default",
    description: t`A person's appearance applying everywhere, with the menu that moves it.`,
    layout: "padded",
    render: () => <AppearanceRow />,
});

/** Move a person's appearance to this device. */
export const settingTargetMenuMove = defineScenario({
    of: SettingTargetMenu,
    interaction: viewInteraction,
    name: "move",
    description: t`Move a person's appearance to this device.`,
    from: settingTargetMenuDefault,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Everywhere" },
            then: [{ count: { role: "menuitemradio" }, is: 3 }],
        },
        {
            click: { role: "menuitemradio", name: "This device" },
            then: [{ count: { role: "button", name: "This device" }, is: 1 }],
        },
    ],
});

/** Render a person's appearance setting, moving its value between targets in memory. */
function AppearanceRow(): JSX.Element {
    // keep the target in memory, as a page's setting keeps it in its scope
    const [current, setCurrent] = createSignal<SettingTargetKind>("everywhere");
    const target: SettingTarget = {
        current,
        options: ["everywhere", "space", "device"],
        move: (next) => {
            setCurrent(next);

            return Promise.resolve();
        },
    };

    return (
        <Field orientation="horizontal">
            {/* Title, description and where it applies */}
            <FieldContent>
                <FieldLabel>Appearance</FieldLabel>
                <FieldDescription>
                    Use the system appearance or a light or dark one.
                </FieldDescription>
                <SettingTargetMenu target={target} />
            </FieldContent>

            {/* Appearance */}
            <ToggleGroup variant="outline" defaultValue="system">
                <ToggleGroupItem value="system">System</ToggleGroupItem>
                <ToggleGroupItem value="light">Light</ToggleGroupItem>
                <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
            </ToggleGroup>
        </Field>
    );
}
