import SwiftUI

/// A place on the rail of years: a year, a decade or "Undated", and the section it leads to.
struct RailMark: Equatable, Identifiable {
    let label: String
    /// The section to jump to.
    let key: String
    var id: String { key }

    /// One mark for each year the sections cover, pointing at the first section of that year.
    static func marks(for sectionKeys: [String]) -> [RailMark] {
        var marks: [RailMark] = []
        for key in sectionKeys {
            let label = StreamRules.markLabel(of: key)
            if marks.last?.label != label { marks.append(RailMark(label: label, key: key)) }
        }
        return marks
    }
}

/// The rail of years down the side. Tap one, or drag along it, to go there.
struct YearRail: View {
    static let width: CGFloat = 34

    let marks: [RailMark]
    /// The label of the mark for what is on screen.
    let active: String?
    let onJump: (String) -> Void

    @State private var lastKey: String?
    @State private var dragging = false

    var body: some View {
        GeometryReader { proxy in
            // On a short screen there is not room for every year, so some become dots.
            let room = max(1, Int(proxy.size.height / 17))
            let step = max(1, Int((Double(marks.count) / Double(room)).rounded(.up)))
            VStack(spacing: 0) {
                ForEach(Array(marks.enumerated()), id: \.element.key) { index, mark in
                    let current = mark.label == active
                    Text(index % step == 0 || current ? Self.short(mark.label) : "·")
                        .font(.custom(current ? "SpaceMono-Bold" : "SpaceMono-Regular", fixedSize: 10))
                        .textCase(.uppercase)
                        .foregroundStyle(current ? Color.white : Theme.pencil)
                        .padding(.horizontal, current ? 3 : 0)
                        .background {
                            if current { Theme.accent.overlay(Rectangle().strokeBorder(Theme.ink, lineWidth: 1)) }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background {
                if dragging { Theme.page.overlay(Capsule().strokeBorder(Theme.ink, lineWidth: 1)).clipShape(Capsule()) }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        dragging = true
                        jump(toHeight: value.location.y, of: proxy.size.height)
                    }
                    .onEnded { _ in
                        dragging = false
                        lastKey = nil
                    }
            )
        }
        .frame(width: Self.width)
        .sensoryFeedback(.selection, trigger: lastKey) { _, new in new != nil }
        .accessibilityElement()
        .accessibilityLabel("Jump to a year")
        .accessibilityValue(active ?? "")
        .accessibilityAdjustableAction { direction in
            guard let index = marks.firstIndex(where: { $0.label == active }) else { return }
            let next = direction == .increment ? index + 1 : index - 1
            if marks.indices.contains(next) { onJump(marks[next].key) }
        }
    }

    private func jump(toHeight y: CGFloat, of height: CGFloat) {
        guard height > 0, !marks.isEmpty else { return }
        let index = Int((y / height * CGFloat(marks.count)).rounded(.down))
        let mark = marks[min(marks.count - 1, max(0, index))]
        if mark.key != lastKey {
            lastKey = mark.key
            onJump(mark.key)
        }
    }

    /// "2009" as it is, "1990s" as "'90s", and "Undated" as a dash: the rail is narrow.
    static func short(_ label: String) -> String {
        if label == "Undated" { return "—" }
        if label.hasSuffix("s"), label.count == 5 { return "’\(label.dropFirst(2))" }
        return label
    }
}
