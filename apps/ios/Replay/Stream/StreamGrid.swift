import SwiftUI
import UIKit

/// Lets the screen around a grid move it.
@MainActor
final class GridController {
    fileprivate weak var coordinator: GridCoordinator?
    /// Somewhere to go as soon as the grid has it, asked for before it did.
    fileprivate var pending: String?

    /// Brings the top of a section to the top of the screen.
    func scroll(toSection key: String) {
        if coordinator?.scroll(toSection: key) != true { pending = key }
    }

    /// Whether the grid has been scrolled past whatever sits above its first section.
    var isPastHeader: Bool { coordinator?.isPastHeader ?? false }
}

/// What the thumbnails need besides the item itself.
struct TileContext: Equatable {
    let libraryID: String
    let session: MediaSession?
    let favorites: Set<String>
    /// The items picked, while picking. Nil otherwise.
    var picked: Set<String>?
    /// For videos, the second to open them at, by item ID: where someone is first seen.
    var jumpTo: [String: Double] = [:]
}

/// The grid of thumbnails. Only the rows on or near the screen exist, however long the library is.
///
/// A collection view rather than a SwiftUI stack because the page must be its full length
/// before most of it has loaded, be jumped about in, and stay put when a month above the
/// screen loads and turns out a different height than was guessed.
struct StreamGrid<Header: View>: UIViewRepresentable {
    let sections: [GridSection]
    /// Changes when the same sections should be laid out afresh: a different order or filter.
    let variant: String
    let context: TileContext
    let controller: GridController
    /// Room kept clear down the trailing edge, for the rail of years.
    var trailingInset: CGFloat = 0
    @ViewBuilder let header: () -> Header
    let onOpen: (Item, _ sectionKey: String) -> Void
    let onEvent: (String) -> Void
    /// Told which sections are on or near the screen, so they can be loaded.
    var onNear: ([String]) -> Void = { _ in }
    /// Told which section is at the top of the screen.
    var onActive: (String?) -> Void = { _ in }

    func makeCoordinator() -> GridCoordinator { GridCoordinator() }

    func makeUIView(context: Context) -> GridCollectionView {
        let coordinator = context.coordinator
        let view = GridCollectionView(frame: .zero, collectionViewLayout: coordinator.layout)
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        // The rail of years does this job.
        view.showsVerticalScrollIndicator = false
        view.keyboardDismissMode = .onDrag
        view.register(UICollectionViewCell.self, forCellWithReuseIdentifier: GridCoordinator.cellID)
        view.dataSource = coordinator
        view.delegate = coordinator
        coordinator.collectionView = view
        view.onWidthChange = { [weak coordinator] in coordinator?.widthChanged() }
        return view
    }

    func updateUIView(_ view: GridCollectionView, context: Context) {
        let coordinator = context.coordinator
        controller.coordinator = coordinator
        coordinator.controller = controller
        coordinator.update(
            sections: sections,
            variant: variant,
            context: self.context,
            trailingInset: trailingInset,
            header: AnyView(header()),
            callbacks: .init(onOpen: onOpen, onEvent: onEvent, onNear: onNear, onActive: onActive)
        )
    }
}

/// Says when its width changes, as it does when the phone is turned, before laying itself out.
final class GridCollectionView: UICollectionView {
    var onWidthChange: (() -> Void)?
    private var lastWidth: CGFloat = 0

    override func layoutSubviews() {
        if bounds.width != lastWidth {
            lastWidth = bounds.width
            onWidthChange?()
        }
        super.layoutSubviews()
    }
}

/// Places whole rows, as worked out by `GridLayout`.
final class RowsLayout: UICollectionViewLayout {
    var grid = GridLayout.empty

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: grid.height)
    }

    private func attributes(_ index: Int) -> UICollectionViewLayoutAttributes {
        let row = grid.rows[index]
        let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
        attributes.frame = CGRect(x: 0, y: row.top, width: grid.width, height: row.height)
        return attributes
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        grid.rows(from: rect.minY, to: rect.maxY).map(attributes)
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        indexPath.item < grid.rows.count ? attributes(indexPath.item) : nil
    }
}

@MainActor
final class GridCoordinator: NSObject, UICollectionViewDataSource, UICollectionViewDelegate {
    static let cellID = "row"

    struct Callbacks {
        var onOpen: (Item, String) -> Void = { _, _ in }
        var onEvent: (String) -> Void = { _ in }
        var onNear: ([String]) -> Void = { _ in }
        var onActive: (String?) -> Void = { _ in }
    }

    let layout = RowsLayout()
    weak var collectionView: UICollectionView?
    weak var controller: GridController?

    private var sections: [GridSection] = []
    private var signature: [GridSection.Signature] = []
    private var variant = ""
    private var context = TileContext(libraryID: "", session: nil, favorites: [])
    private var trailingInset: CGFloat = 0
    private var header = AnyView(EmptyView())
    private var headerHeight: CGFloat = 0
    private var callbacks = Callbacks()
    /// Measures the header, which is as tall as its contents make it.
    private let headerSizer = UIHostingController(rootView: AnyView(EmptyView()))
    private var lastNear: [String] = []
    private var lastActive: String??

    // MARK: Taking in what SwiftUI says

    func update(
        sections: [GridSection],
        variant: String,
        context: TileContext,
        trailingInset: CGFloat,
        header: AnyView,
        callbacks: Callbacks
    ) {
        self.callbacks = callbacks
        self.header = header
        let contextChanged = context != self.context
        self.context = context
        self.trailingInset = trailingInset

        let newSignature = sections.map(\.signature)
        let width = contentWidth
        let newHeaderHeight = measureHeader(width: width)
        if newSignature != signature || variant != self.variant || width != layout.grid.width
            || abs(newHeaderHeight - headerHeight) > 0.5
        {
            self.variant = variant
            apply(sections: sections, signature: newSignature, width: width, headerHeight: newHeaderHeight)
        } else {
            // The same layout, though the items may be newer copies of themselves.
            self.sections = sections
            if contextChanged { reconfigureVisible() } else { reconfigureHeader() }
        }
    }

    private var contentWidth: CGFloat {
        guard let collectionView else { return 0 }
        return max(0, collectionView.bounds.width - trailingInset)
    }

    private func measureHeader(width: CGFloat) -> CGFloat {
        guard width > 0 else { return 0 }
        headerSizer.rootView = header
        let size = headerSizer.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        return size.height.isFinite ? ceil(size.height) : 0
    }

    /// A new width means a new number of columns. Called as the grid is about to lay itself out.
    func widthChanged() {
        let width = contentWidth
        guard width != layout.grid.width, width > 0 else { return }
        apply(
            sections: sections,
            signature: signature,
            width: width,
            headerHeight: measureHeader(width: width),
            settle: false
        )
    }

    /// Lays the grid out afresh, keeping whatever was at the top of the screen where it was.
    private func apply(
        sections: [GridSection],
        signature: [GridSection.Signature],
        width: CGFloat,
        headerHeight: CGFloat,
        settle: Bool = true
    ) {
        guard let collectionView else { return }
        let old = layout.grid
        let viewTop = self.viewTop

        // What is at the top of the screen, as a section and how far into it.
        var held: (key: String, offset: CGFloat)?
        if viewTop > 0, let index = old.section(at: viewTop + 1), index < self.sections.count {
            held = (self.sections[index].key, viewTop - old.sectionTops[index])
        }

        self.sections = sections
        self.signature = signature
        self.headerHeight = headerHeight
        let grid = GridLayout(sections: sections, width: width, headerHeight: headerHeight)
        layout.grid = grid
        collectionView.reloadData()

        var shift: CGFloat = 0
        if let held, let index = sections.firstIndex(where: { $0.key == held.key }) {
            shift = grid.sectionTops[index] + held.offset - viewTop
        }
        // Moving by way of the layout keeps a scroll that is under way going.
        let invalidation = UICollectionViewLayoutInvalidationContext()
        invalidation.contentOffsetAdjustment = CGPoint(x: 0, y: shift)
        invalidation.contentSizeAdjustment = CGSize(width: 0, height: grid.height - old.height)
        layout.invalidateLayout(with: invalidation)
        if settle { collectionView.layoutIfNeeded() }

        if let key = controller?.pending, scroll(toSection: key) { controller?.pending = nil }
        report()
    }

    // MARK: Cells

    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        layout.grid.rows.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: Self.cellID, for: indexPath)
        configure(cell, row: indexPath.item)
        return cell
    }

    private func configure(_ cell: UICollectionViewCell, row index: Int) {
        guard index < layout.grid.rows.count else { return }
        let row = layout.grid.rows[index]
        let grid = layout.grid
        cell.contentConfiguration = UIHostingConfiguration { [header, context, callbacks, sections] in
            switch row.kind {
            case .header:
                header
            case .title(let section):
                SectionTitle(text: sections[section].title)
            case .caption(let section, let group):
                if let entry = sections[section].groups?[group] {
                    GroupCaption(date: entry.date, event: entry.event, onEvent: callbacks.onEvent)
                }
            case .tiles(let section, let group, let range):
                if let entry = sections[section].groups?[group] {
                    TileRow(
                        items: Array(entry.items[range]),
                        size: grid.tile,
                        context: context,
                        onOpen: { callbacks.onOpen($0, sections[section].key) }
                    )
                }
            case .placeholder(let section, let cells):
                PlaceholderRow(cells: cells, size: grid.tile, title: sections[section].title)
            }
        }
        .margins(.all, 0)
    }

    private func reconfigureVisible() {
        guard let collectionView else { return }
        for cell in collectionView.visibleCells {
            if let indexPath = collectionView.indexPath(for: cell) { configure(cell, row: indexPath.item) }
        }
    }

    private func reconfigureHeader() {
        guard let collectionView, headerHeight > 0,
              let cell = collectionView.cellForItem(at: IndexPath(item: 0, section: 0))
        else { return }
        configure(cell, row: 0)
    }

    // MARK: Scrolling

    /// How far the top of the screen is down the page.
    private var viewTop: CGFloat {
        guard let collectionView else { return 0 }
        return collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    }

    var isPastHeader: Bool { viewTop > max(0, headerHeight - 1) }

    /// False when the grid has no such section, or is not on screen yet.
    func scroll(toSection key: String) -> Bool {
        guard let collectionView, collectionView.bounds.height > 0,
              let index = sections.firstIndex(where: { $0.key == key }), index < layout.grid.sectionTops.count
        else { return false }
        let inset = collectionView.adjustedContentInset
        let furthest = max(-inset.top, layout.grid.height - collectionView.bounds.height + inset.bottom)
        let target = min(layout.grid.sectionTops[index] - inset.top, furthest)
        collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: false)
        report()
        return true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        report()
    }

    /// Works out which sections are near the screen and which is at the top of it, and says so when either changes.
    private func report() {
        guard let collectionView, collectionView.bounds.height > 0 else { return }
        let grid = layout.grid
        let viewHeight = collectionView.bounds.height
        let top = viewTop

        let near = grid.sections(from: top - viewHeight, to: top + viewHeight * 2).map { sections[$0].key }
        let active = grid.section(at: top + 1).map { sections[$0].key }
        let (nearChanged, activeChanged) = (near != lastNear, lastActive != .some(active))
        guard nearChanged || activeChanged else { return }
        lastNear = near
        lastActive = .some(active)
        // Not straight away: this may be running while SwiftUI is in the middle of an update.
        DispatchQueue.main.async { [callbacks] in
            if nearChanged { callbacks.onNear(near) }
            if activeChanged { callbacks.onActive(active) }
        }
    }
}

// MARK: Rows

private struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .displayType(.title)
            .foregroundStyle(Theme.ink)
            .lineLimit(1)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .padding(.horizontal, 12)
            .padding(.bottom, 10)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The day, and the event if there is one, above a run of thumbnails.
private struct GroupCaption: View {
    let date: TakenDate
    let event: String?
    let onEvent: (String) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if date.datePrecision == .day, let takenAt = date.takenAt {
                // The month and year are in the section's title above.
                Text(Dates.formatDay(takenAt))
                    .osd(11, relativeTo: .footnote)
                    .foregroundStyle(Theme.ink)
                    .layoutPriority(1)
            }
            if let event {
                Button {
                    onEvent(event)
                } label: {
                    Text(event).lineLimit(1).truncationMode(.tail)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.pencil)
                .accessibilityHint("Shows everything from this event")
            }
        }
        .font(.brand(.subheadline))
        .lineLimit(1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }
}

private struct TileRow: View {
    let items: [Item]
    let size: CGFloat
    let context: TileContext
    let onOpen: (Item) -> Void

    var body: some View {
        HStack(spacing: GridLayout.gap) {
            ForEach(items) { item in
                Button {
                    onOpen(item)
                } label: {
                    Tile(item: item, context: context)
                        .frame(width: size, height: size)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(item.accessibilityLabel)
                .accessibilityAddTraits(context.picked?.contains(item.id) == true ? .isSelected : [])
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct PlaceholderRow: View {
    let cells: Int
    let size: CGFloat
    let title: String

    var body: some View {
        HStack(spacing: GridLayout.gap) {
            ForEach(0..<cells, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 4)
                    .strokeBorder(Theme.ink.opacity(0.35), style: StrokeStyle(lineWidth: Theme.line, dash: [4, 3]))
                    .background(Theme.page.opacity(0.6), in: RoundedRectangle(cornerRadius: 4))
                    .frame(width: size, height: size)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement()
        .accessibilityLabel("Loading \(title)")
    }
}
