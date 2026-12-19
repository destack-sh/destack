import { defineScenario } from "@destack/scenario";
import { Machine } from "../machine/machine.ts";
import { machineInteraction } from "./interaction.ts";
import { computers, home } from "./home.ts";

/** Enroll a computer in the owner's account. */
export const enroll = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "enroll",

    from: home,
    parameters: {},
    when: [{ open: "laptop", operation: "computer.enroll", times: 1 }],
});

/** Idle a settled home followed by three computers. */
export const idle = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "idle",

    from: computers,
    parameters: { minute: 60_000 },
    when: [
        { wait: "{minute}", times: 2 },
        {
            wait: "{minute}",
            operation: "machine.idle",
            times: 3,
            then: [{ spans: { host: "home" }, count: 0 }],
        },
    ],
});

/** Wake an idle home after half an hour. */
export const wake = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "wake",

    from: computers,
    parameters: { minute: 60_000, halfHour: 1_800_000 },
    when: [{ wait: "{minute}" }, { jump: "{halfHour}", operation: "machine.wake", times: 3 }],
});
