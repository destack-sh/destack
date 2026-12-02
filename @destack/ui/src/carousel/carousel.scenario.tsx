import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { carouselTripPhotos } from "./carousel.example.tsx";
import { Carousel } from "./carousel.tsx";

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
