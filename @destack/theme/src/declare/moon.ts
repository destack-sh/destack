import { DESTACK_FONTS, DESTACK_TEXT, destackTheme } from "./destack.ts";
import { defineTheme } from "./theme.ts";

/** Enceladus: Saturn's bright ice moon, in Primer's white and near-black with its blue. */
export const enceladusTheme = defineTheme({
    name: "enceladus",
    base: "#8c959f",
    accent: "blue",
    hues: {
        brown: "#856d4c",
        red: "#cf222e",
        orange: "#bc4c00",
        yellow: "#9a6700",
        green: "#1a7f37",
        cyan: "#1b7c83",
        blue: "#0969da",
        purple: "#8250df",
        pink: "#bf3989",
    },
    ground: {
        light: { background: "#ffffff", foreground: "#1f2328", muted: "#eff0f0" },
        dark: { background: "#0d1117", foreground: "#e6edf3", muted: "#21252b" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Umbriel: Uranus's dark moon, in near-black and near-white with blue. */
export const umbrielTheme = defineTheme({
    name: "umbriel",
    base: "#8a8a8a",
    accent: "blue",
    hues: {
        brown: "#b07a4f",
        red: "#e5484d",
        orange: "#f76b15",
        yellow: "#f1a10d",
        green: "#63c174",
        cyan: "#0ac5b3",
        blue: "#52a9ff",
        purple: "#bf7af0",
        pink: "#e93d82",
    },
    ground: {
        light: { background: "#fbfbfa", foreground: "#24292f", muted: "#ececec" },
        dark: { background: "#0d0d0d", foreground: "#ededed", muted: "#181818" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Triton: Neptune's pink ice moon, in a calm aubergine and a warm blush with orange. */
export const tritonTheme = defineTheme({
    name: "triton",
    base: "#a18993",
    accent: "#e95420",
    hues: {
        brown: "#8f5902",
        red: "#cc0000",
        orange: "#f57900",
        yellow: "#c4a000",
        green: "#4e9a06",
        cyan: "#06989a",
        blue: "#3465a4",
        purple: "#75507b",
        pink: "#c2527e",
    },
    ground: {
        light: { background: "#fdf0ed", foreground: "#16161d", muted: "#ede1de" },
        dark: { background: "#2e1625", foreground: "#eeeeec", muted: "#3b2231" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
    // draw every icon in light strokes, beside the light ground
    components: [{ package: "@destack/ui", name: "icon", values: { weight: "light" } }],
});

/** Io: Jupiter's volcanic moon, in a dusk peach and a night of embers with teal shadows. */
export const ioTheme = defineTheme({
    name: "io",
    base: "#9a8478",
    accent: "orange",
    hues: {
        brown: "#8a5a3a",
        red: "#b0203f",
        orange: "#d9481f",
        yellow: "#b8860b",
        green: "#4f7a3a",
        cyan: "#1f7c7a",
        blue: "#2f6690",
        purple: "#7d4a7a",
        pink: "#b8476a",
    },
    ground: {
        light: { background: "#fbeee2", foreground: "#2b1610", muted: "#f2e2d4" },
        dark: { background: "#1f120e", foreground: "#f6e2cc", muted: "#301c15" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Iapetus: Saturn's moon of one bright and one dark half, in parchment and coffee. */
export const iapetusTheme = defineTheme({
    name: "iapetus",
    base: "#9c9282",
    accent: "brown",
    hues: {
        brown: "#8a5a2b",
        red: "#912918",
        orange: "#c2601f",
        yellow: "#c9a227",
        green: "#2d7341",
        cyan: "#006e81",
        blue: "#2e5fb0",
        purple: "#87418e",
        pink: "#b8487a",
    },
    ground: {
        light: { background: "#f9efda", foreground: "#352516", muted: "#ebe1cc" },
        dark: { background: "#2a2116", foreground: "#efe5d0", muted: "#3c3327" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Pandora: Saturn's shepherd moon of its F ring, in canopy greens. */
export const pandoraTheme = defineTheme({
    name: "pandora",
    base: "#8a958b",
    accent: "green",
    hues: {
        brown: "#7a5534",
        red: "#860c2c",
        orange: "#bf5a1f",
        yellow: "#b59a1c",
        green: "#337545",
        cyan: "#007184",
        blue: "#046aa7",
        purple: "#864c82",
        pink: "#b04a78",
    },
    ground: {
        light: { background: "#f1f9ef", foreground: "#1e3323", muted: "#e2ebe1" },
        dark: { background: "#0c1b10", foreground: "#d8e3d6", muted: "#1e2d22" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Miranda: Uranus's patchwork moon, in mint and cream, deep teal by night, with candy accents. */
export const mirandaTheme = defineTheme({
    name: "miranda",
    base: "#7f9a96",
    accent: "pink",
    hues: {
        brown: "#9a6b4f",
        red: "#e0445a",
        orange: "#f27a3d",
        yellow: "#f5b700",
        green: "#2fa36b",
        cyan: "#2bb3c0",
        blue: "#3a7bd5",
        purple: "#8a5cd6",
        pink: "#e8457a",
    },
    ground: {
        light: { background: "#f2faf5", foreground: "#15323a", muted: "#e2f2e8" },
        dark: { background: "#0e2a2e", foreground: "#e6f6ee", muted: "#1a3d42" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Titan: Saturn's hazy moon of methane seas, in a warm cream and deep teal. */
export const titanTheme = defineTheme({
    name: "titan",
    base: "#839496",
    accent: "cyan",
    hues: {
        brown: "#8a6a3f",
        red: "#dc322f",
        orange: "#cb4b16",
        yellow: "#b58900",
        green: "#859900",
        cyan: "#2aa198",
        blue: "#268bd2",
        purple: "#6c71c4",
        pink: "#d33682",
    },
    ground: {
        light: { background: "#fdf6e3", foreground: "#4f6369", muted: "#f1ecda" },
        dark: { background: "#002b36", foreground: "#eee8d5", muted: "#153c44" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Europa: Jupiter's ice moon over an ocean, in snow, slate and aurora. */
export const europaTheme = defineTheme({
    name: "europa",
    base: "#4c566a",
    accent: "#88c0d0",
    hues: {
        brown: "#9c7355",
        red: "#bf616a",
        orange: "#d08770",
        yellow: "#ebcb8b",
        green: "#a3be8c",
        cyan: "#8fbcbb",
        blue: "#5e81ac",
        purple: "#b48ead",
        pink: "#c9829b",
    },
    ground: {
        light: { background: "#e5e9f0", foreground: "#414858", muted: "#dadee5" },
        dark: { background: "#2e3440", foreground: "#eceff4", muted: "#3d434f" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Charon: Pluto's moon named for the ferryman of the dead, in violet night and pale lavender. */
export const charonTheme = defineTheme({
    name: "charon",
    base: "#6272a4",
    accent: "purple",
    hues: {
        gray: "#82858f",
        brown: "#8f7560",
        red: "#ff5555",
        orange: "#ffb86c",
        yellow: "#f1fa8c",
        green: "#50fa7b",
        cyan: "#8be9fd",
        blue: "#6f9cff",
        purple: "#bd93f9",
        pink: "#ff79c6",
    },
    ground: {
        light: { background: "#fffbeb", foreground: "#1f1f1f", muted: "#efecdd" },
        dark: { background: "#282a36", foreground: "#f8f8f2", muted: "#3b3d47" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Ariel: Uranus's moon named for an airy spirit, in a milky latte and a dark mocha. */
export const arielTheme = defineTheme({
    name: "ariel",
    base: "#7f849c",
    accent: "purple",
    hues: {
        brown: "#a6694a",
        red: "#d20f39",
        orange: "#fe640b",
        yellow: "#df8e1d",
        green: "#40a02b",
        cyan: "#179299",
        blue: "#1e66f5",
        purple: "#8839ef",
        pink: "#ea76cb",
    },
    ground: {
        light: { background: "#eff1f5", foreground: "#4c4f69", muted: "#e4e6eb" },
        dark: { background: "#1e1e2e", foreground: "#d7def6", muted: "#2e2f40" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
});

/** Destack's themes: the brand, the neutrals, then the others around the hues of their nights. */
export const THEMES = [
    destackTheme,
    enceladusTheme,
    umbrielTheme,
    tritonTheme,
    ioTheme,
    iapetusTheme,
    pandoraTheme,
    mirandaTheme,
    titanTheme,
    europaTheme,
    charonTheme,
    arielTheme,
] as const;
