import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { INDENT, indentAt } from "../disclosure/indent.ts";

/** The places of a timeline's parts. */
export const places = style.create({
    columns: (template: string): Readonly<Record<string, string>> => ({
        gridTemplateColumns: template,
    }),
    span: (left: number, width: number): Readonly<Record<string, string>> => ({
        insetInlineStart: `${String(left * 100)}%`,
        width: `${String(width * 100)}%`,
    }),
    at: (left: number): Readonly<Record<string, string>> => ({
        insetInlineStart: `${String(left * 100)}%`,
    }),
    before: (left: number): Readonly<Record<string, string>> => ({
        insetInlineEnd: `${String((1 - left) * 100)}%`,
    }),
    mark: (labelWidth: string, share: number): Readonly<Record<string, string>> => ({
        insetInlineStart: `calc(${labelWidth} + (100% - ${labelWidth}) * ${String(share)})`,
    }),
    after: (labelWidth: string): Readonly<Record<string, string>> => ({
        insetInlineStart: labelWidth,
    }),
    track: (labelWidth: string): Readonly<Record<string, string>> => ({
        insetInlineStart: labelWidth,
        width: `calc(100% - ${labelWidth})`,
    }),
    top: (pixels: number): Readonly<Record<string, string>> => ({ top: `${String(pixels)}px` }),
    markSpan: (
        labelWidth: string,
        share: number,
        width: number,
    ): Readonly<Record<string, string>> => ({
        insetInlineStart: `calc(${labelWidth} + (100% - ${labelWidth}) * ${String(share)})`,
        width: `calc((100% - ${labelWidth}) * ${String(width)})`,
    }),
    row: (top: number, pixels: number): Readonly<Record<string, string>> => ({
        transform: `translateY(${String(top)}px)`,
        height: `${String(pixels)}px`,
    }),
    height: (pixels: number): Readonly<Record<string, string>> => ({
        height: `${String(pixels)}px`,
    }),
    inset: (
        gutter: string,
        depth: number,
        labelWidth: string,
    ): Readonly<Record<string, string>> => ({
        insetInlineStart: `calc(${gutter} + ${indentAt(depth, INDENT, labelWidth)})`,
    }),
    trace: (
        left: number,
        width: number,
        top: number,
        mark: string,
    ): Readonly<Record<string, string>> => ({
        insetInlineStart: `${String(left * 100)}%`,
        width: `max(${space[1]}, ${String(width * 100)}%)`,
        top: `${String(top * 100)}%`,
        backgroundColor: mark,
    }),
    fill: (background: string, label: string): Readonly<Record<string, string>> => ({
        backgroundColor: background,
        color: label,
    }),
    fade: (toward: string): Readonly<Record<string, string>> => ({
        maskImage: `linear-gradient(${toward}, black 40%, transparent)`,
    }),
    progress: (done: number, mark: string): Readonly<Record<string, string>> => ({
        width: `${String(done * 100)}%`,
        backgroundColor: `color-mix(in oklab, ${mark} 35%, transparent)`,
    }),
});
