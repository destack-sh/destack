import SwiftUI

/// The mark's planet with a moon on the ring, resting for people who prefer less motion.
struct Planet: View {
    /// The side of the drawing in points: the size of the image, or half in a compact height.
    static func size(in height: UserInterfaceSizeClass?) -> Double {
        height == .compact ? 120 : 240
    }

    /// The height class of the window, compact on a phone on its side.
    @Environment(\.verticalSizeClass) private var height

    /// The drawing units to a side.
    private static let side = 32.0

    /// The radius of the globe with the room around the globe.
    private static let globe = 10.07

    /// The extent of the moon's path to each side, and up and down.
    private static let orbit = CGSize(width: 13.39, height: 3.27)

    /// The tilt of the ring.
    private static let tilt = Angle.degrees(-22)

    /// The radius of the moon.
    private static let moon = 1.4

    /// The seconds of one turn of the moon.
    private static let turn = 12.0

    /// Whether the person prefers less motion.
    @Environment(\.accessibilityReduceMotion) private var isStill

    /// The planet and the moon at the time of each frame.
    var body: some View {
        TimelineView(.animation(paused: isStill)) { timeline in
            let seconds = timeline.date.timeIntervalSinceReferenceDate
            let angle = isStill ? 0.9 : seconds / Planet.turn * 2 * .pi
            ZStack {
                Image("Planet").resizable()
                Canvas { context, size in
                    Planet.draw(angle, in: &context, side: size.width)
                }
            }
        }
        .frame(width: Planet.size(in: height), height: Planet.size(in: height))
        .accessibilityHidden(true)
    }

    /// Draw the moon at an angle of the turn, behind the globe on the far half.
    private static func draw(_ angle: Double, in context: inout GraphicsContext, side: Double) {
        // work in the drawing's units around the globe's centre
        context.scaleBy(x: side / Planet.side, y: side / Planet.side)
        context.translateBy(x: Planet.side / 2, y: Planet.side / 2)
        if sin(angle) < 0 {
            context.clip(to: circle(.zero, radius: globe), options: .inverse)
        }

        // draw the moon on the ring
        context.rotate(by: tilt)
        let centre = CGPoint(x: cos(angle) * orbit.width, y: sin(angle) * orbit.height)
        context.fill(circle(centre, radius: moon + 0.5), with: .color(Color("Space")))
        context.fill(circle(centre, radius: moon), with: .color(Color("Cream")))
    }

    /// Outline a circle.
    private static func circle(_ centre: CGPoint, radius: Double) -> Path {
        Path(
            ellipseIn: CGRect(
                x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius))
    }
}
