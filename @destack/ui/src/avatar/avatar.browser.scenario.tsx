import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Icon } from "../icon/index.ts";
import { Avatar, AvatarFallback } from "./avatar.tsx";

/** An animal in an avatar of each size. */
export const avatarGlyph = defineScenario({
    of: Avatar,
    interaction: viewInteraction,
    name: "glyph",
    render: () => (
        <>
            <Avatar size="sm" color="yellow">
                <AvatarFallback>
                    <Icon icon="sheep" />
                </AvatarFallback>
            </Avatar>
            <Avatar color="green">
                <AvatarFallback>
                    <Icon icon="tiger" />
                </AvatarFallback>
            </Avatar>
            <Avatar size="lg" shape="square" color="blue">
                <AvatarFallback>
                    <Icon icon="moose" />
                </AvatarFallback>
            </Avatar>
        </>
    ),
    then: [
        { style: "font-size", of: { css: "[data-size=sm] svg" }, is: "14.4px" },
        { style: "font-size", of: { css: "[data-size=default] svg" }, is: "19.2px" },
        { style: "font-size", of: { css: "[data-size=lg] svg" }, is: "24px" },
    ],
});
