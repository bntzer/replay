import SwiftUI

/// What a search finds: dates to jump to, and events to open.
struct SearchResults: View {
    let query: String
    let onDate: (String) -> Void
    let onEvent: (String) -> Void

    @Environment(LibraryModel.self) private var library

    var body: some View {
        let dates = Array(StreamRules.searchBuckets(StreamRules.listBuckets(library.months, order: .newest), query: query).prefix(36))
        let events = Array(StreamRules.searchEvents(library.events, query: query).prefix(200))

        if dates.isEmpty, events.isEmpty {
            ContentUnavailableView(
                "Nothing matches",
                systemImage: "magnifyingglass",
                description: Text("No events or dates match “\(query)”. Try the name of a trip or an occasion, or a year.")
            )
        } else {
            List {
                if !dates.isEmpty {
                    Section("Dates") {
                        DateChips(dates: dates, onDate: onDate)
                            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                            .listRowBackground(Color.clear)
                    }
                }
                if !events.isEmpty {
                    Section("Events") {
                        ForEach(events) { event in
                            Button {
                                onEvent(event.name)
                            } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 10) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(event.name).fontWeight(.medium).lineLimit(2)
                                        Text(StreamRules.spanLabel(of: event)).font(.footnote).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 8)
                                    Text(event.count.formatted())
                                        .font(.footnote.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(Theme.surface)
                            .accessibilityHint("Shows everything from this event")
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
        }
    }
}

/// Dates as a wrapping run of rounded buttons.
private struct DateChips: View {
    let dates: [BucketCount]
    let onDate: (String) -> Void

    var body: some View {
        WrappingLayout(spacing: 8) {
            ForEach(dates) { entry in
                Button {
                    onDate(entry.bucket)
                } label: {
                    HStack(spacing: 6) {
                        Text(StreamRules.label(of: entry.bucket))
                        Text(entry.count.formatted()).foregroundStyle(.secondary)
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Theme.surface, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Goes to this date")
            }
        }
    }
}

/// Lays views out left to right, starting a new line when one is full.
struct WrappingLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = arrange(subviews, width: width)
        return CGSize(width: width.isFinite ? width : rows.width, height: rows.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let arranged = arrange(subviews, width: bounds.width)
        for (subview, point) in zip(subviews, arranged.points) {
            subview.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: .unspecified)
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (points: [CGPoint], width: CGFloat, height: CGFloat) {
        var points: [CGPoint] = []
        var (x, y, lineHeight, widest): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return (points, widest, y + lineHeight)
    }
}
