import CoreGraphics

/// One titled stretch of the grid: a month of the stream, or the part of an event that fell in one.
struct GridSection {
    let key: String
    let title: String
    /// How many items the section holds, known before they load.
    let count: Int
    /// The items as they are captioned. Nil until the section has loaded.
    let groups: [StreamGroup<Item>]?
    /// Changes whenever `groups` does, so two sections can be told apart without comparing every item.
    let stamp: Int

    /// Enough to tell whether the grid must be laid out again.
    var signature: Signature { Signature(key: key, count: count, stamp: groups == nil ? nil : stamp) }

    struct Signature: Equatable {
        let key: String
        let count: Int
        let stamp: Int?
    }
}

/// Where everything in the grid goes. The Swift counterpart of `buildLayout` in `apps/web/src/stream/Grid.tsx`.
///
/// Sections that have not loaded are given the room their item count says they will need,
/// so the page is its full length from the start and the rail of years can jump anywhere in it.
struct GridLayout {
    static let gap: CGFloat = 4
    static let titleHeight: CGFloat = 60
    static let captionHeight: CGFloat = 36

    enum Kind: Equatable {
        /// Whatever the screen puts above the first section.
        case header
        case title(section: Int)
        case caption(section: Int, group: Int)
        /// A row of thumbnails: `items` is the range within the group.
        case tiles(section: Int, group: Int, items: Range<Int>)
        /// A row of blanks standing in for items not loaded yet.
        case placeholder(section: Int, cells: Int)

        var section: Int? {
            switch self {
            case .header: nil
            case .title(let section), .caption(let section, _), .tiles(let section, _, _), .placeholder(let section, _): section
            }
        }
    }

    struct Row: Equatable {
        let kind: Kind
        let top: CGFloat
        let height: CGFloat
    }

    private(set) var rows: [Row] = []
    /// Where each section starts, by its index.
    private(set) var sectionTops: [CGFloat] = []
    private(set) var height: CGFloat = 0
    private(set) var columns = 3
    /// The side of one square thumbnail.
    private(set) var tile: CGFloat = 0
    private(set) var width: CGFloat = 0

    static let empty = GridLayout()

    private init() {}

    /// How many thumbnails fit across. Sized as the web app sizes them.
    static func columns(forWidth width: CGFloat) -> Int {
        let target: CGFloat = width < 640 ? 108 : width < 1280 ? 150 : 176
        return max(3, Int((width + gap) / (target + gap)))
    }

    init(sections: [GridSection], width: CGFloat, headerHeight: CGFloat = 0) {
        self.width = width
        guard width > 0 else { return }
        columns = Self.columns(forWidth: width)
        tile = (width - Self.gap * CGFloat(columns - 1)) / CGFloat(columns)
        let rowHeight = tile + Self.gap

        var top: CGFloat = 0
        func push(_ kind: Kind, _ height: CGFloat) {
            rows.append(Row(kind: kind, top: top, height: height))
            top += height
        }

        if headerHeight > 0 { push(.header, headerHeight) }
        sectionTops.reserveCapacity(sections.count)
        for (index, section) in sections.enumerated() {
            sectionTops.append(top)
            if !section.title.isEmpty { push(.title(section: index), Self.titleHeight) }
            guard let groups = section.groups else {
                var left = section.count
                while left > 0 {
                    push(.placeholder(section: index, cells: min(columns, left)), rowHeight)
                    left -= columns
                }
                continue
            }
            for (groupIndex, group) in groups.enumerated() {
                if group.hasCaption { push(.caption(section: index, group: groupIndex), Self.captionHeight) }
                var start = 0
                while start < group.items.count {
                    let end = min(start + columns, group.items.count)
                    push(.tiles(section: index, group: groupIndex, items: start..<end), rowHeight)
                    start = end
                }
            }
        }
        height = top
    }

    /// Index of the first row that ends below `y`. `rows.count` when there is none.
    func firstRow(endingBelow y: CGFloat) -> Int {
        var low = 0
        var high = rows.count
        while low < high {
            let middle = (low + high) / 2
            if rows[middle].top + rows[middle].height <= y { low = middle + 1 } else { high = middle }
        }
        return low
    }

    /// The rows that show between two heights, as a range of indexes.
    func rows(from top: CGFloat, to bottom: CGFloat) -> Range<Int> {
        let first = firstRow(endingBelow: top)
        var last = first
        while last < rows.count, rows[last].top < bottom { last += 1 }
        return first..<last
    }

    /// The sections with a row between two heights, in order.
    func sections(from top: CGFloat, to bottom: CGFloat) -> [Int] {
        var found: [Int] = []
        for index in rows(from: top, to: bottom) {
            if let section = rows[index].kind.section, found.last != section { found.append(section) }
        }
        return found
    }

    /// The section showing at height `y`, or nil above the first one.
    func section(at y: CGFloat) -> Int? {
        let index = min(firstRow(endingBelow: y), rows.count - 1)
        return index >= 0 ? rows[index].kind.section : nil
    }
}
