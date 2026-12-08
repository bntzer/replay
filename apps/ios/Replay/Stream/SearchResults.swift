import SwiftUI

/// Everything a search finds: people, things, dates and events at once, then moments in videos and the photos themselves.
/// The Swift counterpart of `apps/web/src/stream/SearchResults.tsx`.
struct SearchResults: View {
    let query: String
    let onDate: (String) -> Void
    let onRoute: (Route) -> Void
    /// Searches for something else instead, as for a tag tapped.
    let onQuery: (String) -> Void

    @Environment(LibraryModel.self) private var library
    @State private var results: Results = .idle
    @State private var viewer: ViewerState?

    /// Long enough that a search is not sent for every letter typed. Matches the web app.
    static let typingPause: Duration = .milliseconds(350)

    enum Results: Equatable {
        case idle, loading
        case failed(String)
        case done(SearchAnswer)
    }

    private let columns = [GridItem(.adaptive(minimum: 104), spacing: GridLayout.gap)]

    var body: some View {
        let everyone = People.list(library.people)
        let plan = SearchQuery.parse(query, people: People.list(library.people, hidden: true), tags: library.tags)
        let dates = Array(StreamRules.searchBuckets(StreamRules.listBuckets(library.months, order: .newest), query: query).prefix(36))
        let events = Array(StreamRules.searchEvents(library.events, query: query).prefix(200))
        // Those the query names, then any whose name it could be the start of.
        let named = plan.people.compactMap { library.people[$0] }
        let people = Array((named + People.search(everyone, query: query).filter { !plan.people.contains($0.id) }).prefix(12))
        let tags = matchingTags(plan)
        let answer: SearchAnswer? = if case .done(let answer) = results { answer } else { nil }
        let moments = answer?.moments ?? []
        let nothing = dates.isEmpty && events.isEmpty && people.isEmpty && tags.isEmpty
            && (results == .idle || (answer.map { $0.items.isEmpty && $0.moments.isEmpty } ?? false))

        ScrollView {
            LazyVStack(alignment: .leading, spacing: 26) {
                if !people.isEmpty {
                    section("People") {
                        WrappingLayout(spacing: 8) {
                            ForEach(people) { person in
                                Button {
                                    onRoute(.person(person.id))
                                } label: {
                                    HStack(spacing: 8) {
                                        library.faceImage(person.coverFaceID).frame(width: 30, height: 30)
                                        Text(person.label)
                                        Text(person.count.formatted()).foregroundStyle(.secondary)
                                    }
                                    .font(.subheadline)
                                    .padding(.leading, 4)
                                    .padding(.trailing, 14)
                                    .padding(.vertical, 4)
                                    .background(Theme.surface, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Shows every photo of them")
                            }
                        }
                    }
                }
                if !tags.isEmpty {
                    section("Things") {
                        WrappingLayout(spacing: 8) {
                            ForEach(tags.prefix(12), id: \.self) { tag in
                                Button(tag) { onQuery(tag) }
                                    .font(.subheadline)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 8)
                                    .background(Theme.surface, in: Capsule())
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
                if !dates.isEmpty {
                    section("Dates") { DateChips(dates: dates, onDate: onDate) }
                }
                if !moments.isEmpty {
                    section("Moments in videos") {
                        MomentCards(moments: moments, onOpen: { open($0.item, at: $0.sec, answer: answer) })
                    }
                }
                if !events.isEmpty {
                    section("Events") {
                        VStack(spacing: 0) {
                            ForEach(events) { event in
                                Button {
                                    onRoute(.event(event.name))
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
                                    .padding(.vertical, 10)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Shows everything from this event")
                                Divider()
                            }
                        }
                    }
                }
                if results != .idle {
                    photos(plan: plan, answer: answer)
                }
                if nothing {
                    Text("Nothing matches “\(query)”. Try someone’s name, a place, an occasion, or a year.")
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 60)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 16)
        }
        .scrollDismissesKeyboard(.immediately)
        .task(id: "\(query)|\(plan.narrows)") {
            guard plan.narrows else {
                results = .idle
                return
            }
            results = .loading
            try? await Task.sleep(for: Self.typingPause)
            guard !Task.isCancelled else { return }
            do {
                let answer = try await library.search(query)
                if !Task.isCancelled { results = .done(answer) }
            } catch {
                if !Task.isCancelled {
                    results = .failed(failureMessage(error, fallback: "Could not search the photos. Check your connection and try again."))
                }
            }
        }
        .fullScreenCover(item: $viewer, onDismiss: { library.playback.stop() }) { state in
            ViewerScreen(source: .list(viewable(answer)), state: state, onRoute: onRoute)
                .environment(library)
        }
    }

    /// The tags the query names, then any it could be part of, once each.
    private func matchingTags(_ plan: SearchPlan) -> [String] {
        var tags: [String] = []
        for tag in plan.tags + Tags.search(library.tags, query: query).map(\.name) where !tags.contains(tag) { tags.append(tag) }
        return tags
    }

    /// The photos found, and any video found only by a moment in it, in the order shown.
    private func viewable(_ answer: SearchAnswer?) -> [Item] {
        guard let answer else { return [] }
        let shown = Set(answer.items.map(\.id))
        return answer.items + answer.moments.map(\.item).filter { !shown.contains($0.id) }
    }

    private func open(_ item: Item, at sec: Double? = nil, answer: SearchAnswer?) {
        let state = ViewerState(section: ViewerSource.single, item: item)
        if let sec { state.startAt = (item.id, sec) }
        viewer = state
    }

    @ViewBuilder private func photos(plan: SearchPlan, answer: SearchAnswer?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(SearchQuery.describe(plan, people: library.people, byTag: answer?.method == "tags"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                if let answer, !answer.items.isEmpty {
                    Text("\(answer.items.count.formatted()) found\(answer.method == "picture" ? ", closest first" : ", newest first")")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            switch results {
            case .idle, .loading:
                ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
            case .failed(let message):
                ErrorNote(message: message)
            case .done(let answer):
                if answer.items.isEmpty {
                    Text(answer.method == "picture" ? "None look like that. Photos can only be found this way once they have been analysed." : "None found.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    let context = TileContext(libraryID: library.libraryID, session: library.mediaSession, favorites: library.favorites)
                    LazyVGrid(columns: columns, spacing: GridLayout.gap) {
                        ForEach(answer.items) { item in
                            Button {
                                open(item, answer: answer)
                            } label: {
                                Tile(item: item, context: context).aspectRatio(1, contentMode: .fill)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(item.accessibilityLabel)
                        }
                    }
                    .padding(.horizontal, -16)
                }
            }
        }
    }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }
}

/// Places in videos that answer the search, each opening the video there.
private struct MomentCards: View {
    let moments: [Moment]
    let onOpen: (Moment) -> Void

    @Environment(LibraryModel.self) private var library

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 10) {
                ForEach(moments) { moment in
                    Button {
                        onOpen(moment)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Thumbnail(itemID: moment.item.id, libraryID: library.libraryID, session: library.mediaSession)
                                .frame(width: 176, height: 99)
                                .background(Theme.surface)
                                .overlay(alignment: .bottomTrailing) {
                                    Text(Dates.formatDuration(moment.sec))
                                        .font(.caption2.weight(.medium).monospacedDigit())
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 2)
                                        .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 4))
                                        .foregroundStyle(.white)
                                        .padding(5)
                                }
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                            if moment.isSpeech, let text = moment.text {
                                Text("“\(text)”").font(.caption).lineLimit(2)
                            }
                            Text(Dates.format(moment.item.date)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        .frame(width: 176, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Plays the video from there")
                }
            }
            .padding(.horizontal, 16)
        }
        .padding(.horizontal, -16)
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
