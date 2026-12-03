import { Scenario } from "@destack/scenario";
import { carouselTripPhotos } from "../../src/carousel/carousel.scenario.tsx";
import { dialogDefault } from "../../src/dialog/dialog.scenario.tsx";
import { eventCalendarLaunch } from "../../src/event-calendar/event-calendar.scenario.tsx";
import { popoverImageSize } from "../../src/popover/popover.scenario.tsx";
import { resizablePanelGroupNotebookSplit } from "../../src/resizable/resizable.scenario.tsx";
import { sliderWorkingHours } from "../../src/slider/slider.scenario.tsx";
import { sortableLongList } from "../../src/sortable/sortable.scenario.tsx";
import { timelinePlan } from "../../src/timeline/timeline.scenario.tsx";
import { virtualListLog } from "../../src/virtual-list/virtual-list.scenario.tsx";

/** Render a carousel, which reads its slides. */
export function Carousel() {
    return carouselTripPhotos.render?.(Scenario.properties(carouselTripPhotos));
}

/** Render a dialog, which reads its description. */
export function Dialog() {
    return dialogDefault.render?.(Scenario.properties(dialogDefault));
}

/** Render a calendar, which reads the views its view parts offer. */
export function EventCalendar() {
    return eventCalendarLaunch.render?.(Scenario.properties(eventCalendarLaunch));
}

/** Render a popover, which reads its title and description. */
export function Popover() {
    return popoverImageSize.render?.(Scenario.properties(popoverImageSize));
}

/** Render a resizable group, which reads its panels and handles. */
export function Resizable() {
    return resizablePanelGroupNotebookSplit.render?.(
        Scenario.properties(resizablePanelGroupNotebookSplit),
    );
}

/** Render a range slider, which reads its thumbs. */
export function Slider() {
    return sliderWorkingHours.render?.(Scenario.properties(sliderWorkingHours));
}

/** Render a timeline, which reads its columns. */
export function Timeline() {
    return timelinePlan.render?.(Scenario.properties(timelinePlan));
}

/** Render a sortable, which reads its items and its virtual list's window. */
export function Sortable() {
    return sortableLongList.render?.(Scenario.properties(sortableLongList));
}

/** Render a virtual list, which measures lengths by elements. */
export function VirtualList() {
    return virtualListLog.render?.(Scenario.properties(virtualListLog));
}
