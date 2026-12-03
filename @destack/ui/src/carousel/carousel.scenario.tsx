import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { radius, space } from "@destack/theme/tokens.stylex";
import { For } from "@destack/view";
import { Cluster } from "../cluster/index.ts";
import { PICTURES } from "../example/picture.ts";
import {
    Carousel,
    CarouselContent,
    CarouselDots,
    CarouselItem,
    CarouselNext,
    CarouselPlay,
    CarouselPrevious,
} from "./carousel.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The photos of a note about a trip. */
const PHOTOS = [
    { url: PICTURES.alfama, caption: "Alfama at dusk" },
    { url: PICTURES.tram, caption: "Tram 28 on the hill" },
    { url: PICTURES.belem, caption: "Pastries in Belém" },
];

/** The styles of a photo, at 16 by 9, and of a carousel with room for its buttons. */
const styles = style.create({
    carousel: {
        width: `min(32rem, 100% - 2 * ${space[7]})`,
        marginInline: "auto",
    },
    controls: {
        marginBlockStart: space[3],
    },
    photo: {
        display: "block",
        width: "100%",
        aspectRatio: "16 / 9",
        borderRadius: radius[4],
        objectFit: "cover",
    },
});

/** The photos of a note one at a time. */
export const carouselTripPhotos = defineScenario({
    of: Carousel,
    name: "tripPhotos",
    description: t`The photos of a note one at a time.`,
    render: (properties) => (
        <Carousel {...properties} xstyle={styles.carousel}>
            <CarouselContent>
                <For each={PHOTOS}>
                    {(photo) => (
                        <CarouselItem>
                            <img
                                src={photo.url}
                                alt={photo.caption}
                                {...style.attrs(styles.photo)}
                            />
                        </CarouselItem>
                    )}
                </For>
            </CarouselContent>
            <CarouselPrevious />
            <CarouselNext />
        </Carousel>
    ),
    when: [
        {
            set: {
                "aria-label": "Photos",
            },
        },
    ],
});

/** Trip photos that rotate on their own, with a button that stops them and a dot per photo. */
export const carouselTripPhotosRotating = defineScenario({
    of: Carousel,
    name: "tripPhotosRotating",
    description: t`Trip photos that rotate on their own, with a button that stops them and a dot per photo.`,
    render: (properties) => (
        <Carousel {...properties} xstyle={styles.carousel}>
            <CarouselContent>
                <For each={PHOTOS}>
                    {(photo) => (
                        <CarouselItem>
                            <img
                                src={photo.url}
                                alt={photo.caption}
                                {...style.attrs(styles.photo)}
                            />
                        </CarouselItem>
                    )}
                </For>
            </CarouselContent>
            <Cluster space="3" justify="center" xstyle={styles.controls}>
                <CarouselPlay />
                <CarouselDots />
            </Cluster>
        </Carousel>
    ),
    when: [
        {
            set: {
                "aria-label": "Trip photos",
                loop: true,
                autoplay: 5000,
            },
        },
    ],
});

/** Move between slides with the arrow keys. */
export const carouselMoveWithArrowKeys = defineScenario({
    of: Carousel,
    interaction: viewInteraction,
    name: "moveWithArrowKeys",
    description: t`Move to the next and previous slide with the arrow keys, stopping at the ends.`,
    from: carouselTripPhotos,
    parameters: {},
    when: [
        {
            press: "ArrowRight",
            target: { role: "button", name: "Next slide" },
            then: [
                { state: "disabled", of: { role: "button", name: "Previous slide" }, is: false },
                { state: "disabled", of: { role: "button", name: "Next slide" }, is: false },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { state: "disabled", of: { role: "button", name: "Previous slide" }, is: false },
                { state: "disabled", of: { role: "button", name: "Next slide" }, is: true },
            ],
        },
        {
            press: "ArrowRight",
            target: { role: "button", name: "Previous slide" },
            then: [
                { state: "disabled", of: { role: "button", name: "Previous slide" }, is: false },
                { state: "disabled", of: { role: "button", name: "Next slide" }, is: true },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { state: "disabled", of: { role: "button", name: "Previous slide" }, is: false },
                { state: "disabled", of: { role: "button", name: "Next slide" }, is: false },
            ],
        },
    ],
});
