import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Label } from "../label/index.ts";
import { Switch, SwitchThumb } from "./switch.tsx";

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
