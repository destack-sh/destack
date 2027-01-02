import { defineScenario, type PropertiesOf } from "@destack/scenario";
import type { JSX } from "@destack/view";
import { Icon } from "../icon/index.ts";
import {
    Avatar,
    AvatarBadge,
    AvatarFallback,
    AvatarGroup,
    AvatarGroupCount,
    AvatarImage,
} from "./avatar.tsx";
import { PICTURES } from "../example/picture.ts";

/** A person's picture. */
export const avatarDefault = defineScenario({
    of: Avatar,
    name: "default",
    render: renderAda,
});

/** A person without a picture, by their initials. */
export const avatarInitials = defineScenario({
    of: Avatar,
    name: "initials",
    render: (properties) => (
        <Avatar {...properties}>
            <AvatarFallback>KJ</AvatarFallback>
        </Avatar>
    ),
});

/** A space by its initial, square and in its color. */
export const avatarSquare = defineScenario({
    of: Avatar,
    name: "square",
    render: (properties) => (
        <Avatar {...properties}>
            <AvatarFallback>A</AvatarFallback>
        </Avatar>
    ),
    when: [{ set: { shape: "square", color: "orange" } }],
});

/** An agent by its icon in a robot's head, in its color. */
export const avatarBot = defineScenario({
    of: Avatar,
    name: "bot",
    render: (properties) => (
        <Avatar {...properties}>
            <AvatarFallback>
                <Icon icon="calculator" />
            </AvatarFallback>
        </Avatar>
    ),
    when: [{ set: { shape: "bot", color: "green" } }],
});

/** An agent's picture on the face of a robot's head. */
export const avatarBotPicture = defineScenario({
    of: Avatar,
    name: "bot-picture",
    render: renderAda,
    when: [{ set: { shape: "bot", color: "purple", size: "xl" } }],
});

/** A person's initials with a mark on their corner. */
export const avatarBadge = defineScenario({
    of: Avatar,
    name: "badge",
    render: (properties) => (
        <Avatar {...properties}>
            <AvatarFallback>AL</AvatarFallback>
            <AvatarBadge />
        </Avatar>
    ),
});

/** The people sharing a notebook. */
export const avatarGroupDefault = defineScenario({
    of: AvatarGroup,
    name: "default",
    render: renderSharing,
});

/** An agent between the people in a conversation. */
export const avatarGroupBot = defineScenario({
    of: AvatarGroup,
    name: "bot",
    render: (properties) => (
        <AvatarGroup aria-label="In this conversation" {...properties}>
            <Avatar>
                <AvatarImage src={PICTURES.ada} alt="Ada Lovelace" />
                <AvatarFallback>AL</AvatarFallback>
            </Avatar>
            <Avatar shape="bot" color="blue">
                <AvatarFallback>
                    <Icon icon="languages" />
                </AvatarFallback>
            </Avatar>
            <Avatar>
                <AvatarFallback>KJ</AvatarFallback>
            </Avatar>
        </AvatarGroup>
    ),
});

/** Render Ada's picture with her initials. */
function renderAda(properties: PropertiesOf<typeof Avatar>): JSX.Element {
    return (
        <Avatar {...properties}>
            <AvatarImage src={PICTURES.ada} alt="Ada Lovelace" />
            <AvatarFallback>AL</AvatarFallback>
        </Avatar>
    );
}

/** Render the people sharing a notebook. */
function renderSharing(properties: PropertiesOf<typeof AvatarGroup>): JSX.Element {
    return (
        <AvatarGroup aria-label="Shared with" {...properties}>
            <Avatar>
                <AvatarImage src={PICTURES.ada} alt="Ada Lovelace" />
                <AvatarFallback>AL</AvatarFallback>
            </Avatar>
            <Avatar>
                <AvatarImage src={PICTURES.grace} alt="Grace Hopper" />
                <AvatarFallback>GH</AvatarFallback>
            </Avatar>
            <Avatar>
                <AvatarFallback>KJ</AvatarFallback>
            </Avatar>
            <AvatarGroupCount>+4</AvatarGroupCount>
        </AvatarGroup>
    );
}
