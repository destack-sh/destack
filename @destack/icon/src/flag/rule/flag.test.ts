import { expect, test } from "@destack/test";
import { FLAG_ALIASES } from "../catalog/alias.ts";
import { FLAG_NAMES } from "../catalog/name.ts";
import { FLAG_FRAMES, FLAGS } from "./flag.ts";
import { FLAG_COLORS } from "./sketch.ts";

/** The officially assigned codes of ISO 3166-1 alpha-2. */
const COUNTRIES =
    "ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg eh er es et fi fj fk fm fo fr ga gb gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sj sk sl sm sn so sr ss st sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug um us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw".split(
        " ",
    );

/** The other flags: two unions, Kosovo, and the nations of the United Kingdom. */
const OTHERS = ["eu", "un", "xk", "gb-eng", "gb-sct", "gb-wls"];

/** Read the drawn flags' SVG bodies by code. */
function bodies(): readonly (readonly [code: string, body: string])[] {
    return [...FLAGS].map(([code, flag]) => [code, flag.draw().body] as const);
}

test("name each country's flag once", () => {
    // name every code, each drawn or the flag of another one
    expect(COUNTRIES.length).toBe(249);
    expect(FLAG_NAMES).toEqual([...COUNTRIES, ...OTHERS].toSorted().map((code) => `flag/${code}`));
    expect([...FLAGS.keys(), ...Object.keys(FLAG_ALIASES)].toSorted()).toEqual(
        [...COUNTRIES, ...OTHERS].toSorted(),
    );
});

test("draw another flag for each alias", () => {
    // list the aliases with a drawing of their own, and those of a flag not drawn
    const wrong = Object.entries(FLAG_ALIASES).filter(
        ([alias, code]) => FLAGS.has(alias) || !FLAGS.has(code),
    );

    expect(wrong).toEqual([]);
});

test("color flags from the palette", () => {
    // list the colors outside the palette, apart from the frame's edge and the uncolored groups
    const palette = new Set<string>([...Object.values(FLAG_COLORS), "currentColor", "none"]);
    const stray = bodies().flatMap(([code, body]) =>
        [...body.matchAll(/(?:fill|stroke)="([^"]*)"/gu)]
            .map(([, color = ""]) => color)
            .filter((color) => !palette.has(color))
            .map((color) => [code, color] as const),
    );

    expect(stray).toEqual([]);
});

test("frame each flag", () => {
    // cut and edge every flag with its frame
    const unframed = [...FLAGS].filter(([, flag]) => {
        const { body } = flag.draw();
        const frame = FLAG_FRAMES[flag.frame];

        return (
            !body.startsWith(`<clipPath id="flag">${frame}/></clipPath>`) ||
            !body.endsWith(
                `${frame} stroke="currentColor" stroke-width="1.5" stroke-opacity=".2" vector-effect="non-scaling-stroke"/></g>`,
            )
        );
    });
    expect(unframed.map(([code]) => code)).toEqual([]);

    // frame all but three flags alike
    expect(
        [...FLAGS]
            .filter(([, flag]) => flag.frame !== "common")
            .map(([code, flag]) => [code, flag.frame]),
    ).toEqual([
        ["ch", "square"],
        ["np", "pennants"],
        ["va", "square"],
    ]);
});

test("draw each flag apart from the others", () => {
    // list the flags that look like one before them: only Monaco's, which has Indonesia's stripes
    const seen = new Map<string, string>();
    const alike = bodies().flatMap(([code, body]) => {
        const other = seen.get(body);
        seen.set(body, other ?? code);

        return other === undefined ? [] : [[other, code] as const];
    });

    expect(alike).toEqual([["id", "mc"]]);
});
