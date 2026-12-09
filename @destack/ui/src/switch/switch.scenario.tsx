import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Label } from "../label/index.ts";
import { Switch, SwitchThumb } from "./switch.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A switch that turns notifications on and off. */
export const switchNotifications = defineScenario({
    of: Switch,
    name: "notifications",
    description: t`A switch that turns notifications on and off.`,
    render: (properties) => (
        <Label>
            <Switch {...properties} /> Notifications
        </Label>
    ),
    when: [
        {
            set: {
                name: "notifications",
                defaultChecked: true,
            },
        },
    ],
});

/** A switch composed from its root and thumb parts. */
export const switchComposed = defineScenario({
    of: Switch,
    name: "composed",
    description: t`A switch composed from its root and thumb parts.`,
    render: (properties) => (
        <Label>
            <Switch {...properties}>
                <SwitchThumb />
            </Switch>{" "}
            Airplane mode
        </Label>
    ),
    when: [
        {
            set: {
                name: "airplane-mode",
            },
        },
    ],
});

/** The switch of the notifications example. */
const notifications = { role: "switch", name: "Notifications" };

/** Turn a switch off with Space and back on with a press. */
export const switchToggleWithSpaceAndPress = defineScenario({
    of: Switch,
    interaction: viewInteraction,
    name: "toggleWithSpaceAndPress",
    description: t`Turn a switch off with Space and back on with a press.`,
    from: switchNotifications,
    parameters: {},
    when: [
        { focus: notifications, then: [{ state: "checked", of: notifications, is: true }] },
        { press: " ", then: [{ state: "checked", of: notifications, is: false }] },
        { click: notifications, then: [{ state: "checked", of: notifications, is: true }] },
    ],
});
