import SwiftUI

/// A box round each face in a photo, with who it is underneath, or a place to drag a box round someone missed.
/// Covers the whole screen, as the photo is fitted to it. The Swift counterpart of `FaceBoxes` and `DrawLayer`
/// in `apps/web/src/people/FaceOverlay.tsx`.
struct FaceLayer: View {
    /// The photo's width over its height.
    let aspect: Double
    let faces: [Face]
    let people: [String: PersonSummary]
    let drawing: Bool
    let onFace: (Face) -> Void
    /// A box drawn, in fractions of the photo.
    let onBox: (CGRect) -> Void

    /// Smaller than this, as a fraction of the photo, and a drag was a slip rather than a box.
    static let smallestBox = 0.015

    @State private var start: CGPoint?
    @State private var dragged: CGRect?

    var body: some View {
        GeometryReader { proxy in
            let photo = Self.fitted(aspect: aspect, in: proxy.size)
            ZStack(alignment: .topLeading) {
                if drawing {
                    drawLayer(photo)
                } else {
                    ForEach(faces) { face in
                        box(face, in: photo)
                    }
                }
            }
        }
    }

    /// Where a picture of this shape sits when fitted to the screen, as the photo is.
    static func fitted(aspect: Double, in size: CGSize) -> CGRect {
        guard aspect > 0, size.width > 0, size.height > 0 else { return .zero }
        let fitted = size.width / size.height > aspect
            ? CGSize(width: size.height * aspect, height: size.height)
            : CGSize(width: size.width, height: size.width / aspect)
        return CGRect(x: (size.width - fitted.width) / 2, y: (size.height - fitted.height) / 2, width: fitted.width, height: fitted.height)
    }

    private func onScreen(_ box: CGRect, in photo: CGRect) -> CGRect {
        CGRect(
            x: photo.minX + box.minX * photo.width,
            y: photo.minY + box.minY * photo.height,
            width: box.width * photo.width,
            height: box.height * photo.height
        )
    }

    private func box(_ face: Face, in photo: CGRect) -> some View {
        let frame = onScreen(face.box, in: photo)
        let person = face.personID.flatMap { people[$0] }
        // A group nobody has named yet is still a stranger here.
        let name = person.map { $0.name.isEmpty ? nil : $0.name } ?? nil
        let unsure = face.isUnsure && name != nil
        return Button {
            onFace(face)
        } label: {
            RoundedRectangle(cornerRadius: 3)
                .strokeBorder(name == nil ? Theme.paper : Theme.label, style: StrokeStyle(lineWidth: 2, dash: name == nil ? [5, 4] : []))
                .background(RoundedRectangle(cornerRadius: 3).strokeBorder(Theme.ink.opacity(0.6), lineWidth: 4))
                .contentShape(Rectangle())
                .frame(width: max(frame.width, 24), height: max(frame.height, 24))
                .overlay(alignment: .bottom) {
                    Text((name ?? "Who is this?") + (unsure ? "?" : ""))
                        .font(.brand(.caption, weight: .semibold))
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .foregroundStyle(Theme.ink)
                        .sticker(cornerRadius: 3, fill: name == nil ? Theme.paper : Theme.label, shadow: 1.5)
                        .offset(y: 22)
                }
        }
        .buttonStyle(.plain)
        .position(x: frame.midX, y: frame.midY)
        .accessibilityLabel((name ?? "Who is this?") + (unsure ? ", not yet checked" : ""))
    }

    private func drawLayer(_ photo: CGRect) -> some View {
        let fraction = { (point: CGPoint) in
            CGPoint(
                x: min(1, max(0, (point.x - photo.minX) / photo.width)),
                y: min(1, max(0, (point.y - photo.minY) / photo.height))
            )
        }
        let between = { (a: CGPoint, b: CGPoint) in
            CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
        }
        return Color.black.opacity(0.001)
            .overlay(alignment: .topLeading) {
                if let dragged {
                    let frame = onScreen(dragged, in: photo)
                    RoundedRectangle(cornerRadius: 3)
                        .strokeBorder(Theme.accent, lineWidth: 2)
                        .background(Theme.accent.opacity(0.15), in: RoundedRectangle(cornerRadius: 3))
                        .frame(width: frame.width, height: frame.height)
                        .offset(x: frame.minX, y: frame.minY)
                }
            }
            .gesture(
                DragGesture(minimumDistance: 2)
                    .onChanged { drag in
                        let from = start ?? fraction(drag.startLocation)
                        start = from
                        dragged = between(from, fraction(drag.location))
                    }
                    .onEnded { drag in
                        let drawn = between(start ?? fraction(drag.startLocation), fraction(drag.location))
                        start = nil
                        dragged = nil
                        if drawn.width >= Self.smallestBox, drawn.height >= Self.smallestBox { onBox(drawn) }
                    }
            )
            .accessibilityLabel("Drag a box round the face someone missed")
    }
}
