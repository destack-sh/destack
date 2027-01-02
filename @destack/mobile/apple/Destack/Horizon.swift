import SwiftUI

/// The surface of the mark's planet from close by, as the sign-in page of the web starts.
struct Horizon: View {
    /// The frames a second, enough for a slow night.
    private static let rate = 20.0

    /// Whether the person prefers less motion.
    @Environment(\.accessibilityReduceMotion) private var isStill

    /// The space, the stars, the moon and the planet at the time of each frame.
    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / Horizon.rate, paused: isStill)) { timeline in
            Canvas(opaque: true) { context, size in
                // draw a fixed time for people who prefer less motion
                let time = isStill ? 0 : timeline.date.timeIntervalSince1970
                let surface = Surface(size: size, time: time)
                context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color("Space")))
                surface.drawStars(in: context)
                surface.drawPlanet(in: context)
            }
        }
        .accessibilityHidden(true)
    }
}

/// The planet in a window at a time.
private struct Surface {
    /// The side of a dark pixel in points, as on the sign-in page of the web.
    private static let pixel = 5.0

    /// The order in which the pixels of a square of four by four turn dark.
    private static let order: [[Double]] = [
        [0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5],
    ]

    /// The seconds in which the night moves there and back.
    private static let day = 36.0

    /// The size of the window.
    private let size: CGSize

    /// The time in seconds.
    private let time: TimeInterval

    /// The top of the planet.
    private let top: Double

    /// The radius of the planet.
    private let radius: Double

    /// The middle of the planet.
    private var center: CGPoint { CGPoint(x: size.width / 2, y: top + radius) }

    /// Place the planet in a window, as on the sign-in page of the web.
    init(size: CGSize, time: TimeInterval) {
        self.size = size
        self.time = time
        self.top = 0.72 * size.height
        self.radius = 1.1 * size.width
    }

    /// Draw stars spread evenly over the space (Roberts' R2 sequence).
    func drawStars(in context: GraphicsContext) {
        let count = Int(size.width * size.height / 3600)
        for index in 1...max(1, count) {
            // place the star, a few larger and brighter than the rest
            let light = pow((Double(index) * 0.618_034).truncatingRemainder(dividingBy: 1), 4)
            let x = (Double(index) * 0.754_877_666).truncatingRemainder(dividingBy: 1)
            let y = (Double(index) * 0.569_840_291).truncatingRemainder(dividingBy: 1)

            // draw the star
            let side = 1 + 1.5 * light
            let star = circle(CGPoint(x: x * size.width, y: y * size.height), radius: side / 2)
            context.fill(
                star, with: .color(Color("Cream").opacity(0.25 + 0.65 * light)))
        }
    }

    /// Draw the moon, then the planet with the night side in dark pixels.
    func drawPlanet(in context: GraphicsContext) {
        // draw the moon above the planet, right of the middle
        let angle = Angle(degrees: 8).radians
        let path = radius + 0.06 * size.height
        let moon = CGPoint(x: center.x + sin(angle) * path, y: center.y - cos(angle) * path)
        let side = min(0.042 * size.width, 0.036 * size.height)
        context.fill(circle(moon, radius: side / 2), with: .color(Color("Cream")))

        // draw the lit planet, and the night over the soft edge
        let globe = circle(center, radius: radius)
        context.fill(globe, with: .color(Color("Signal")))
        var night = context
        night.clip(to: circle(center, radius: radius + 1))
        night.fill(pixels(), with: .color(Color("Space")))
    }

    /// Outline the dark pixels, those beside each other in a row as one.
    private func pixels() -> Path {
        // move the night with the time
        let sway = 0.16 * sin(time / Surface.day * 2 * .pi)
        let columns = Int((size.width / Surface.pixel).rounded(.up))
        let rows = Int((max(0, size.height - top) / Surface.pixel).rounded(.up))

        return Path { path in
            for row in 0..<rows {
                var start: Int?
                for column in 0...columns {
                    // start a run of dark pixels
                    let order = Surface.order[row % 4][column % 4]
                    if column < columns, tone(column, row, sway: sway) > (order + 0.5) / 16 {
                        start = start ?? column
                    }
                    // end the run
                    else if let first = start {
                        path.addRect(
                            CGRect(
                                x: Double(first) * Surface.pixel,
                                y: top + Double(row) * Surface.pixel,
                                width: Double(column - first) * Surface.pixel,
                                height: Surface.pixel))
                        start = nil
                    }
                }
            }
        }
    }

    /// Read how dark a pixel is, from 0 in full light to 1 at night.
    private func tone(_ column: Int, _ row: Int, sway: Double) -> Double {
        // darken across and down around the pixel's middle, from a light at the upper left
        let x = (Double(column) + 0.5) * Surface.pixel
        let y = (Double(row) + 0.5) * Surface.pixel

        return 0.75 * x / size.width + 0.7 * y / (size.height - top) - 0.5 - sway
    }

    /// Outline a circle.
    private func circle(_ center: CGPoint, radius: Double) -> Path {
        Path(
            ellipseIn: CGRect(
                x: center.x - radius, y: center.y - radius, width: 2 * radius, height: 2 * radius))
    }
}
