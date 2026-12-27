import { expect, test } from "@destack/test";
import { Locale } from "./locale.ts";
import { Localization } from "../localization/localization.ts";

test("canonicalize language tags", () => {
    expect([Locale.parse("de-at"), Locale.parse("ZH-hant-tw"), Locale.parse("es-419")]).toEqual([
        "de-AT",
        "zh-Hant-TW",
        "es-419",
    ]);
    expect(() => Locale.parse("not a tag")).toThrow(
        new TypeError("not a language tag: 'not a tag'"),
    );
});

test("walk fallback chains", () => {
    expect([
        Locale.fallback("de-AT", "en"),
        Locale.fallback("en-AU", "en"),
        Locale.fallback("en-AT", "en"),
        Locale.fallback("es-MX", "en"),
        Locale.fallback("zh-TW", "en"),
        Locale.fallback("en-US", "en"),
        Locale.fallback("en-US-u-fw-mon", "en"),
        Locale.fallback("en", "en"),
    ]).toEqual([
        ["de-AT", "de", "en"],
        ["en-AU", "en-001", "en"],
        ["en-AT", "en-150", "en-001", "en"],
        ["es-MX", "es-419", "es", "en"],
        ["zh-TW", "zh-Hant", "zh", "en"],
        ["en"],
        ["en"],
        ["en"],
    ]);
});

test("pick the best tag", () => {
    expect([
        Locale.negotiate(["de-AT", "en"], ["fr", "de"]),
        Locale.negotiate(["pt-BR", "de"], ["de", "pt"]),
        Locale.negotiate(["es-MX"], ["es-419", "es"]),
        Locale.negotiate(["ja"], ["fr", "de"]),
        Locale.negotiate(["en-US"], ["de", "en"]),
    ]).toEqual(["de", "pt", "es-419", undefined, "en"]);
});

test("parse Accept-Language", () => {
    expect([
        Locale.accepted("fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5"),
        Locale.accepted("en;q=0.5, de-at, x y, es;q=0"),
        Locale.accepted(""),
    ]).toEqual([["fr-CH", "fr", "en", "de"], ["de-AT", "en"], []]);
});

test("read text direction", () => {
    expect([
        ...["ar-EG", "he", "fa", "de-AT", "sr-Cyrl", "zh-Hant"].map((tag) => Locale.direction(tag)),
        Localization.of("ar", [], { timeZone: "UTC" }).direction,
        Localization.of("en", [], { timeZone: "UTC", direction: "rtl" }).direction,
    ]).toEqual(["rtl", "rtl", "rtl", "ltr", "ltr", "ltr", "rtl", "rtl"]);
});

test("read the locale's week", () => {
    // read the week of seven tags
    const tags = ["en-US", "de-DE", "ar-SA", "hi-IN", "ar", "en-u-rg-gbzzzz", "en-US-u-fw-mon"];

    expect(Object.fromEntries(tags.map((tag) => [tag, Locale.week(tag)]))).toEqual({
        "en-US": { firstDay: 7, weekend: [6, 7], minimalDays: 1 },
        "de-DE": { firstDay: 1, weekend: [6, 7], minimalDays: 4 },
        "ar-SA": { firstDay: 7, weekend: [5, 6], minimalDays: 1 },
        "hi-IN": { firstDay: 7, weekend: [7], minimalDays: 1 },
        ar: { firstDay: 6, weekend: [5, 6], minimalDays: 1 },
        "en-u-rg-gbzzzz": { firstDay: 1, weekend: [6, 7], minimalDays: 4 },
        "en-US-u-fw-mon": { firstDay: 1, weekend: [6, 7], minimalDays: 1 },
    });
});

test("give a tag the region of its time zone", () => {
    expect([
        Locale.regional("en", "Europe/Zurich"),
        Locale.regional("de", "America/New_York"),
        Locale.regional("en-GB", "Europe/Zurich"),
        Locale.regional("en", "UTC"),
    ]).toEqual(["en-CH", "de-US", "en-GB", "en"]);
});
