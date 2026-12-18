import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import { Banner, BannerAction, BannerDescription, BannerTitle } from "./banner.tsx";

/** A page in the trash, which a person may restore. */
export const bannerTrash = defineScenario({
    of: Banner,
    name: "trash",
    render: (properties) => (
        <Banner {...properties}>
            <Icon icon="trash" />
            <BannerTitle>This page is in the trash</BannerTitle>
            <BannerAction>
                <Button variant="outline" size="sm">
                    Restore
                </Button>
            </BannerAction>
        </Banner>
    ),
    when: [{ set: { variant: "destructive" } }],
});

/** The trash's note on when it deletes pages for good. */
export const bannerNotice = defineScenario({
    of: Banner,
    name: "notice",
    render: (properties) => (
        <Banner {...properties}>
            <Icon icon="trash" />
            <BannerDescription>
                Pages in the trash are deleted forever after 30 days.
            </BannerDescription>
        </Banner>
    ),
    when: [{ set: { variant: "default" } }],
});
