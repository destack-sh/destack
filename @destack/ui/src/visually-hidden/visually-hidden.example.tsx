import trashIcon from "@destack/icon/phosphor/trash";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Icon } from "@destack/ui/icon";
import { Badge } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import { VisuallyHidden } from "./visually-hidden.tsx";

/** An icon button named by text only assistive technology reads. */
export const visuallyHiddenIconButton = defineScenario({
    of: VisuallyHidden,
    name: "iconButton",
    description: t`An icon button named by text only assistive technology reads.`,
    render: () => (
        <Button isIconOnly variant="outline">
            <Icon icon={trashIcon} />
            <VisuallyHidden>Delete note</VisuallyHidden>
        </Button>
    ),
});

/** An unread count whose unit only assistive technology reads. */
export const visuallyHiddenUnreadCount = defineScenario({
    of: VisuallyHidden,
    name: "unreadCount",
    description: t`An unread count whose unit only assistive technology reads.`,
    render: () => (
        <p>
            Inbox{" "}
            <Badge>
                4<VisuallyHidden> unread messages</VisuallyHidden>
            </Badge>
        </p>
    ),
});
