import { schema } from "@destack/schema";

/** What points at a scenario. */
export const Pointer = schema.enum(["mouse", "pen", "touch"]);
/** What points at a scenario. */
export type Pointer = schema.Infer<typeof Pointer>;

/** The way a person holds a device. */
export const Orientation = schema.enum(["portrait", "landscape"]);
/** The way a person holds a device. */
export type Orientation = schema.Infer<typeof Orientation>;

/** The pixels a screen is drawn in: one for each CSS pixel, or the device's own. */
export const Density = schema.enum(["css", "device"]);
/** The pixels a screen is drawn in: one for each CSS pixel, or the device's own. */
export type Density = schema.Infer<typeof Density>;

/** The CSS pixels a screen's notch, rounded corners and home indicator take at each edge. */
export interface SafeArea {
    /** The pixels at the top. */
    readonly top: number;
    /** The pixels at the right. */
    readonly right: number;
    /** The pixels at the bottom. */
    readonly bottom: number;
    /** The pixels at the left. */
    readonly left: number;
}

/** The screen a scenario shows on. */
export interface DeviceScreen {
    /** Its width in CSS pixels. */
    readonly width: number;
    /** Its height in CSS pixels. */
    readonly height: number;
    /** The pixels it is drawn in for each CSS pixel, along one side. */
    readonly density: number;
    /** What points at it. */
    readonly pointer: Pointer;
    /** The room its hardware takes at its edges. */
    readonly insets: SafeArea;
}

/** A screen without a notch or an indicator. */
const PLAIN: SafeArea = { top: 0, right: 0, bottom: 0, left: 0 };

/** The edges of a laptop, a desktop and a phone with a home button. */
const PLAIN_EDGES: Readonly<Record<Orientation, SafeArea>> = { portrait: PLAIN, landscape: PLAIN };

/** The edges of a phone, whose notch goes to the side with the phone. */
const PHONE_EDGES: Readonly<Record<Orientation, SafeArea>> = {
    portrait: { top: 59, right: 0, bottom: 34, left: 0 },
    landscape: { top: 0, right: 59, bottom: 21, left: 59 },
};

/** The status bar and home indicator of a tablet. */
const TABLET: SafeArea = { top: 24, right: 0, bottom: 20, left: 0 };

/** The edges of a tablet, the same each way. */
const TABLET_EDGES: Readonly<Record<Orientation, SafeArea>> = {
    portrait: TABLET,
    landscape: TABLET,
};

/** A device a scenario shows on, by its kind and size. */
export const Device = schema.enum([
    "phone-small",
    "phone",
    "phone-large",
    "foldable",
    "tablet-small",
    "tablet",
    "tablet-large",
    "laptop",
    "desktop",
    "desktop-large",
]);
/** A device a scenario shows on, by its kind and size. */
export type Device = schema.Infer<typeof Device>;

/** Each device's screen, a common one of its kind as a person first holds it. */
const DEVICES: Readonly<
    Record<
        Device,
        Omit<DeviceScreen, "insets"> & { readonly edges: Readonly<Record<Orientation, SafeArea>> }
    >
> = {
    "phone-small": { width: 375, height: 667, density: 2, pointer: "touch", edges: PLAIN_EDGES },
    phone: { width: 393, height: 852, density: 3, pointer: "touch", edges: PHONE_EDGES },
    "phone-large": { width: 440, height: 956, density: 3, pointer: "touch", edges: PHONE_EDGES },
    foldable: { width: 692, height: 791, density: 3, pointer: "touch", edges: TABLET_EDGES },
    "tablet-small": { width: 744, height: 1133, density: 2, pointer: "touch", edges: TABLET_EDGES },
    tablet: { width: 820, height: 1180, density: 2, pointer: "touch", edges: TABLET_EDGES },
    "tablet-large": {
        width: 1032,
        height: 1376,
        density: 2,
        pointer: "touch",
        edges: TABLET_EDGES,
    },
    laptop: { width: 1280, height: 800, density: 2, pointer: "mouse", edges: PLAIN_EDGES },
    desktop: { width: 1920, height: 1080, density: 1, pointer: "mouse", edges: PLAIN_EDGES },
    "desktop-large": {
        width: 2560,
        height: 1440,
        density: 2,
        pointer: "mouse",
        edges: PLAIN_EDGES,
    },
};

/** The screen a scenario shows on, by its globals. */
export const DeviceScreen = {
    /** Read the screen of a scenario's device, a laptop's when absent, under its own values. */
    of(globals: {
        readonly device?: Device;
        readonly orientation?: Orientation;
        readonly width?: number;
        readonly density?: Density;
        readonly pointer?: Pointer;
    }): DeviceScreen {
        // turn the device the way it is held
        const { width, height, density, pointer, edges } = DEVICES[globals.device ?? "laptop"];
        const own: Orientation = width > height ? "landscape" : "portrait";
        const orientation = globals.orientation ?? own;
        const [across, down] = orientation === own ? [width, height] : [height, width];

        return {
            width: globals.width ?? across,
            height: down,
            density: globals.density === "device" ? density : 1,
            pointer: globals.pointer ?? pointer,
            insets: edges[orientation],
        };
    },
};
