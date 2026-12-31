import { brand } from "@destack/theme/brand.stylex";
import { dither } from "@destack/theme/dither";

/** The dark side of the dune, between the signal orange and the night. */
const PLUM = "#4b2136";

/** The points along the ridge from its peak down, where the dark side begins. */
const RIDGE = [
    [1230, 432],
    [1223.3, 452.2],
    [1221.9, 477.9],
    [1225.6, 503.9],
    [1231.1, 529.8],
    [1235.3, 554.6],
    [1235.7, 577.8],
    [1230.4, 598.8],
    [1219.7, 620.4],
    [1201.9, 640.3],
    [1173.7, 661.2],
    [1136.1, 682.2],
    [1090.7, 703.2],
    [1038.7, 724.6],
    [981.3, 747],
    [919.8, 770.8],
    [855.3, 796.6],
    [813.3, 814.4],
] as const;

/** The side of a pixel on the canvas, about nine pixels of the Open Graph banner. */
const PIXEL = 10;

/** The area of the dusk along the ridge. */
const DUSK = { x: 560, y: 440, width: 720, height: 400, pixel: PIXEL } as const;

/** The area where the ring enters the shadow of the planet, up to where it is fully lit. */
const NIGHTFALL = { x: -200, y: 60, width: 900, height: 720, pixel: PIXEL } as const;

/** A traveller on a dune under the planet's own ring, on a canvas wider than every layout. */
export const DUNE = `<path d="M-900 -200H2700V830H-900Z" fill="${brand.space}"/>
<path d="M-142.8 760C134.4 396.2 727.2 185.2 1700 77.8L2700 -32.6V140.5L1700 208C752 272 184 452 -118 760Z" fill="${brand.cream}"/>
<path d="${nightfall()}" fill="${brand.space}"/>
<path d="M-900 712L-10 688C460 680 900 606 1230 432L1260 640L820 830H-900Z" fill="${brand.signal}"/>
<path d="${dusk()}" fill="${PLUM}"/>
<path d="M2700 830V708C2240 702 1940 682 1640 628C1470 598 1330 522 1230 432C1228.9 435.4 1224.6 444.6 1223.3 452.2C1222.0 459.8 1221.5 469.3 1221.9 477.9C1222.3 486.5 1224.1 495.2 1225.6 503.9C1227.1 512.5 1229.5 521.3 1231.1 529.8C1232.7 538.2 1234.5 546.6 1235.3 554.6C1236.1 562.6 1236.5 570.4 1235.7 577.8C1234.9 585.2 1233.1 591.7 1230.4 598.8C1227.7 605.9 1224.5 613.5 1219.7 620.4C1215.0 627.3 1209.6 633.5 1201.9 640.3C1194.2 647.1 1184.7 654.2 1173.7 661.2C1162.7 668.2 1149.9 675.2 1136.1 682.2C1122.3 689.2 1106.9 696.1 1090.7 703.2C1074.5 710.3 1056.9 717.3 1038.7 724.6C1020.5 731.9 1001.1 739.3 981.3 747.0C961.5 754.7 940.8 762.5 919.8 770.8C898.8 779.1 873.0 789.3 855.3 796.6C837.5 803.9 820.3 811.4 813.3 814.4Z" fill="${PLUM}"/>
<g transform="translate(810.5 591.9) scale(0.8)">
<path d="M-34 14L20 -11C52 8 82 34 102 66C62 54 12 38 -34 14Z" fill="${PLUM}"/>
<g transform="translate(0 9)">
<path d="M-9 -84C-13 -58 -20 -28 -40 3C-29 0 -20 -2 -10 -6C2 -11 10 -16 18 -21C20 -44 16 -66 9 -84Z" fill="${brand.cream}"/>
<path d="M-8 -118C2 -113 14 -106 15.6 -94C16.4 -86 13 -79 6 -77H-9C-13 -84 -12 -92 -9 -99C-7 -105 -6.6 -111 -8 -118Z" fill="${brand.cream}"/>
<path d="M9 -102C13.6 -99 15 -93 13.6 -87C12.6 -83 10 -81 7 -81C4.6 -88 5 -96 9 -102Z" fill="${brand.space}"/>
<path d="M-9 -83C-22 -87 -31 -75 -43 -76C-55 -77 -61 -63 -80 -58L-75 -50C-60 -54 -54 -67 -43 -66.5C-30 -66 -22 -76 -10 -73C-2 -70 8 -71 14 -76L12.6 -84C6 -79 -2 -79 -9 -83Z" fill="${brand.signal}"/>
</g>
</g>`;

/** Outline the dark pixels of the ring in the shadow, where at least a quarter stays lit. */
function nightfall(): string {
    return dither.draw(NIGHTFALL, (x, y) => Math.min(0.75, 1 - (x - 150 - (y - 300) * 0.3) / 420));
}

/** Outline the dark pixels that lead to the ridge, over a wider way toward the foot of the dune. */
function dusk(): string {
    return dither.draw(DUSK, (x, y) => {
        // widen the dusk from the peak down, to the width of thirteen pixels
        const width = Math.min(130, Math.max(0, 25 + (y - 470) * 0.42));

        return width === 0 ? 0 : 1 - Math.min(...distances(x, y)) / width;
    });
}

/** Measure the distances from a point to each stretch of the ridge. */
function distances(x: number, y: number): number[] {
    return RIDGE.slice(1).map(([endX, endY], index) => {
        // find the nearest point of the stretch
        const [startX, startY] = RIDGE[index] ?? RIDGE[0];
        const along = { x: endX - startX, y: endY - startY };
        const share =
            ((x - startX) * along.x + (y - startY) * along.y) / (along.x ** 2 + along.y ** 2);
        const nearest = Math.min(1, Math.max(0, share));

        return Math.hypot(x - startX - nearest * along.x, y - startY - nearest * along.y);
    });
}
