import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { createSignal, Show } from "@destack/view";
import { Button } from "../button/index.ts";
import { Alert, AlertAction, AlertClose, AlertDescription, AlertTitle } from "./alert.tsx";

/** A failed sync with what to do about it. */
export const alertSyncFailure = defineScenario({
    of: Alert,
    name: "syncFailure",
    render: (properties) => (
        <Alert {...properties}>
            <Icon icon="circle-exclamation-point" />
            <AlertTitle>Sync paused</AlertTitle>
            <AlertDescription>
                Your notebooks are over the storage limit. Free up space or upgrade to keep syncing.
            </AlertDescription>
        </Alert>
    ),
    when: [
        {
            set: {
                variant: "destructive",
            },
        },
    ],
});

/** The same notice at its default look. */
export const alertSyncNotice = defineScenario({
    of: Alert,
    name: "syncNotice",
    render: (properties) => (
        <Alert {...properties}>
            <Icon icon="circle-exclamation-point" />
            <AlertTitle>Sync paused</AlertTitle>
            <AlertDescription>
                Your notebooks are over the storage limit. Free up space or upgrade to keep syncing.
            </AlertDescription>
        </Alert>
    ),
    when: [
        {
            set: {
                variant: "default",
            },
        },
    ],
});

/** A failed call with a retry, which a person may dismiss. */
export const alertRetry = defineScenario({
    of: Alert,
    name: "retry",
    render: (properties) => {
        const [isShown, setShown] = createSignal(true);

        return (
            <Show when={isShown()}>
                <Alert {...properties}>
                    <Icon icon="circle-exclamation-point" />
                    <AlertTitle>Couldn't save the note</AlertTitle>
                    <AlertDescription>
                        The server refused the change. Your text is safe.
                    </AlertDescription>
                    <AlertAction>
                        <Button size="sm" variant="outline">
                            Retry
                        </Button>
                    </AlertAction>
                    <AlertClose onClick={() => setShown(false)} />
                </Alert>
            </Show>
        );
    },
    when: [
        {
            set: {
                variant: "destructive",
            },
        },
    ],
});
