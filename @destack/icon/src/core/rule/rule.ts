import { Figure, Path, Region, type Point, type Shape } from "../../path/path.ts";

/** The scale of a mark inside a frame or a container. */
const FRAME_SCALE = 0.55;

/** The scale of a mark in a corner and inside a small container. */
const CORNER_SCALE = 0.45;

/** The corner a mark sits in, and the radius it clears around itself. */
const CORNER: { readonly center: Point; readonly clear: number } = {
    center: [17.75, 17.75],
    clear: 5,
};

/** The shortest piece a cut around a mark leaves: shorter ones read as stray stubs. */
const ISLAND = 4;

/** The dot of a `-dot` icon: its center, its radius and the radius it clears. */
const DOT: { readonly center: Point; readonly radius: number; readonly clear: number } = {
    center: [18, 6],
    radius: 3,
    clear: 4.75,
};

/** The direction of an `-off` icon's slash. */
type Slash = "falling" | "rising";

/** The ends of each `-off` slash. */
const SLASHES: Readonly<Record<Slash, { readonly from: Point; readonly to: Point }>> = {
    falling: { from: [3, 3], to: [21, 21] },
    rising: { from: [21, 3], to: [3, 21] },
};

/** The half width of the band an `-off` slash clears. */
const SLASH_CLEAR = 2.5;

/** The widest solid that stays a point inside a frame, such as a divide sign's dots. */
const POINT_EXTENT = 3;

/** The radius of a solid point inside a frame. */
const POINT_RADIUS = 1.1;

/** The marks drawn for small placements, read before any icon of the same name. */
const MARKS: Readonly<Record<string, string>> = {
    cog: '<path d="M10.70 7.69L10.70 5.40L13.30 5.40L13.30 7.69A4.5 4.5 0 0 1 15.08 8.72L17.07 7.57L18.37 9.83L16.38 10.97A4.5 4.5 0 0 1 16.38 13.03L18.37 14.17L17.07 16.43L15.08 15.28A4.5 4.5 0 0 1 13.30 16.31L13.30 18.60L10.70 18.60L10.70 16.31A4.5 4.5 0 0 1 8.92 15.28L6.93 16.43L5.63 14.17L7.62 13.03A4.5 4.5 0 0 1 7.62 10.97L5.63 9.83L6.93 7.57L8.92 8.72A4.5 4.5 0 0 1 10.70 7.69Z"/><path d="M13.9 12a1.9 1.9 0 1 1 -3.8 0a1.9 1.9 0 1 1 3.8 0Z"/>',
    "exclamation-point":
        '<path d="M12 3.5v11"/><path d="M13.1 18.5a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
    diagonal: '<path d="M17 7 7 17"/>',
    "question-mark":
        '<path d="M8.5 8.5a3.5 3.5 0 1 1 4.9 3.2c-.85.4-1.4 1.25-1.4 2.2v.85"/><path d="M13.1 18.5a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
    info: '<path d="M12 9.5v11"/><path d="M13.1 5.5a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
};

/** The containers and frames a mark sits in: its center, scale, and the radius it clears. */
const CONTAINERS: Readonly<
    Record<string, { readonly center: Point; readonly scale: number; readonly clear: number }>
> = {
    receipt: { center: [12, 11.25], scale: FRAME_SCALE, clear: 5.5 },
    "map-pin": { center: [12, 10], scale: CORNER_SCALE, clear: 3.75 },
    scan: { center: [12, 12], scale: FRAME_SCALE, clear: 0 },
    "circle-dashed": { center: [12, 12], scale: FRAME_SCALE, clear: 0 },
    triangle: { center: [12, 14], scale: FRAME_SCALE, clear: 0 },
    archive: { center: [12, 16.25], scale: CORNER_SCALE, clear: 0 },
    battery: { center: [11, 12], scale: CORNER_SCALE, clear: 0 },
    book: { center: [13, 10.5], scale: FRAME_SCALE, clear: 0 },
    calendar: { center: [12, 15.25], scale: CORNER_SCALE, clear: 0 },
    clipboard: { center: [12, 14], scale: FRAME_SCALE, clear: 0 },
    copy: { center: [15, 15], scale: FRAME_SCALE, clear: 0 },
    diamond: { center: [12, 12], scale: CORNER_SCALE, clear: 0 },
    file: { center: [12, 14], scale: FRAME_SCALE, clear: 0 },
    folder: { center: [12, 13.75], scale: FRAME_SCALE, clear: 0 },
    "message-circle": { center: [12, 10.75], scale: FRAME_SCALE, clear: 0 },
    "message-circle-dashed": { center: [12, 10.75], scale: FRAME_SCALE, clear: 0 },
    "message-square": { center: [12, 10.25], scale: FRAME_SCALE, clear: 0 },
    monitor: { center: [12, 10], scale: FRAME_SCALE, clear: 0 },
    search: { center: [10.5, 10.5], scale: CORNER_SCALE, clear: 0 },
    shield: { center: [12, 11.5], scale: FRAME_SCALE, clear: 0 },
    "shopping-cart": { center: [13.25, 11], scale: CORNER_SCALE, clear: 0 },
    "square-dashed": { center: [12, 12], scale: FRAME_SCALE, clear: 0 },
    "sticky-note": { center: [10.25, 10.25], scale: CORNER_SCALE, clear: 0 },
};

/** The icons drawn as another icon under a transform: mirrors, turns and transposes. */
const TURNS: readonly (readonly [name: string, readonly [base: string, transform: string]])[] = [
    ["arrow-big-down-dash", ["arrow-big-up-dash", "matrix(1 0 0 -1 0 24)"]],
    ["arrow-big-left-dash", ["arrow-big-up-dash", "rotate(270 12 12)"]],
    ["arrow-big-right-dash", ["arrow-big-up-dash", "rotate(90 12 12)"]],
    ["arrow-up-from-line", ["arrow-down-from-line", "matrix(1 0 0 -1 0 24)"]],
    ["arrow-right-from-line", ["arrow-down-from-line", "rotate(270 12 12)"]],
    ["arrow-left-from-line", ["arrow-down-from-line", "rotate(90 12 12)"]],
    ["iteration-ccw", ["iteration-cw", "matrix(-1 0 0 1 24 0)"]],
    ["gap-horizontal", ["gap-vertical", "matrix(0 1 1 0 0 0)"]],
    ["separator-vertical", ["separator-horizontal", "matrix(0 1 1 0 0 0)"]],
    ["stretch-vertical", ["stretch-horizontal", "matrix(0 1 1 0 0 0)"]],
    ["square-arrow-up-left-exit", ["external-link", "matrix(-1 0 0 1 24 0)"]],
    ["chevrons-right-left-offset", ["chevrons-down-up-offset", "rotate(-90 12 12)"]],
    ["rotate-cw-square", ["rotate-ccw-square", "matrix(-1 0 0 1 24 0)"]],
    ["grid-lines-vertical", ["grid-lines-horizontal", "rotate(90 12 12)"]],
    ["square-axis-dashed-vertical", ["square-axis-dashed-horizontal", "rotate(90 12 12)"]],
    ["square-arrow-left-exit", ["square-arrow-right-exit", "matrix(-1 0 0 1 24 0)"]],
    ["square-arrow-up-exit", ["square-arrow-right-exit", "rotate(-90 12 12)"]],
    ["square-arrow-down-exit", ["square-arrow-right-exit", "rotate(90 12 12)"]],
    ["square-arrow-left-enter", ["square-arrow-right-enter", "matrix(-1 0 0 1 24 0)"]],
    ["square-arrow-up-enter", ["square-arrow-right-enter", "rotate(-90 12 12)"]],
    ["square-arrow-down-enter", ["square-arrow-right-enter", "rotate(90 12 12)"]],
    ["square-arrow-up-left-enter", ["square-arrow-up-right-enter", "matrix(-1 0 0 1 24 0)"]],
    ["square-arrow-down-right-enter", ["square-arrow-up-right-enter", "matrix(1 0 0 -1 0 24)"]],
    ["square-arrow-down-left-enter", ["square-arrow-up-right-enter", "rotate(180 12 12)"]],
    ["square-arrow-down-right-exit", ["external-link", "matrix(1 0 0 -1 0 24)"]],
    ["square-arrow-down-left-exit", ["external-link", "rotate(180 12 12)"]],
    [
        "chart-no-axes-column-decreasing",
        ["chart-no-axes-column-increasing", "matrix(-1 0 0 1 24 0)"],
    ],
    ["align-vertical-justify-start", ["align-horizontal-justify-start", "matrix(0 1 1 0 0 0)"]],
    ["align-vertical-justify-end", ["align-horizontal-justify-end", "matrix(0 1 1 0 0 0)"]],
    [
        "align-vertical-distribute-start",
        ["align-horizontal-distribute-start", "matrix(0 1 1 0 0 0)"],
    ],
    ["align-vertical-distribute-end", ["align-horizontal-distribute-end", "matrix(0 1 1 0 0 0)"]],
    ["between-vertical-start", ["between-horizontal-start", "matrix(0 1 1 0 0 0)"]],
    ["between-vertical-end", ["between-horizontal-end", "matrix(0 1 1 0 0 0)"]],
    ["align-end-vertical", ["align-end-horizontal", "matrix(0 1 1 0 0 0)"]],
    ["align-start-vertical", ["align-start-horizontal", "matrix(0 1 1 0 0 0)"]],
    [
        "align-vertical-distribute-center",
        ["align-horizontal-distribute-center", "matrix(0 1 1 0 0 0)"],
    ],
    ["align-vertical-justify-center", ["align-horizontal-justify-center", "matrix(0 1 1 0 0 0)"]],
    ["align-vertical-space-around", ["align-horizontal-space-around", "matrix(0 1 1 0 0 0)"]],
    ["align-vertical-space-between", ["align-horizontal-space-between", "matrix(0 1 1 0 0 0)"]],
    ["arrow-big-down", ["arrow-big-up", "rotate(180 12 12)"]],
    ["arrow-big-left", ["arrow-big-up", "rotate(270 12 12)"]],
    ["arrow-big-right", ["arrow-big-up", "rotate(90 12 12)"]],
    ["arrow-down", ["arrow-right", "rotate(90 12 12)"]],
    ["arrow-down-left", ["arrow-up-right", "rotate(180 12 12)"]],
    ["arrow-down-right", ["arrow-up-right", "rotate(90 12 12)"]],
    ["arrow-left", ["arrow-right", "rotate(180 12 12)"]],
    ["arrow-left-to-line", ["arrow-down-to-line", "rotate(90 12 12)"]],
    ["arrow-right-left", ["arrow-left-right", "matrix(-1 0 0 1 24 0)"]],
    ["arrow-right-to-line", ["arrow-down-to-line", "rotate(270 12 12)"]],
    ["arrow-up", ["arrow-right", "rotate(270 12 12)"]],
    ["arrow-up-left", ["arrow-up-right", "rotate(270 12 12)"]],
    ["arrow-up-to-line", ["arrow-down-to-line", "rotate(180 12 12)"]],
    ["chevron-down", ["chevron-right", "rotate(90 12 12)"]],
    ["chevron-left", ["chevron-right", "rotate(180 12 12)"]],
    ["chevron-up", ["chevron-right", "rotate(270 12 12)"]],
    ["chevrons-down", ["chevrons-right", "rotate(90 12 12)"]],
    ["chevrons-left", ["chevrons-right", "rotate(180 12 12)"]],
    ["chevrons-up", ["chevrons-right", "rotate(270 12 12)"]],
    ["circle-arrow-down-right-exit", ["circle-arrow-down-left-exit", "matrix(-1 0 0 1 24 0)"]],
    ["circle-arrow-up-left-exit", ["circle-arrow-down-left-exit", "matrix(1 0 0 -1 0 24)"]],
    ["circle-arrow-up-right-exit", ["circle-arrow-down-left-exit", "matrix(-1 0 0 -1 24 24)"]],
    ["copyleft", ["circle-letter-c", "matrix(-1 0 0 1 24 0)"]],
    ["corner-down-left", ["corner-left-up", "matrix(0 -1 1 0 0 24)"]],
    ["corner-down-right", ["corner-left-up", "matrix(0 -1 -1 0 24 24)"]],
    ["corner-left-down", ["corner-left-up", "matrix(1 0 0 -1 0 24)"]],
    ["corner-right-down", ["corner-left-up", "matrix(-1 0 0 -1 24 24)"]],
    ["corner-right-up", ["corner-left-up", "matrix(-1 0 0 1 24 0)"]],
    ["corner-up-left", ["corner-left-up", "matrix(0 1 1 0 0 0)"]],
    ["corner-up-right", ["corner-left-up", "matrix(0 1 -1 0 24 0)"]],
    ["ellipsis-vertical", ["ellipsis", "rotate(90 12 12)"]],
    ["flip-vertical", ["flip-horizontal", "matrix(0 1 1 0 0 0)"]],
    ["git-commit-vertical", ["git-commit-horizontal", "rotate(90 12 12)"]],
    ["move-diagonal-2", ["move-diagonal", "matrix(-1 0 0 1 24 0)"]],
    ["move-vertical", ["move-horizontal", "rotate(90 12 12)"]],
    ["redo-2", ["undo-2", "matrix(-1 0 0 1 24 0)"]],
    ["refresh-ccw", ["refresh-cw", "matrix(-1 0 0 1 24 0)"]],
    ["rewind", ["fast-forward", "matrix(-1 0 0 1 24 0)"]],
    ["rotate-ccw", ["rotate-cw", "matrix(-1 0 0 1 24 0)"]],
    ["send-horizontal", ["send", "translate(11.5 12) scale(.72) rotate(45) translate(-12 -12)"]],
    ["skip-back", ["skip-forward", "matrix(-1 0 0 1 24 0)"]],
    ["sliders-vertical", ["sliders-horizontal", "rotate(90 12 12)"]],
    ["step-back", ["step-forward", "matrix(-1 0 0 1 24 0)"]],
    ["thumbs-down", ["thumbs-up", "matrix(1 0 0 -1 0 24)"]],
    ["caret-right", ["caret-up", "matrix(0 -1 -1 0 24 24)"]],
    ["caret-left", ["caret-up", "matrix(0 1 1 0 0 0)"]],
    ["caret-down", ["caret-up", "matrix(1 0 0 -1 0 24)"]],
    ["border-right", ["border-top", "matrix(0 -1 -1 0 24 24)"]],
    ["border-left", ["border-top", "matrix(0 1 1 0 0 0)"]],
    ["border-bottom", ["border-top", "matrix(1 0 0 -1 0 24)"]],
    ["axis-y", ["axis-x", "matrix(0 -1 1 0 0 24)"]],
    ["transition-bottom", ["transition-left", "matrix(0 -1 -1 0 24 24)"]],
    ["transition-top", ["transition-left", "matrix(0 1 -1 0 24 0)"]],
    ["transition-right", ["transition-left", "matrix(-1 0 0 1 24 0)"]],
    ["trending-up", ["trending-down", "matrix(1 0 0 -1 0 24)"]],
    ["waves-vertical", ["waves-horizontal", "matrix(0 1 1 0 0 0)"]],
];

/** The icons that draw the same as another, under a second common name. */
const ALIASES: readonly (readonly [name: string, base: string])[] = [
    ["square-arrow-up-right-exit", "external-link"],
    ["git-pull-request-create", "git-pull-request-plus"],
    ["person", "person-standing"],
    ["view", "scan-eye"],
    ["file-audio", "file-music"],
    ["file-video", "file-play"],
    ["ratio", "aspect-ratio"],
];

/** The icons crossed out by a rising slash, since a falling slash runs along their own diagonal. */
const OFF_RISING: readonly string[] = ["phone", "refresh-cw", "sticky-note"];

/** The icons crossed out by a falling slash, as `<base>-off`. */
const OFF: readonly string[] = [
    "slide",
    "flask-conical",
    "circle-letter-p",
    "square-letter-p",
    "germ",
    "bean",
    "beef",
    "beer",
    "candy",
    "carton",
    "hop",
    "milk",
    "cctv",
    "touchpad",
    "mouse-pointer-2",
    "audio-lines",
    "calendar",
    "captions",
    "circle",
    "droplet",
    "locate",
    "message-circle",
    "message-square",
    "monitor",
    "pointer",
    "square",
    "star",
    "volume",
    "alarm-clock",
    "bell",
    "bluetooth",
    "bookmark",
    "bot",
    "bug",
    "camera",
    "cannabis",
    "cigarette",
    "cloud",
    "dna",
    "ear",
    "egg",
    "eye",
    "fish",
    "flag",
    "flashlight",
    "globe",
    "heart",
    "image",
    "keyboard",
    "lightbulb",
    "link-horizontal",
    "map-pin",
    "megaphone",
    "mic",
    "mouse",
    "mouth",
    "navigation-vertical",
    "navigation",
    "nut",
    "pen",
    "pencil",
    "pin",
    "play",
    "power",
    "radio",
    "repeat",
    "route",
    "save",
    "screen-share",
    "server",
    "shield",
    "shrimp",
    "sticky-note",
    "timer",
    "trash",
    "umbrella",
    "vibrate",
    "video",
    "virus",
    "webcam",
    "webhook",
    "wheat",
    "wifi",
    "wine",
    "wrench",
    "zap",
    "brain",
    "camcorder",
    "earbuds",
    "plane",
    "siren",
    "grid-3x3",
    "circle-dollar-sign",
    "circle-small",
    "link",
];

/** The icons with a solid dot in their top right corner, as `<base>-dot`. */
const DOTS: readonly string[] = [
    "mail",
    "message-square",
    "bell",
    "calendar",
    "folder",
    "monitor",
    "notebook",
];

/** The icons with a mark in their bottom right corner. */
const CORNER_MARKS: readonly (readonly [name: string, readonly [base: string, mark: string]])[] = [
    ["alarm-clock-check", ["alarm-clock", "check"]],
    ["alarm-clock-minus", ["alarm-clock", "minus"]],
    ["alarm-clock-plus", ["alarm-clock", "plus"]],
    ["slide-plus", ["slide", "plus"]],
    ["face-slightly-smiling-plus", ["face-slightly-smiling", "plus"]],
    ["toothbrush-sparkles", ["toothbrush", "sparkles"]],
    ["git-pull-request-create-arrow", ["git-pull-request-arrow", "plus"]],
    ["building-complex-plus", ["building-complex", "plus"]],
    ["door-closed-locked", ["door-closed", "lock"]],
    ["truck-electric", ["truck", "zap"]],
    ["smartphone-charging", ["smartphone", "zap"]],
    ["broom-sparkles", ["broom", "sparkles"]],
    ["clock-arrow-left", ["clock", "arrow-left"]],
    ["clock-arrow-up", ["clock", "arrow-up"]],
    ["clock-arrow-down", ["clock", "arrow-down"]],
    ["clock-arrow-right", ["clock", "arrow-right"]],
    ["door-closed-package", ["door-closed", "package"]],
    ["file-braces-corner", ["file", "braces"]],
    ["file-check-corner", ["file", "check"]],
    ["file-code-corner", ["file", "code"]],
    ["file-minus-corner", ["file", "minus"]],
    ["file-plus-corner", ["file", "plus"]],
    ["file-search-corner", ["file", "search"]],
    ["file-type-corner", ["file", "type"]],
    ["file-x-corner", ["file", "x"]],
    ["house-plug", ["house", "plug"]],
    ["keyboard-music", ["keyboard", "eighth-notes"]],
    ["mic-audio-lines", ["mic", "audio-lines"]],
    ["mic-signal", ["mic", "signal"]],
    ["mop-sparkles", ["mop", "sparkles"]],
    ["shield-cog-corner", ["shield", "cog"]],
    ["smartphone-nfc", ["smartphone", "nfc"]],
    ["square-dashed-x-corner", ["square-dashed", "x"]],
    ["ticket-percent", ["ticket", "percent"]],
    ["tickets-plane", ["tickets", "plane"]],
    ["cloud-backup", ["cloud", "rotate-ccw"]],
    ["hard-drive-download", ["hard-drive", "arrow-down"]],
    ["hard-drive-upload", ["hard-drive", "arrow-up"]],
    ["bug-play", ["bug", "play"]],
    ["bug-x", ["bug", "x"]],
    ["wifi-sync", ["wifi", "refresh-cw"]],
    ["database-zap", ["database", "zap"]],
    ["database-backup", ["database", "rotate-ccw"]],
    ["calendar-sync", ["calendar", "refresh-cw"]],
    ["mouse-pointer-ban", ["mouse-pointer", "ban"]],
    ["pencil-sparkles", ["pencil", "sparkle"]],
    ["spline-pointer", ["spline", "mouse-pointer"]],
    ["image-upscale", ["image", "maximize-2"]],
    ["audio-lines-x", ["audio-lines", "x"]],
    ["banknote-arrow-down", ["banknote", "arrow-down"]],
    ["banknote-arrow-up", ["banknote", "arrow-up"]],
    ["bell-plus", ["bell", "plus"]],
    ["book-open-check", ["book-open", "check"]],
    ["bookmark-plus", ["bookmark", "plus"]],
    ["bookmark-x", ["bookmark", "x"]],
    ["brain-cog", ["brain", "cog"]],
    ["clock-check", ["clock", "check"]],
    ["clock-plus", ["clock", "plus"]],
    ["cloud-cog", ["cloud", "cog"]],
    ["columns-3-cog", ["columns-3", "cog"]],
    ["credit-card-x", ["credit-card", "x"]],
    ["database-arrow-down", ["database", "arrow-down"]],
    ["database-arrow-up", ["database", "arrow-up"]],
    ["database-x", ["database", "x"]],
    ["door-closed-cog", ["door-closed", "cog"]],
    ["earth-lock", ["earth", "lock"]],
    ["globe-code", ["globe", "code"]],
    ["globe-lock", ["globe", "lock"]],
    ["heart-x", ["heart", "x"]],
    ["hourglass-cog", ["hourglass", "cog"]],
    ["house-cog", ["house", "cog"]],
    ["house-heart", ["house", "heart"]],
    ["image-plus", ["image", "plus"]],
    ["layers-arrow-down", ["layers", "arrow-down"]],
    ["layers-arrow-up", ["layers", "arrow-up"]],
    ["list-clock", ["list", "clock"]],
    ["list-x", ["list", "x"]],
    ["mail-pen", ["mail", "pen"]],
    ["mail-plus", ["mail", "plus"]],
    ["mail-question-mark", ["mail", "question-mark"]],
    ["mail-search", ["mail", "search"]],
    ["mail-x", ["mail", "x"]],
    ["map-pin-pen", ["map-pin", "pen"]],
    ["map-pin-plus", ["map-pin", "plus"]],
    ["map-pin-x", ["map-pin", "x"]],
    ["package-minus", ["package", "minus"]],
    ["package-plus", ["package", "plus"]],
    ["package-search", ["package", "search"]],
    ["package-x", ["package", "x"]],
    ["rotate-ccw-key", ["rotate-ccw", "key"]],
    ["rotate-cw-clock", ["rotate-cw", "clock"]],
    ["save-pen", ["save", "pen"]],
    ["server-cog", ["server", "cog"]],
    ["server-plus", ["server", "plus"]],
    ["star-minus", ["star", "minus"]],
    ["star-plus", ["star", "plus"]],
    ["star-x", ["star", "x"]],
    ["ticket-slash", ["ticket", "diagonal"]],
    ["ticket-x", ["ticket", "x"]],
    ["user-pen", ["user", "pen"]],
    ["user-round-pen", ["user-round", "pen"]],
    ["user-star", ["user", "star"]],
    ["waves-arrow-down", ["waves-horizontal", "arrow-down"]],
    ["waves-arrow-up", ["waves-horizontal", "arrow-up"]],
    ["wifi-cog", ["wifi", "cog"]],
    ["wifi-pen", ["wifi", "pen"]],
    ["wind-arrow-down", ["wind", "arrow-down"]],
    ["wind-arrow-up", ["wind", "arrow-up"]],
    ["banknote-check", ["banknote", "check"]],
    ["banknote-x", ["banknote", "x"]],
    ["bell-check", ["bell", "check"]],
    ["bell-minus", ["bell", "minus"]],
    ["bookmark-check", ["bookmark", "check"]],
    ["bookmark-minus", ["bookmark", "minus"]],
    ["briefcase-plus", ["briefcase", "plus"]],
    ["clock-exclamation-point", ["clock", "exclamation-point"]],
    ["cloud-check", ["cloud", "check"]],
    ["cloud-exclamation-point", ["cloud", "exclamation-point"]],
    ["credit-card-check", ["credit-card", "check"]],
    ["credit-card-minus", ["credit-card", "minus"]],
    ["credit-card-plus", ["credit-card", "plus"]],
    ["database-check", ["database", "check"]],
    ["database-minus", ["database", "minus"]],
    ["database-plus", ["database", "plus"]],
    ["database-search", ["database", "search"]],
    ["database-cog", ["database", "cog"]],
    ["funnel-plus", ["funnel", "plus"]],
    ["funnel-x", ["funnel", "x"]],
    ["git-branch-minus", ["git-branch", "minus"]],
    ["git-branch-plus", ["git-branch", "plus"]],
    ["globe-check", ["globe", "check"]],
    ["globe-x", ["globe", "x"]],
    ["grid-2x2-check", ["grid-2x2", "check"]],
    ["grid-2x2-plus", ["grid-2x2", "plus"]],
    ["grid-2x2-x", ["grid-2x2", "x"]],
    ["heart-minus", ["heart", "minus"]],
    ["heart-plus", ["heart", "plus"]],
    ["house-plus", ["house", "plus"]],
    ["image-down", ["image", "arrow-down"]],
    ["image-minus", ["image", "minus"]],
    ["image-up", ["image", "arrow-up"]],
    ["layers-minus", ["layers", "minus"]],
    ["layers-plus", ["layers", "plus"]],
    ["list-check", ["list", "check"]],
    ["list-filter-plus", ["list-filter", "plus"]],
    ["list-minus", ["list", "minus"]],
    ["list-plus", ["list", "plus"]],
    ["mail-check", ["mail", "check"]],
    ["mail-exclamation-point", ["mail", "exclamation-point"]],
    ["mail-clock", ["mail", "clock"]],
    ["mail-badge", ["mail", "award"]],
    ["mail-minus", ["mail", "minus"]],
    ["mail-send", ["mail", "send"]],
    ["map-minus", ["map", "minus"]],
    ["map-pin-check", ["map-pin", "check"]],
    ["map-pin-minus", ["map-pin", "minus"]],
    ["map-pin-search", ["map-pin", "search"]],
    ["map-plus", ["map", "plus"]],
    ["package-check", ["package", "check"]],
    ["package-pen", ["package", "pen"]],
    ["plug-zap", ["plug", "zap"]],
    ["printer-check", ["printer", "check"]],
    ["printer-x", ["printer", "x"]],
    ["save-check", ["save", "check"]],
    ["save-plus", ["save", "plus"]],
    ["star-check", ["star", "check"]],
    ["tag-plus", ["tag", "plus"]],
    ["tag-x", ["tag", "x"]],
    ["ticket-check", ["ticket", "check"]],
    ["ticket-minus", ["ticket", "minus"]],
    ["ticket-plus", ["ticket", "plus"]],
    ["bot-check", ["bot", "check"]],
    ["bot-minus", ["bot", "minus"]],
    ["bot-plus", ["bot", "plus"]],
    ["bot-x", ["bot", "x"]],
    ["file-text-sparkles", ["file-text", "sparkle"]],
    ["image-sparkles", ["image", "sparkle"]],
    ["search-sparkles", ["search", "sparkle"]],
    ["table-config", ["table", "cog"]],
    ["user-check", ["user", "check"]],
    ["user-cog", ["user", "cog"]],
    ["user-key", ["user", "key"]],
    ["user-lock", ["user", "lock"]],
    ["user-minus", ["user", "minus"]],
    ["user-plus", ["user", "plus"]],
    ["user-round-check", ["user-round", "check"]],
    ["user-round-cog", ["user-round", "cog"]],
    ["user-round-key", ["user-round", "key"]],
    ["user-round-minus", ["user-round", "minus"]],
    ["user-round-plus", ["user-round", "plus"]],
    ["user-round-search", ["user-round", "search"]],
    ["user-round-x", ["user-round", "x"]],
    ["user-round-clock", ["user-round", "clock"]],
    ["user-round-exclamation-point", ["user-round", "exclamation-point"]],
    ["user-round-shield", ["user-round", "shield"]],
    ["user-round-star", ["user-round", "star"]],
    ["user-search", ["user", "search"]],
    ["user-shield", ["user", "shield"]],
    ["user-x", ["user", "x"]],
    ["package-question-mark", ["package", "question-mark"]],
    ["trash-x", ["trash", "x"]],
    ["folder-plus-corner", ["folder", "plus"]],
    ["square-plus-corner", ["square", "plus"]],
    ["square-kanban-plus", ["square-kanban", "plus"]],
    ["package-arrow-bend-up-left", ["package", "undo"]],
    ["shield-house", ["shield", "house"]],
    ["bug-stop", ["bug", "square"]],
    ["trash-leaf", ["trash", "leaf"]],
    ["rotate-cw-fading-clock", ["rotate-cw", "clock-fading"]],
    ["list-x-corner", ["text-align-justify", "x"]],
    ["file-database", ["file", "database"]],
    ["text-pen", ["text-align-start", "pen"]],
    ["user-question-mark", ["user", "question-mark"]],
    ["user-round-question-mark", ["user-round", "question-mark"]],
    ["smartphone-user-round", ["smartphone", "user-round"]],
    ["user-round-stethoscope", ["user-round", "stethoscope"]],
    ["user-exclamation-point", ["user", "exclamation-point"]],
    ["alarm-clock-x", ["alarm-clock", "x"]],
    ["banknote-plus", ["banknote", "plus"]],
    ["banknote-minus", ["banknote", "minus"]],
    ["bell-x", ["bell", "x"]],
    ["book-open-plus", ["book-open", "plus"]],
    ["book-open-minus", ["book-open", "minus"]],
    ["book-open-x", ["book-open", "x"]],
    ["briefcase-minus", ["briefcase", "minus"]],
    ["briefcase-x", ["briefcase", "x"]],
    ["briefcase-check", ["briefcase", "check"]],
    ["clock-minus", ["clock", "minus"]],
    ["clock-x", ["clock", "x"]],
    ["cloud-plus", ["cloud", "plus"]],
    ["cloud-minus", ["cloud", "minus"]],
    ["cloud-x", ["cloud", "x"]],
    ["file-text-plus", ["file-text", "plus"]],
    ["file-text-minus", ["file-text", "minus"]],
    ["file-text-x", ["file-text", "x"]],
    ["file-text-check", ["file-text", "check"]],
    ["funnel-minus", ["funnel", "minus"]],
    ["funnel-check", ["funnel", "check"]],
    ["git-branch-x", ["git-branch", "x"]],
    ["git-branch-check", ["git-branch", "check"]],
    ["git-pull-request-plus", ["git-pull-request", "plus"]],
    ["git-pull-request-minus", ["git-pull-request", "minus"]],
    ["git-pull-request-x", ["git-pull-request", "x"]],
    ["git-pull-request-check", ["git-pull-request", "check"]],
    ["globe-plus", ["globe", "plus"]],
    ["globe-minus", ["globe", "minus"]],
    ["globe-ban", ["globe", "ban"]],
    ["grid-2x2-minus", ["grid-2x2", "minus"]],
    ["hard-drive-plus", ["hard-drive", "plus"]],
    ["hard-drive-minus", ["hard-drive", "minus"]],
    ["hard-drive-x", ["hard-drive", "x"]],
    ["hard-drive-check", ["hard-drive", "check"]],
    ["heart-check", ["heart", "check"]],
    ["house-minus", ["house", "minus"]],
    ["house-x", ["house", "x"]],
    ["house-check", ["house", "check"]],
    ["house-arrow-left", ["house", "arrow-left"]],
    ["house-arrow-right", ["house", "arrow-right"]],
    ["image-x", ["image", "x"]],
    ["image-check", ["image", "check"]],
    ["image-exclamation-point", ["image", "exclamation-point"]],
    ["layers-x", ["layers", "x"]],
    ["layers-check", ["layers", "check"]],
    ["list-filter-minus", ["list-filter", "minus"]],
    ["list-filter-x", ["list-filter", "x"]],
    ["list-filter-check", ["list-filter", "check"]],
    ["map-x", ["map", "x"]],
    ["map-check", ["map", "check"]],
    ["rotate-cw-plus", ["rotate-cw", "plus"]],
    ["rotate-cw-minus", ["rotate-cw", "minus"]],
    ["rotate-cw-x", ["rotate-cw", "x"]],
    ["rotate-cw-check", ["rotate-cw", "check"]],
    ["save-minus", ["save", "minus"]],
    ["save-x", ["save", "x"]],
    ["server-minus", ["server", "minus"]],
    ["server-x", ["server", "x"]],
    ["server-check", ["server", "check"]],
    ["slide-minus", ["slide", "minus"]],
    ["slide-x", ["slide", "x"]],
    ["slide-check", ["slide", "check"]],
    ["table-plus", ["table", "plus"]],
    ["table-arrow-down", ["table", "arrow-down"]],
    ["table-arrow-up", ["table", "arrow-up"]],
    ["table-minus", ["table", "minus"]],
    ["table-x", ["table", "x"]],
    ["table-check", ["table", "check"]],
    ["tag-minus", ["tag", "minus"]],
    ["tag-check", ["tag", "check"]],
    ["truck-plus", ["truck", "plus"]],
    ["truck-minus", ["truck", "minus"]],
    ["truck-x", ["truck", "x"]],
    ["truck-check", ["truck", "check"]],
    ["wifi-plus", ["wifi", "plus"]],
    ["wifi-minus", ["wifi", "minus"]],
    ["wifi-x", ["wifi", "x"]],
    ["wifi-check", ["wifi", "check"]],
    ["wifi-lock", ["wifi", "lock"]],
    ["camera-plus", ["camera", "plus"]],
    ["camera-minus", ["camera", "minus"]],
    ["camera-x", ["camera", "x"]],
    ["camera-check", ["camera", "check"]],
    ["video-plus", ["video", "plus"]],
    ["video-minus", ["video", "minus"]],
    ["video-x", ["video", "x"]],
    ["video-check", ["video", "check"]],
    ["phone-plus", ["phone", "plus"]],
    ["phone-minus", ["phone", "minus"]],
    ["phone-x", ["phone", "x"]],
    ["phone-check", ["phone", "check"]],
    ["link-plus", ["link", "plus"]],
    ["link-minus", ["link", "minus"]],
    ["link-x", ["link", "x"]],
    ["link-check", ["link", "check"]],
    ["key-plus", ["key", "plus"]],
    ["key-minus", ["key", "minus"]],
    ["key-x", ["key", "x"]],
    ["key-check", ["key", "check"]],
    ["flag-plus", ["flag", "plus"]],
    ["flag-minus", ["flag", "minus"]],
    ["flag-x", ["flag", "x"]],
    ["flag-check", ["flag", "check"]],
    ["inbox-plus", ["inbox", "plus"]],
    ["inbox-minus", ["inbox", "minus"]],
    ["inbox-x", ["inbox", "x"]],
    ["inbox-check", ["inbox", "check"]],
    ["shopping-bag-plus", ["shopping-bag", "plus"]],
    ["shopping-bag-minus", ["shopping-bag", "minus"]],
    ["shopping-bag-x", ["shopping-bag", "x"]],
    ["shopping-bag-check", ["shopping-bag", "check"]],
    ["wallet-plus", ["wallet", "plus"]],
    ["wallet-minus", ["wallet", "minus"]],
    ["wallet-x", ["wallet", "x"]],
    ["wallet-check", ["wallet", "check"]],
    ["gift-plus", ["gift", "plus"]],
    ["gift-minus", ["gift", "minus"]],
    ["gift-x", ["gift", "x"]],
    ["gift-check", ["gift", "check"]],
    ["eighth-notes-plus", ["eighth-notes", "plus"]],
    ["eighth-notes-minus", ["eighth-notes", "minus"]],
    ["eighth-notes-x", ["eighth-notes", "x"]],
    ["eighth-notes-check", ["eighth-notes", "check"]],
    ["headphones-plus", ["headphones", "plus"]],
    ["headphones-minus", ["headphones", "minus"]],
    ["headphones-x", ["headphones", "x"]],
    ["headphones-check", ["headphones", "check"]],
    ["cpu-plus", ["cpu", "plus"]],
    ["cpu-minus", ["cpu", "minus"]],
    ["cpu-x", ["cpu", "x"]],
    ["cpu-check", ["cpu", "check"]],
    ["building-plus", ["building", "plus"]],
    ["building-minus", ["building", "minus"]],
    ["building-x", ["building", "x"]],
    ["building-check", ["building", "check"]],
    ["car-plus", ["car", "plus"]],
    ["car-minus", ["car", "minus"]],
    ["car-x", ["car", "x"]],
    ["car-check", ["car", "check"]],
    ["notebook-plus", ["notebook", "plus"]],
    ["notebook-minus", ["notebook", "minus"]],
    ["notebook-x", ["notebook", "x"]],
    ["notebook-check", ["notebook", "check"]],
    ["tab-plus", ["tab", "plus"]],
    ["tab-x", ["tab", "x"]],
    ["tab-search", ["tab", "search"]],
    ["tab-rotate-ccw", ["tab", "rotate-ccw"]],
    ["tab-arrow-right", ["tab", "arrow-right"]],
    ["tab-pin", ["tab", "pin"]],
    ["tabs-x", ["tabs", "x"]],
    ["tabs-minus", ["tabs", "minus"]],
    ["tabs-arrow-right", ["tabs", "arrow-right"]],
    ["app-window-plus", ["app-window", "plus"]],
    ["app-window-minus", ["app-window", "minus"]],
    ["app-window-x", ["app-window", "x"]],
    ["app-window-check", ["app-window", "check"]],
    ["app-window-mac-plus", ["app-window-mac", "plus"]],
    ["app-window-mac-minus", ["app-window-mac", "minus"]],
    ["app-window-mac-x", ["app-window-mac", "x"]],
    ["app-window-mac-check", ["app-window-mac", "check"]],
    ["layout-grid-plus", ["layout-grid", "plus"]],
    ["layout-grid-minus", ["layout-grid", "minus"]],
    ["layout-grid-x", ["layout-grid", "x"]],
    ["layout-grid-check", ["layout-grid", "check"]],
    ["users-plus", ["users", "plus"]],
    ["users-minus", ["users", "minus"]],
    ["users-x", ["users", "x"]],
    ["users-check", ["users", "check"]],
    ["box-plus", ["box", "plus"]],
    ["box-minus", ["box", "minus"]],
    ["box-x", ["box", "x"]],
    ["box-check", ["box", "check"]],
    ["archive-plus", ["archive", "plus"]],
    ["archive-minus", ["archive", "minus"]],
    ["archive-check", ["archive", "check"]],
    ["archive-x", ["archive", "x"]],
];

/** The icons with a mark inside their container. */
const INSIDE_MARKS: readonly (readonly [name: string, readonly [base: string, mark: string]])[] = [
    ["monitor-stop", ["monitor", "square"]],
    ["calendar-chevrons-right", ["calendar", "chevrons-right"]],
    ["file-badge", ["file", "badge"]],
    ["file-box", ["file", "box"]],
    ["file-braces", ["file", "braces"]],
    ["file-chart-column", ["file", "chart-column"]],
    ["file-chart-column-increasing", ["file", "chart-column-increasing"]],
    ["file-chart-line", ["file", "chart-line"]],
    ["file-chart-pie", ["file", "chart-pie"]],
    ["file-exclamation-point", ["file", "exclamation-point"]],
    ["file-play", ["file", "play"]],
    ["file-scan", ["file", "scan"]],
    ["file-signal", ["file", "signal"]],
    ["file-terminal", ["file", "terminal"]],
    ["file-type", ["file", "type"]],
    ["file-video-camera", ["file", "video"]],
    ["file-volume", ["file", "volume"]],
    ["folder-archive", ["folder", "archive"]],
    ["folder-bookmark", ["folder", "bookmark"]],
    ["folder-kanban", ["folder", "kanban"]],
    ["map-pin-check-inside", ["map-pin", "check"]],
    ["map-pin-minus-inside", ["map-pin", "minus"]],
    ["map-pin-plus-inside", ["map-pin", "plus"]],
    ["map-pin-x-inside", ["map-pin", "x"]],
    ["message-circle-reply", ["message-circle", "reply"]],
    ["message-square-diff", ["message-square", "diff"]],
    ["message-square-reply", ["message-square", "reply"]],
    ["message-square-share", ["message-square", "share"]],
    ["monitor-cloud", ["monitor", "cloud"]],
    ["monitor-pause", ["monitor", "pause"]],
    ["receipt-cent", ["receipt", "cent"]],
    ["receipt-euro", ["receipt", "euro"]],
    ["receipt-refund", ["receipt", "undo"]],
    ["receipt-indian-rupee", ["receipt", "indian-rupee"]],
    ["receipt-japanese-yen", ["receipt", "japanese-yen"]],
    ["receipt-pound-sterling", ["receipt", "pound-sterling"]],
    ["receipt-russian-ruble", ["receipt", "russian-ruble"]],
    ["receipt-swiss-franc", ["receipt", "swiss-franc"]],
    ["receipt-turkish-lira", ["receipt", "turkish-lira"]],
    ["shield-ban", ["shield", "ban"]],
    ["clipboard-paste", ["clipboard", "arrow-down"]],
    ["clipboard-type", ["clipboard", "type"]],
    ["book-type", ["book", "type"]],
    ["book-headphones", ["book", "headphones"]],
    ["scan-barcode", ["scan", "barcode"]],
    ["scan-eye", ["scan", "eye"]],
    ["scan-face", ["scan", "face-slightly-smiling"]],
    ["screenshot", ["scan", "image"]],
    ["scan-qr-code", ["scan", "qr-code"]],
    ["scan-text", ["scan", "text-align-start"]],
    ["scan-box", ["scan", "box"]],
    ["book-exclamation-point", ["book", "exclamation-point"]],
    ["book-down", ["book", "arrow-down"]],
    ["book-heart", ["book", "heart"]],
    ["book-image", ["book", "mountain"]],
    ["book-key", ["book", "key"]],
    ["book-lock", ["book", "lock"]],
    ["book-minus", ["book", "minus"]],
    ["book-plus", ["book", "plus"]],
    ["book-search", ["book", "search"]],
    ["book-up", ["book", "arrow-up"]],
    ["book-x", ["book", "x"]],
    ["calendar-arrow-down", ["calendar", "arrow-down"]],
    ["calendar-arrow-up", ["calendar", "arrow-up"]],
    ["calendar-search", ["calendar", "search"]],
    ["circle-dashed-check", ["circle-dashed", "check"]],
    ["clipboard-clock", ["clipboard", "clock"]],
    ["clipboard-pen", ["clipboard", "pen"]],
    ["clipboard-x", ["clipboard", "x"]],
    ["copy-slash", ["copy", "diagonal"]],
    ["copy-x", ["copy", "x"]],
    ["file-heart", ["file", "heart"]],
    ["file-key", ["file", "key"]],
    ["file-pen", ["file", "pen"]],
    ["file-user", ["file", "user"]],
    ["file-x", ["file", "x"]],
    ["folder-clock", ["folder", "clock"]],
    ["folder-down", ["folder", "arrow-down"]],
    ["folder-heart", ["folder", "heart"]],
    ["folder-key", ["folder", "key"]],
    ["folder-minus", ["folder", "minus"]],
    ["folder-pen", ["folder", "pen"]],
    ["folder-plus", ["folder", "plus"]],
    ["folder-search", ["folder", "search"]],
    ["folder-up", ["folder", "arrow-up"]],
    ["folder-x", ["folder", "x"]],
    ["message-circle-code", ["message-circle", "code"]],
    ["message-circle-plus", ["message-circle", "plus"]],
    ["message-circle-question-mark", ["message-circle", "question-mark"]],
    ["message-circle-x", ["message-circle", "x"]],
    ["message-square-check", ["message-square", "check"]],
    ["message-square-exclamation-point", ["message-square", "exclamation-point"]],
    ["message-square-code", ["message-square", "code"]],
    ["message-square-lock", ["message-square", "lock"]],
    ["message-square-plus", ["message-square", "plus"]],
    ["message-square-x", ["message-square", "x"]],
    ["monitor-x", ["monitor", "x"]],
    ["scan-heart", ["scan", "heart"]],
    ["scan-search", ["scan", "search"]],
    ["zoom-in", ["search", "plus"]],
    ["zoom-out", ["search", "minus"]],
    ["search-code", ["search", "code"]],
    ["shield-cog", ["shield", "cog"]],
    ["shield-ellipsis", ["shield", "ellipsis"]],
    ["shield-plus", ["shield", "plus"]],
    ["shield-question-mark", ["shield", "question-mark"]],
    ["shield-x", ["shield", "x"]],
    ["square-dashed-x", ["square-dashed", "x"]],
    ["sticky-note-plus", ["sticky-note", "plus"]],
    ["sticky-note-x", ["sticky-note", "x"]],
    ["triangle-exclamation-point", ["triangle", "exclamation-point"]],
    ["battery-plus", ["battery", "plus"]],
    ["battery-exclamation-point", ["battery", "exclamation-point"]],
    ["book-check", ["book", "check"]],
    ["book-user", ["book", "user"]],
    ["calendar-check", ["calendar", "check"]],
    ["calendar-cog", ["calendar", "cog"]],
    ["calendar-heart", ["calendar", "heart"]],
    ["calendar-user", ["calendar", "user"]],
    ["calendar-star", ["calendar", "star"]],
    ["calendar-minus", ["calendar", "minus"]],
    ["calendar-plus", ["calendar", "plus"]],
    ["calendar-x", ["calendar", "x"]],
    ["clipboard-check", ["clipboard", "check"]],
    ["clipboard-list", ["clipboard", "list"]],
    ["clipboard-minus", ["clipboard", "minus"]],
    ["clipboard-plus", ["clipboard", "plus"]],
    ["copy-check", ["copy", "check"]],
    ["copy-minus", ["copy", "minus"]],
    ["copy-plus", ["copy", "plus"]],
    ["file-check", ["file", "check"]],
    ["file-clock", ["file", "clock"]],
    ["file-code", ["file", "code"]],
    ["file-cog", ["file", "cog"]],
    ["file-down", ["file", "arrow-down"]],
    ["file-image", ["file", "mountain"]],
    ["file-lock", ["file", "lock"]],
    ["file-minus", ["file", "minus"]],
    ["file-plus", ["file", "plus"]],
    ["file-search", ["file", "search"]],
    ["file-up", ["file", "arrow-up"]],
    ["folder-check", ["folder", "check"]],
    ["folder-code", ["folder", "code"]],
    ["folder-cog", ["folder", "cog"]],
    ["folder-lock", ["folder", "lock"]],
    ["folder-user", ["folder", "user"]],
    ["message-circle-check", ["message-circle", "check"]],
    ["message-circle-dashed-check", ["message-circle-dashed", "check"]],
    ["monitor-activity", ["monitor", "activity"]],
    ["shield-arrow-right-enter", ["shield", "arrow-right"]],
    ["message-circle-exclamation-point", ["message-circle", "exclamation-point"]],
    ["message-circle-heart", ["message-circle", "heart"]],
    ["message-circle-more", ["message-circle", "ellipsis"]],
    ["message-square-heart", ["message-square", "heart"]],
    ["message-square-more", ["message-square", "ellipsis"]],
    ["message-square-quote", ["message-square", "quote"]],
    ["monitor-check", ["monitor", "check"]],
    ["monitor-cog", ["monitor", "cog"]],
    ["monitor-down", ["monitor", "arrow-down"]],
    ["monitor-up", ["monitor", "arrow-up"]],
    ["search-exclamation-point", ["search", "exclamation-point"]],
    ["search-check", ["search", "check"]],
    ["search-slash", ["search", "diagonal"]],
    ["search-x", ["search", "x"]],
    ["shield-check", ["shield", "check"]],
    ["shield-exclamation-point", ["shield", "exclamation-point"]],
    ["shield-lock", ["shield", "lock"]],
    ["shield-minus", ["shield", "minus"]],
    ["shield-user", ["shield", "user"]],
    ["shopping-cart-minus", ["shopping-cart", "minus"]],
    ["shopping-cart-plus", ["shopping-cart", "plus"]],
    ["square-dashed-plus", ["square-dashed", "plus"]],
    ["sticky-note-check", ["sticky-note", "check"]],
    ["sticky-note-minus", ["sticky-note", "minus"]],
    ["folder-star", ["folder", "star"]],
    ["folder-question-mark", ["folder", "question-mark"]],
    ["folder-network", ["folder", "network"]],
    ["folder-users", ["folder", "users"]],
    ["folder-box", ["folder", "box"]],
    ["book-cog", ["book", "cog"]],
    ["book-clock", ["book", "clock"]],
    ["book-pen", ["book", "pen"]],
    ["book-code", ["book", "code"]],
    ["book-star", ["book", "star"]],
    ["book-question-mark", ["book", "question-mark"]],
    ["calendar-lock", ["calendar", "lock"]],
    ["calendar-pen", ["calendar", "pen"]],
    ["calendar-code", ["calendar", "code"]],
    ["calendar-key", ["calendar", "key"]],
    ["calendar-question-mark", ["calendar", "question-mark"]],
    ["calendar-arrow-left", ["calendar", "arrow-left"]],
    ["calendar-arrow-right", ["calendar", "arrow-right"]],
    ["calendar-chevrons-left", ["calendar", "chevrons-left"]],
    ["calendar-rss", ["calendar", "rss"]],
    ["message-square-minus", ["message-square", "minus"]],
    ["message-square-search", ["message-square", "search"]],
    ["message-square-cog", ["message-square", "cog"]],
    ["message-square-user", ["message-square", "user"]],
    ["message-square-clock", ["message-square", "clock"]],
    ["message-square-pen", ["message-square", "pen"]],
    ["message-square-key", ["message-square", "key"]],
    ["message-square-star", ["message-square", "star"]],
    ["message-square-question-mark", ["message-square", "question-mark"]],
    ["message-circle-minus", ["message-circle", "minus"]],
    ["message-circle-search", ["message-circle", "search"]],
    ["message-circle-lock", ["message-circle", "lock"]],
    ["message-circle-cog", ["message-circle", "cog"]],
    ["message-circle-user", ["message-circle", "user"]],
    ["message-circle-clock", ["message-circle", "clock"]],
    ["message-circle-pen", ["message-circle", "pen"]],
    ["message-circle-key", ["message-circle", "key"]],
    ["message-circle-star", ["message-circle", "star"]],
    ["clipboard-search", ["clipboard", "search"]],
    ["clipboard-lock", ["clipboard", "lock"]],
    ["clipboard-heart", ["clipboard", "heart"]],
    ["clipboard-cog", ["clipboard", "cog"]],
    ["clipboard-user", ["clipboard", "user"]],
    ["clipboard-code", ["clipboard", "code"]],
    ["clipboard-key", ["clipboard", "key"]],
    ["clipboard-star", ["clipboard", "star"]],
    ["clipboard-question-mark", ["clipboard", "question-mark"]],
    ["shield-search", ["shield", "search"]],
    ["shield-heart", ["shield", "heart"]],
    ["shield-clock", ["shield", "clock"]],
    ["shield-pen", ["shield", "pen"]],
    ["shield-code", ["shield", "code"]],
    ["shield-key", ["shield", "key"]],
    ["shield-star", ["shield", "star"]],
    ["monitor-plus", ["monitor", "plus"]],
    ["monitor-minus", ["monitor", "minus"]],
    ["monitor-search", ["monitor", "search"]],
    ["monitor-lock", ["monitor", "lock"]],
    ["monitor-heart", ["monitor", "heart"]],
    ["monitor-user", ["monitor", "user"]],
    ["monitor-clock", ["monitor", "clock"]],
    ["monitor-pen", ["monitor", "pen"]],
    ["monitor-code", ["monitor", "code"]],
    ["monitor-key", ["monitor", "key"]],
    ["monitor-star", ["monitor", "star"]],
    ["monitor-question-mark", ["monitor", "question-mark"]],
    ["copy-search", ["copy", "search"]],
    ["copy-lock", ["copy", "lock"]],
    ["copy-heart", ["copy", "heart"]],
    ["copy-cog", ["copy", "cog"]],
    ["copy-user", ["copy", "user"]],
    ["copy-clock", ["copy", "clock"]],
    ["copy-pen", ["copy", "pen"]],
    ["copy-code", ["copy", "code"]],
    ["copy-key", ["copy", "key"]],
    ["copy-star", ["copy", "star"]],
    ["copy-question-mark", ["copy", "question-mark"]],
    ["sticky-note-search", ["sticky-note", "search"]],
    ["sticky-note-lock", ["sticky-note", "lock"]],
    ["sticky-note-heart", ["sticky-note", "heart"]],
    ["sticky-note-cog", ["sticky-note", "cog"]],
    ["sticky-note-user", ["sticky-note", "user"]],
    ["sticky-note-clock", ["sticky-note", "clock"]],
    ["sticky-note-pen", ["sticky-note", "pen"]],
    ["sticky-note-code", ["sticky-note", "code"]],
    ["sticky-note-key", ["sticky-note", "key"]],
    ["sticky-note-star", ["sticky-note", "star"]],
    ["sticky-note-question-mark", ["sticky-note", "question-mark"]],
];

/** The icons with a mark inside a frame: a circle, square, diamond, octagon or badge. */
const FRAMED_MARKS: readonly (readonly [name: string, readonly [frame: string, mark: string]])[] = [
    ["circle-person-arms-spread", ["circle", "person-arms-spread"]],
    ["rectangle-horizontal-plus", ["rectangle-horizontal", "plus"]],
    ["rectangle-horizontal-play", ["rectangle-horizontal", "play"]],
    ["rectangle-vertical-arrow-down", ["rectangle-vertical", "arrow-down"]],
    ["circle-fading-check", ["circle-fading", "check"]],
    ["circle-fading-plus", ["circle-fading", "plus"]],
    ["circle-fading-play", ["circle-fading", "play"]],
    ["circle-fading-arrow-up", ["circle-fading", "arrow-up"]],
    ["circle-chevron-down", ["circle", "chevron-down"]],
    ["circle-chevron-left", ["circle", "chevron-left"]],
    ["circle-chevron-right", ["circle", "chevron-right"]],
    ["circle-chevron-up", ["circle", "chevron-up"]],
    ["circle-gauge", ["circle", "gauge"]],
    ["diamond-percent", ["diamond", "percent"]],
    ["circle-percent", ["circle", "percent"]],
    ["square-percent", ["square", "percent"]],
    ["badge-percent", ["badge", "percent"]],
    ["octagon-pause", ["octagon", "pause"]],
    ["square-arrow-down-left", ["square", "arrow-down-left"]],
    ["square-arrow-down-right", ["square", "arrow-down-right"]],
    ["square-arrow-left", ["square", "arrow-left"]],
    ["square-arrow-right", ["square", "arrow-right"]],
    ["square-arrow-up-left", ["square", "arrow-up-left"]],
    ["square-arrow-up-right", ["square", "arrow-up-right"]],
    ["square-bookmark", ["square", "bookmark"]],
    ["square-chart-gantt", ["square", "chart-gantt"]],
    ["square-chevron-down", ["square", "chevron-down"]],
    ["square-chevron-left", ["square", "chevron-left"]],
    ["square-chevron-right", ["square", "chevron-right"]],
    ["square-chevron-up", ["square", "chevron-up"]],
    ["square-dashed-mouse-pointer", ["square-dashed", "mouse-pointer"]],
    ["square-exclamation-point", ["square", "exclamation-point"]],
    ["square-mouse-pointer", ["square", "mouse-pointer"]],
    ["square-pilcrow", ["square", "pilcrow"]],
    ["badge-check", ["badge", "check"]],
    ["badge-minus", ["badge", "minus"]],
    ["badge-plus", ["badge", "plus"]],
    ["badge-x", ["badge", "x"]],
    ["square-arrow-down", ["square", "arrow-down"]],
    ["square-arrow-up", ["square", "arrow-up"]],
    ["badge-cent", ["badge", "cent"]],
    ["circle-cent", ["circle", "cent"]],
    ["badge-dollar-sign", ["badge", "dollar-sign"]],
    ["badge-euro", ["badge", "euro"]],
    ["badge-indian-rupee", ["badge", "indian-rupee"]],
    ["circle-indian-rupee", ["circle", "indian-rupee"]],
    ["badge-japanese-yen", ["badge", "japanese-yen"]],
    ["circle-japanese-yen", ["circle", "japanese-yen"]],
    ["badge-pound-sterling", ["badge", "pound-sterling"]],
    ["circle-pound-sterling", ["circle", "pound-sterling"]],
    ["badge-russian-ruble", ["badge", "russian-ruble"]],
    ["circle-russian-ruble", ["circle", "russian-ruble"]],
    ["badge-swiss-franc", ["badge", "swiss-franc"]],
    ["circle-swiss-franc", ["circle", "swiss-franc"]],
    ["badge-turkish-lira", ["badge", "turkish-lira"]],
    ["circle-turkish-lira", ["circle", "turkish-lira"]],
    ["badge-bitcoin", ["badge", "bitcoin"]],
    ["circle-bitcoin", ["circle", "bitcoin"]],
    ["key-square", ["square", "key"]],
    ["badge-exclamation-point", ["badge", "exclamation-point"]],
    ["badge-info", ["badge", "info"]],
    ["circle-exclamation-point", ["circle", "exclamation-point"]],
    ["circle-check", ["circle", "check"]],
    ["circle-x", ["circle", "x"]],
    ["info", ["circle", "info"]],
    ["octagon-exclamation-point", ["octagon", "exclamation-point"]],
    ["octagon-x", ["octagon", "x"]],
    ["circle-arrow-down", ["circle", "arrow-down"]],
    ["circle-arrow-left", ["circle", "arrow-left"]],
    ["circle-arrow-right", ["circle", "arrow-right"]],
    ["circle-arrow-up", ["circle", "arrow-up"]],
    ["circle-dollar-sign", ["circle", "dollar-sign"]],
    ["circle-equal", ["circle", "equal"]],
    ["circle-euro", ["circle", "euro"]],
    ["circle-minus", ["circle", "minus"]],
    ["circle-plus", ["circle", "plus"]],
    ["circle-power", ["circle", "power"]],
    ["circle-star", ["circle", "star"]],
    ["diamond-minus", ["diamond", "minus"]],
    ["diamond-plus", ["diamond", "plus"]],
    ["octagon-minus", ["octagon", "minus"]],
    ["square-activity", ["square", "activity"]],
    ["square-asterisk", ["square", "asterisk"]],
    ["square-check", ["square", "check"]],
    ["square-code", ["square", "code"]],
    ["square-dashed-kanban", ["square-dashed", "kanban"]],
    ["square-dashed-search", ["square-dashed", "search"]],
    ["square-equal", ["square", "equal"]],
    ["square-library", ["square", "library"]],
    ["square-menu", ["square", "menu"]],
    ["square-minus", ["square", "minus"]],
    ["square-pen", ["square", "pen"]],
    ["square-pi", ["square", "pi"]],
    ["square-plus", ["square", "plus"]],
    ["square-power", ["square", "power"]],
    ["square-radical", ["square", "radical"]],
    ["square-scissors", ["square", "scissors"]],
    ["square-bottom-dashed-scissors", ["square-dashed-bottom", "scissors"]],
    ["square-sigma", ["square", "sigma"]],
    ["square-star", ["square", "star"]],
    ["square-terminal", ["square", "terminal"]],
    ["square-x", ["square", "x"]],
    ["circle-question-mark", ["circle", "question-mark"]],
    ["circle-heart", ["circle", "heart"]],
    ["circle-arrow-up-right", ["circle", "arrow-up-right"]],
    ["circle-arrow-up-left", ["circle", "arrow-up-left"]],
    ["circle-arrow-down-right", ["circle", "arrow-down-right"]],
    ["circle-arrow-down-left", ["circle", "arrow-down-left"]],
    ["circle-lock", ["circle", "lock"]],
    ["circle-pen", ["circle", "pen"]],
    ["circle-code", ["circle", "code"]],
    ["circle-terminal", ["circle", "terminal"]],
    ["square-question-mark", ["square", "question-mark"]],
    ["square-heart", ["square", "heart"]],
    ["square-lock", ["square", "lock"]],
    ["square-dollar-sign", ["square", "dollar-sign"]],
    ["square-euro", ["square", "euro"]],
    ["badge-star", ["badge", "star"]],
    ["badge-heart", ["badge", "heart"]],
    ["badge-pause", ["badge", "pause"]],
    ["badge-play", ["badge", "play"]],
    ["badge-power", ["badge", "power"]],
    ["badge-equal", ["badge", "equal"]],
    ["badge-divide", ["badge", "divide"]],
    ["badge-arrow-up", ["badge", "arrow-up"]],
    ["badge-arrow-down", ["badge", "arrow-down"]],
    ["badge-arrow-left", ["badge", "arrow-left"]],
    ["badge-arrow-right", ["badge", "arrow-right"]],
    ["badge-arrow-up-right", ["badge", "arrow-up-right"]],
    ["badge-arrow-up-left", ["badge", "arrow-up-left"]],
    ["badge-arrow-down-right", ["badge", "arrow-down-right"]],
    ["badge-arrow-down-left", ["badge", "arrow-down-left"]],
    ["badge-chevron-up", ["badge", "chevron-up"]],
    ["badge-chevron-down", ["badge", "chevron-down"]],
    ["badge-chevron-left", ["badge", "chevron-left"]],
    ["badge-chevron-right", ["badge", "chevron-right"]],
    ["badge-user", ["badge", "user"]],
    ["badge-lock", ["badge", "lock"]],
    ["badge-pen", ["badge", "pen"]],
    ["badge-code", ["badge", "code"]],
    ["badge-terminal", ["badge", "terminal"]],
    ["badge-slash", ["badge", "diagonal"]],
    ["octagon-plus", ["octagon", "plus"]],
    ["octagon-check", ["octagon", "check"]],
    ["octagon-question-mark", ["octagon", "question-mark"]],
    ["octagon-star", ["octagon", "star"]],
    ["octagon-heart", ["octagon", "heart"]],
    ["octagon-play", ["octagon", "play"]],
    ["octagon-power", ["octagon", "power"]],
    ["octagon-equal", ["octagon", "equal"]],
    ["octagon-divide", ["octagon", "divide"]],
    ["octagon-percent", ["octagon", "percent"]],
    ["octagon-arrow-up", ["octagon", "arrow-up"]],
    ["octagon-arrow-down", ["octagon", "arrow-down"]],
    ["octagon-arrow-left", ["octagon", "arrow-left"]],
    ["octagon-arrow-right", ["octagon", "arrow-right"]],
    ["octagon-arrow-up-right", ["octagon", "arrow-up-right"]],
    ["octagon-arrow-up-left", ["octagon", "arrow-up-left"]],
    ["octagon-arrow-down-right", ["octagon", "arrow-down-right"]],
    ["octagon-arrow-down-left", ["octagon", "arrow-down-left"]],
    ["octagon-chevron-up", ["octagon", "chevron-up"]],
    ["octagon-chevron-down", ["octagon", "chevron-down"]],
    ["octagon-chevron-left", ["octagon", "chevron-left"]],
    ["octagon-chevron-right", ["octagon", "chevron-right"]],
    ["octagon-user", ["octagon", "user"]],
    ["octagon-lock", ["octagon", "lock"]],
    ["octagon-pen", ["octagon", "pen"]],
    ["octagon-code", ["octagon", "code"]],
    ["octagon-terminal", ["octagon", "terminal"]],
    ["octagon-slash", ["octagon", "diagonal"]],
    ["octagon-dollar-sign", ["octagon", "dollar-sign"]],
    ["octagon-euro", ["octagon", "euro"]],
    ["diamond-x", ["diamond", "x"]],
    ["diamond-check", ["diamond", "check"]],
    ["diamond-exclamation-point", ["diamond", "exclamation-point"]],
    ["diamond-question-mark", ["diamond", "question-mark"]],
    ["diamond-star", ["diamond", "star"]],
    ["diamond-heart", ["diamond", "heart"]],
    ["diamond-pause", ["diamond", "pause"]],
    ["diamond-play", ["diamond", "play"]],
    ["diamond-power", ["diamond", "power"]],
    ["diamond-equal", ["diamond", "equal"]],
    ["diamond-divide", ["diamond", "divide"]],
    ["diamond-arrow-up", ["diamond", "arrow-up"]],
    ["diamond-arrow-down", ["diamond", "arrow-down"]],
    ["diamond-arrow-left", ["diamond", "arrow-left"]],
    ["diamond-arrow-right", ["diamond", "arrow-right"]],
    ["diamond-arrow-up-right", ["diamond", "arrow-up-right"]],
    ["diamond-arrow-up-left", ["diamond", "arrow-up-left"]],
    ["diamond-arrow-down-right", ["diamond", "arrow-down-right"]],
    ["diamond-arrow-down-left", ["diamond", "arrow-down-left"]],
    ["diamond-chevron-up", ["diamond", "chevron-up"]],
    ["diamond-chevron-down", ["diamond", "chevron-down"]],
    ["diamond-chevron-left", ["diamond", "chevron-left"]],
    ["diamond-chevron-right", ["diamond", "chevron-right"]],
    ["diamond-user", ["diamond", "user"]],
    ["diamond-lock", ["diamond", "lock"]],
    ["diamond-pen", ["diamond", "pen"]],
    ["diamond-code", ["diamond", "code"]],
    ["diamond-terminal", ["diamond", "terminal"]],
    ["diamond-slash", ["diamond", "diagonal"]],
    ["diamond-dollar-sign", ["diamond", "dollar-sign"]],
    ["diamond-euro", ["diamond", "euro"]],
    ["circle-letter-a", ["circle", "letter-a"]],
    ["circle-letter-b", ["circle", "letter-b"]],
    ["circle-letter-c", ["circle", "letter-c"]],
    ["circle-letter-d", ["circle", "letter-d"]],
    ["circle-letter-e", ["circle", "letter-e"]],
    ["circle-letter-f", ["circle", "letter-f"]],
    ["circle-letter-g", ["circle", "letter-g"]],
    ["circle-letter-h", ["circle", "letter-h"]],
    ["circle-letter-i", ["circle", "letter-i"]],
    ["circle-letter-j", ["circle", "letter-j"]],
    ["circle-letter-k", ["circle", "letter-k"]],
    ["circle-letter-l", ["circle", "letter-l"]],
    ["circle-letter-m", ["circle", "letter-m"]],
    ["circle-letter-n", ["circle", "letter-n"]],
    ["circle-letter-o", ["circle", "letter-o"]],
    ["circle-letter-p", ["circle", "letter-p"]],
    ["circle-letter-q", ["circle", "letter-q"]],
    ["circle-letter-r", ["circle", "letter-r"]],
    ["circle-letter-s", ["circle", "letter-s"]],
    ["circle-letter-t", ["circle", "letter-t"]],
    ["circle-letter-u", ["circle", "letter-u"]],
    ["circle-letter-v", ["circle", "letter-v"]],
    ["circle-letter-w", ["circle", "letter-w"]],
    ["circle-letter-x", ["circle", "letter-x"]],
    ["circle-letter-y", ["circle", "letter-y"]],
    ["circle-letter-z", ["circle", "letter-z"]],
    ["circle-chevrons-down", ["circle", "chevrons-down"]],
    ["circle-chevrons-left", ["circle", "chevrons-left"]],
    ["circle-chevrons-right", ["circle", "chevrons-right"]],
    ["circle-chevrons-up", ["circle", "chevrons-up"]],
    ["circle-list", ["circle", "list"]],
    ["square-letter-a", ["square", "letter-a"]],
    ["square-letter-b", ["square", "letter-b"]],
    ["square-letter-c", ["square", "letter-c"]],
    ["square-letter-d", ["square", "letter-d"]],
    ["square-letter-e", ["square", "letter-e"]],
    ["square-letter-f", ["square", "letter-f"]],
    ["square-letter-g", ["square", "letter-g"]],
    ["square-letter-h", ["square", "letter-h"]],
    ["square-letter-i", ["square", "letter-i"]],
    ["square-letter-j", ["square", "letter-j"]],
    ["square-letter-k", ["square", "letter-k"]],
    ["square-letter-l", ["square", "letter-l"]],
    ["square-letter-m", ["square", "letter-m"]],
    ["square-letter-n", ["square", "letter-n"]],
    ["square-letter-o", ["square", "letter-o"]],
    ["square-letter-p", ["square", "letter-p"]],
    ["square-letter-q", ["square", "letter-q"]],
    ["square-letter-r", ["square", "letter-r"]],
    ["square-letter-s", ["square", "letter-s"]],
    ["square-letter-t", ["square", "letter-t"]],
    ["square-letter-u", ["square", "letter-u"]],
    ["square-letter-v", ["square", "letter-v"]],
    ["square-letter-w", ["square", "letter-w"]],
    ["square-letter-x", ["square", "letter-x"]],
    ["square-letter-y", ["square", "letter-y"]],
    ["square-letter-z", ["square", "letter-z"]],
    ["square-chevrons-down", ["square", "chevrons-down"]],
    ["square-chevrons-left", ["square", "chevrons-left"]],
    ["square-chevrons-right", ["square", "chevrons-right"]],
    ["square-chevrons-up", ["square", "chevrons-up"]],
    ["square-list", ["square", "list"]],
];

/** How a derived icon is made from its base. */
export type Recipe =
    | { readonly kind: "alias"; readonly base: string }
    | { readonly kind: "turn"; readonly base: string; readonly transform: string }
    | { readonly kind: "off"; readonly base: string; readonly slash: Slash }
    | { readonly kind: "dot"; readonly base: string }
    | { readonly kind: "corner"; readonly base: string; readonly mark: string }
    | { readonly kind: "inside"; readonly base: string; readonly mark: string }
    | { readonly kind: "frame"; readonly base: string; readonly mark: string };

/** A derived icon: one recipe that draws it from its base icon and a mark. */
export class Rule {
    /** The recipe. */
    readonly recipe: Recipe;

    /** Create a rule from its recipe. */
    constructor(recipe: Recipe) {
        this.recipe = recipe;
    }

    /** Draw the icon's source body from the bodies of the icons it builds on. */
    draw(body: (name: string) => string): string {
        const { recipe } = this;
        const base = body(recipe.base);

        // draw the base as it is
        if (recipe.kind === "alias") {
            return base;
        }
        // place the base under a transform
        else if (recipe.kind === "turn") {
            return `<g transform="${recipe.transform}">${base}</g>`;
        }
        // cross the base out
        else if (recipe.kind === "off") {
            const { from, to } = SLASHES[recipe.slash];
            const carved = Figure.read(base).carve(Region.along(from, to, SLASH_CLEAR), 0);

            return `${carved.toString()}<path d="${line(from, to)}"/>`;
        }
        // clear the corner and set a solid dot there
        else if (recipe.kind === "dot") {
            const carved = Figure.read(base).carve(Region.around(DOT.center, DOT.clear), ISLAND);

            return `${carved.toString()}<path d="${circle(...DOT.center, DOT.radius)}" fill="currentColor" stroke="none"/>`;
        }
        // clear the corner and set the mark there
        else if (recipe.kind === "corner") {
            const carved = Figure.read(base).carve(
                Region.around(CORNER.center, CORNER.clear),
                ISLAND,
            );

            return (
                carved.toString() + placed(markOf(recipe.mark, body), CORNER.center, CORNER_SCALE)
            );
        }
        // set the mark inside its container or frame, clearing room for it when it asks
        else {
            const { center, scale, clear } = inner(recipe);
            const cleared =
                clear === 0
                    ? base
                    : Figure.read(base).carve(Region.around(center, clear), ISLAND).toString();

            return cleared + placed(markOf(recipe.mark, body), center, scale);
        }
    }

    /** Draw the icon's filled version from its base's, or none when its base has none. */
    fill(
        filled: (name: string) => string | undefined,
        body: (name: string) => string,
        mask: string,
    ): string | undefined {
        const { recipe } = this;
        const base = filled(recipe.base);

        // draw none without a filled base, else the base as it is for an alias
        if (base === undefined || recipe.kind === "alias") {
            return base;
        }
        // place the base under a transform
        else if (recipe.kind === "turn") {
            return `<g transform="${recipe.transform}">${base}</g>`;
        }
        // clear the slash's band out of the base and draw the slash
        else if (recipe.kind === "off") {
            const { from, to } = SLASHES[recipe.slash];
            const band = `<path d="${bandOf(from, to, SLASH_CLEAR)}" fill="#000" stroke="none"/>`;

            return `${behind(base, mask, band)}<path d="${line(from, to)}"/>`;
        }
        // clear the corner out of the base and set a solid dot there
        else if (recipe.kind === "dot") {
            const disc = `<path d="${circle(...DOT.center, DOT.clear)}" fill="#000" stroke="none"/>`;

            return `${behind(base, mask, disc)}<path d="${circle(...DOT.center, DOT.radius)}" fill="currentColor" stroke="none"/>`;
        }
        // clear the corner out of the base and set the mark there
        else if (recipe.kind === "corner") {
            const disc = `<path d="${circle(...CORNER.center, CORNER.clear)}" fill="#000" stroke="none"/>`;

            return (
                behind(base, mask, disc) +
                placed(markOf(recipe.mark, body), CORNER.center, CORNER_SCALE)
            );
        }
        // cut the mark out of the filled container or frame
        else {
            const { center, scale } = inner(recipe);
            const mark = black(placed(markOf(recipe.mark, body), center, scale));

            return `${Figure.mask(mask, mark)}<g mask="url(#${mask})">${base}</g>`;
        }
    }
}

/** The derived core icons by name, each with the rule that draws it. */
export const RULES: ReadonlyMap<string, Rule> = new Map(
    [
        ...ALIASES.map(([name, base]) => [name, { kind: "alias", base }] as const),
        ...TURNS.map(
            ([name, [base, transform]]) => [name, { kind: "turn", base, transform }] as const,
        ),
        ...OFF.map((base) => [`${base}-off`, { kind: "off", base, slash: "falling" }] as const),
        ...OFF_RISING.map(
            (base) => [`${base}-off`, { kind: "off", base, slash: "rising" }] as const,
        ),
        ...DOTS.map((base) => [`${base}-dot`, { kind: "dot", base }] as const),
        ...CORNER_MARKS.map(
            ([name, [base, mark]]) => [name, { kind: "corner", base, mark }] as const,
        ),
        ...INSIDE_MARKS.map(
            ([name, [base, mark]]) => [name, { kind: "inside", base, mark }] as const,
        ),
        ...FRAMED_MARKS.map(
            ([name, [base, mark]]) => [name, { kind: "frame", base, mark }] as const,
        ),
    ].map(([name, recipe]: readonly [string, Recipe]) => [name, new Rule(recipe)] as const),
);

/** Read where a mark sits inside a container or frame, and the radius it clears. */
function inner(recipe: Extract<Recipe, { readonly kind: "inside" | "frame" }>): {
    readonly center: Point;
    readonly scale: number;
    readonly clear: number;
} {
    // sit where the container or frame declares
    const container = CONTAINERS[recipe.base];
    if (container !== undefined) {
        return container;
    }
    // sit inside any other frame at its center
    else if (recipe.kind === "frame") {
        return { center: [12, 12], scale: FRAME_SCALE, clear: 0 };
    }
    // refuse a base that is neither
    else {
        throw new TypeError(`icon '${recipe.base}' is not a container`);
    }
}

/** Draw a filled base under a mask hiding what the cover's shapes cover. */
function behind(base: string, mask: string, cover: string): string {
    return `${Figure.mask(mask, cover)}<g mask="url(#${mask})">${base}</g>`;
}

/** Recolor a drawn mark in black for a mask, dropping its fill roles. */
function black(drawn: string): string {
    const plain = drawn
        .replaceAll(/ data-fill="[^"]*"/gu, "")
        .replaceAll('fill="currentColor"', 'fill="#000"');

    return `<g stroke="#000">${plain}</g>`;
}

/** Write the path data of a band of a half width along a line, as a closed rectangle. */
function bandOf(from: Point, to: Point, half: number): string {
    // find the unit direction and its normal
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const [dx, dy] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
    const [nx, ny] = [-dy * half, dx * half];

    // extend the band past both ends by its half width
    const start: Point = [from[0] - dx * half, from[1] - dy * half];
    const end: Point = [to[0] + dx * half, to[1] + dy * half];
    const corners = [
        [start[0] + nx, start[1] + ny],
        [end[0] + nx, end[1] + ny],
        [end[0] - nx, end[1] - ny],
        [start[0] - nx, start[1] - ny],
    ];

    return `M${corners.map(([x = 0, y = 0]) => `${round(x)} ${round(y)}`).join("L")}Z`;
}

/** Read a mark's source body: one of the marks above, or another icon's body. */
function markOf(name: string, body: (name: string) => string): string {
    return MARKS[name] ?? body(name);
}

/** Draw a mark scaled about its center and moved to a point, its solid points kept at full size. */
function placed(drawn: string, center: Point, scale: number): string {
    // split the mark's points from its other shapes
    const figure = Figure.read(drawn);
    const rest = new Figure(figure.shapes.filter((shape) => !isPoint(shape)));
    const points = figure.shapes
        .filter((shape) => isPoint(shape))
        .flatMap((shape) => shape.path.subpaths.map((subpath) => new Path([subpath]).center()));

    // scale the rest about the center, and redraw each point at its new place
    const [x, y] = center;
    const scaled = `<g transform="translate(${String(x)} ${String(y)}) scale(${String(scale)}) translate(-12 -12)">${rest.toString()}</g>`;
    const dots = points.map(([px, py]) =>
        circle(x + (px - 12) * scale, y + (py - 12) * scale, POINT_RADIUS),
    );

    return (
        scaled +
        (dots.length === 0 ? "" : `<path d="${dots.join("")}" fill="currentColor" stroke="none"/>`)
    );
}

/** Whether a shape is a solid point, small enough to stay full size inside a frame. */
function isPoint(shape: Shape): boolean {
    return shape.isSolid && shape.path.extent() <= POINT_EXTENT;
}

/** Write a number rounded to hundredths. */
function round(value: number): string {
    return String(Math.round(value * 100) / 100);
}

/** Write a circle as path data in two arcs, numbers rounded to hundredths. */
function circle(x: number, y: number, radius: number): string {
    return `M${round(x + radius)} ${round(y)}a${round(radius)} ${round(radius)} 0 1 1 ${round(-2 * radius)} 0a${round(radius)} ${round(radius)} 0 1 1 ${round(2 * radius)} 0Z`;
}

/** Write a straight line as path data, numbers rounded to hundredths. */
function line(from: Point, to: Point): string {
    return `M${round(from[0])} ${round(from[1])}L${round(to[0])} ${round(to[1])}`;
}
