import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Copy a picture of the screen with the drawing. */
export const copyPicture = defineAction({
    name: "overlay.copy",
    title: t.context("action")`Copy picture`,
    icon: "clipboard-copy",
    category: t.context("title")`Drawing`,
    keybinding: "mod+shift+c",
});

/** Save a picture of the screen with the drawing. */
export const savePicture = defineAction({
    name: "overlay.save",
    title: t.context("action")`Save picture`,
    icon: "download",
    category: t.context("title")`Drawing`,
    keybinding: "mod+s",
});

/** Remove everything drawn, which Undo brings back. */
export const clearAnnotation = defineAction({
    name: "overlay.clear",
    title: t.context("action")`Clear`,
    icon: "trash-2",
    category: t.context("title")`Drawing`,
});

/** Choose the part of the screen a picture shows. */
export const chooseArea = defineAction({
    name: "overlay.area",
    title: t.context("action")`Choose area`,
    icon: "crop",
    category: t.context("title")`Drawing`,
});

/** Show the whole screen in a picture again. */
export const clearArea = defineAction({
    name: "overlay.area.clear",
    title: t.context("action")`Whole screen`,
    icon: "maximize",
    category: t.context("title")`Drawing`,
});

/** Hide the tools until the next press, such as for the device's own screenshot. */
export const hideTools = defineAction({
    name: "overlay.hide",
    title: t.context("action")`Hide tools`,
    icon: "eye-off",
    category: t.context("title")`Drawing`,
});

/** Stop drawing on the screen. */
export const closeOverlay = defineAction({
    name: "overlay.close",
    title: t.context("action")`Close`,
    icon: "x",
    category: t.context("title")`Drawing`,
});
