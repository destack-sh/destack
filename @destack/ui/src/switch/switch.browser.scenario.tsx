import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Switch } from "./switch.tsx";
import { switchNotifications } from "./switch.example.tsx";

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
        { focus: notifications, then: [
                { state: "checked", of: notifications, is: true },
            ] },
        { press: " ", then: [
                { state: "checked", of: notifications, is: false },
            ] },
        { click: notifications, then: [
                { state: "checked", of: notifications, is: true },
            ] },
    ],
});
