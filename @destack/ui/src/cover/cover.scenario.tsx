import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, font, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import { DataList, DataListItem, DataListLabel, DataListValue } from "../data-list/index.ts";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../empty/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Icon } from "../icon/index.ts";
import { Cover, CoverCenter } from "./cover.tsx";

/** The styles of the welcome screen's text and actions. */
const styles = style.create({
    brand: {
        margin: 0,
        padding: space[5],
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    title: {
        margin: 0,
        textAlign: "center",
    },
    actions: {
        display: "flex",
        justifyContent: "center",
        padding: space[6],
    },
    details: {
        textAlign: "start",
    },
    code: {
        fontFamily: font.code,
    },
});

/** A welcome screen with its heading centered and its actions at the bottom. */
export const coverWelcome = defineScenario({
    of: Cover,
    name: "welcome",
    layout: "fullscreen",
    render: (properties) => (
        <Cover {...properties}>
            <p {...style.attrs(text.sm, styles.brand)}>Destack</p>
            <CoverCenter
                render={(attributes) => <h1 {...attributes} />}
                xstyle={[text["4xl"], styles.title]}
            >
                Take back your software
            </CoverCenter>
            <div {...style.attrs(styles.actions)}>
                <Button size="lg">Get started</Button>
            </div>
        </Cover>
    ),
    when: [
        {
            set: {
                minHeight: "32rem",
            },
        },
    ],
});

/** A page that was not found, with the way back home. */
export const coverNotFound = defineScenario({
    of: Cover,
    name: "notFound",
    layout: "fullscreen",
    render: (properties) => (
        <Cover {...properties}>
            <CoverCenter>
                <Empty status="complete">
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="compass" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>Page not found</EmptyTitle>
                        <EmptyDescription>
                            Its owner moved or deleted it, or the link has a typo.
                        </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                        <Button variant="outline">
                            <Icon icon="house" />
                            Go home
                        </Button>
                    </EmptyContent>
                </Empty>
            </CoverCenter>
        </Cover>
    ),
    when: [
        {
            set: {
                minHeight: "28rem",
            },
        },
    ],
});

/** A page the person may not open, with a way to sign in as someone else. */
export const coverForbidden = defineScenario({
    of: Cover,
    name: "forbidden",
    layout: "fullscreen",
    render: (properties) => (
        <Cover {...properties}>
            <CoverCenter>
                <Empty status="complete">
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="lock" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>You can't view this</EmptyTitle>
                        <EmptyDescription>
                            Ask its owner for access, or sign in with another account.
                        </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                        <Cluster justify="center">
                            <Button>Sign in</Button>
                            <Button variant="outline">Go home</Button>
                        </Cluster>
                    </EmptyContent>
                </Empty>
            </CoverCenter>
        </Cover>
    ),
    when: [
        {
            set: {
                minHeight: "28rem",
            },
        },
    ],
});

/** A page that failed, with its code and request id to report and a way to try again. */
export const coverError = defineScenario({
    of: Cover,
    name: "error",
    layout: "fullscreen",
    render: (properties) => (
        <Cover {...properties}>
            <CoverCenter>
                <Empty status="complete">
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="life-buoy" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>Something went wrong</EmptyTitle>
                        <EmptyDescription>
                            The page failed to load. Try again, or send these details to support.
                        </EmptyDescription>
                    </EmptyHeader>
                    <DataList xstyle={styles.details}>
                        <DataListItem>
                            <DataListLabel>Code</DataListLabel>
                            <DataListValue xstyle={styles.code}>500</DataListValue>
                        </DataListItem>
                        <DataListItem>
                            <DataListLabel>Request</DataListLabel>
                            <DataListValue xstyle={styles.code}>req_7f3a9c2e41b8</DataListValue>
                        </DataListItem>
                    </DataList>
                    <EmptyContent>
                        <Cluster justify="center">
                            <Button>
                                <Icon icon="rotate-cw" />
                                Try again
                            </Button>
                            <Button variant="outline">Go home</Button>
                        </Cluster>
                    </EmptyContent>
                </Empty>
            </CoverCenter>
        </Cover>
    ),
    when: [
        {
            set: {
                minHeight: "32rem",
            },
        },
    ],
});

/** A page that cannot load while the device is offline, retrying once it reconnects. */
export const coverOffline = defineScenario({
    of: Cover,
    name: "offline",
    layout: "fullscreen",
    render: (properties) => (
        <Cover {...properties}>
            <CoverCenter>
                <Empty status="complete">
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="satellite-dish" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>You're offline</EmptyTitle>
                        <EmptyDescription>
                            This page loads again once your connection is back.
                        </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                        <Button variant="outline">
                            <Icon icon="rotate-cw" />
                            Try now
                        </Button>
                    </EmptyContent>
                </Empty>
            </CoverCenter>
        </Cover>
    ),
    when: [
        {
            set: {
                minHeight: "28rem",
            },
        },
    ],
});
