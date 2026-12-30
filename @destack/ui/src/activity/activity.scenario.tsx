import { defineScenario } from "@destack/scenario";
import { useEnvironment } from "@destack/view";
import { Avatar, AvatarFallback, AvatarImage } from "../avatar/index.ts";
import { Badge } from "../badge/index.ts";
import { PICTURES } from "../example/picture.ts";
import { Icon } from "../icon/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import {
    Activity,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityCard,
    ActivityItem,
    ActivityLine,
    ActivityText,
    ActivityTime,
    ActivityWords,
} from "./activity.tsx";

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** What happened to a task, from its first owner to its end. */
export const activityTask = defineScenario({
    of: Activity,
    name: "task",
    layout: "padded",
    render: () => {
        const { clock } = useEnvironment();

        return (
            <Activity aria-label="Activity">
                <ActivityItem condensed>
                    <ActivityBadge>
                        <Icon icon="user-plus" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <ActivityWords>
                                <ActivityActor>Ada</ActivityActor>
                                <span>gave the task to Grace</span>
                            </ActivityWords>
                            <ActivityTime>
                                <RelativeTime value={clock.now() - 50 * HOUR} />
                            </ActivityTime>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
                <ActivityItem condensed>
                    <ActivityBadge>
                        <Icon icon="tag" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <ActivityWords>
                                <ActivityActor>Grace</ActivityActor>
                                <span>added</span>
                                <Badge variant="soft" color="blue">
                                    Launch
                                </Badge>
                            </ActivityWords>
                            <ActivityTime>
                                <RelativeTime value={clock.now() - 26 * HOUR} />
                            </ActivityTime>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
                <ActivityItem>
                    <ActivityBadge>
                        <Avatar size="sm">
                            <AvatarImage src={PICTURES.grace} alt="" />
                            <AvatarFallback>GH</AvatarFallback>
                        </Avatar>
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityCard>
                            <ActivityLine>
                                <ActivityWords>
                                    <ActivityActor>Grace</ActivityActor>
                                </ActivityWords>
                                <ActivityTime>
                                    <RelativeTime value={clock.now() - 3 * HOUR} />
                                </ActivityTime>
                            </ActivityLine>
                            <ActivityText>
                                The prices are in. I left the annual plan out until we know what it
                                costs us.
                            </ActivityText>
                        </ActivityCard>
                    </ActivityBody>
                </ActivityItem>
                <ActivityItem condensed>
                    <ActivityBadge color="green">
                        <Icon icon="circle-check" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <ActivityWords>
                                <ActivityActor>Grace</ActivityActor>
                                <span>finished the task</span>
                            </ActivityWords>
                            <ActivityTime>
                                <RelativeTime value={clock.now() - HOUR} />
                            </ActivityTime>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
            </Activity>
        );
    },
});

/** Ada handing a task to Grace, a small change in the activity. */
export const activityItemHandover = defineScenario({
    of: ActivityItem,
    name: "handover",
    layout: "padded",
    render: (properties) => {
        const { clock } = useEnvironment();

        return (
            <Activity aria-label="Activity">
                <ActivityItem {...properties}>
                    <ActivityBadge>
                        <Icon icon="user-plus" />
                    </ActivityBadge>
                    <ActivityBody>
                        <span>
                            Ada gave the task to Grace ·{" "}
                            <RelativeTime value={clock.now() - 50 * HOUR} />
                        </span>
                    </ActivityBody>
                </ActivityItem>
            </Activity>
        );
    },
    when: [
        {
            set: {
                condensed: true,
            },
        },
    ],
});
