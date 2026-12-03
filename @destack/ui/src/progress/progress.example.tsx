import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    Progress,
    ProgressCircle,
    ProgressIndicator,
    ProgressLabel,
    ProgressTrack,
    ProgressValue,
} from "./progress.tsx";

/** The styles of the examples: a circle at an icon's size. */
const styles = style.create({
    circle: {
        display: "block",
        width: space[4],
        height: space[4],
    },
});

/** An upload two thirds of the way through. */
export const progressUpload = defineScenario({
    of: Progress,
    name: "upload",
    description: t`An upload two thirds of the way through.`,
    render: (properties) => <Progress {...properties} />,
    when: [
        {
            set: {
                value: 66,
                max: 100,
                "aria-label": "Upload",
            },
        },
    ],
});

/** A sync of unknown length, its indicator sweeping across the bar. */
export const progressSync = defineScenario({
    of: Progress,
    name: "sync",
    description: t`A sync of unknown length, its indicator sweeping across the bar.`,
    render: (properties) => (
        <Progress {...properties}>
            <ProgressTrack>
                <ProgressIndicator />
            </ProgressTrack>
        </Progress>
    ),
    when: [
        {
            set: {
                "aria-label": "Sync",
            },
        },
    ],
});

/** An upload that finished. */
export const progressUploadComplete = defineScenario({
    of: Progress,
    name: "uploadComplete",
    description: t`An upload that finished.`,
    render: (properties) => <Progress {...properties} />,
    when: [
        {
            set: {
                value: 100,
                max: 100,
                "aria-label": "Upload",
            },
        },
    ],
});

/** An import counted in rows, with its label and its value above the bar. */
export const progressImport = defineScenario({
    of: ProgressValue,
    name: "import",
    description: t`An import counted in rows, with its label and its value above the bar.`,
    layout: "padded",
    render: () => (
        <Progress value={1840} max={5200} format={{}}>
            <ProgressLabel>Importing contacts</ProgressLabel>
            <ProgressValue>{(written) => `${written ?? ""} of 5,200`}</ProgressValue>
            <ProgressTrack />
        </Progress>
    ),
});

/** A project three quarters done, as a circle beside its name. */
export const progressCircle = defineScenario({
    of: ProgressCircle,
    name: "circle",
    description: t`A project three quarters done, as a circle beside its name.`,
    layout: "padded",
    render: () => (
        <Progress value={3} max={4} aria-label="Launch" xstyle={styles.circle}>
            <ProgressCircle />
        </Progress>
    ),
});
