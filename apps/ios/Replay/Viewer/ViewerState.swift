import CoreGraphics
import Observation

/// One item, and which stretch of the list it was found in.
struct ViewerPage: Equatable {
    let section: String
    let item: Item
}

/// The list the viewer steps through: sections in the order shown, each loaded on its own.
/// For the stream these are its months. An event or the favourites are one section.
@MainActor
struct ViewerSource {
    /// Section keys in the order they are shown.
    var sections: [String]
    /// A section's items in the order they are shown. Nil until loaded.
    var items: (String) -> [Item]?
    /// False while a section is only what this phone remembers, which may be missing newer items.
    var isFresh: (String) -> Bool = { _ in true }
    /// Asks for these sections to be loaded and kept up to date.
    var want: ([String]) -> Void = { _ in }
    /// Where an item belongs once an edit has filed it on a different page of the stream.
    /// Nil for lists that are not paged that way.
    var sectionForBucket: ((String) -> String)?

    /// Everything in one list, for screens that have it all to hand.
    static let single = "all"

    static func list(_ items: [Item]?, fresh: Bool = true) -> ViewerSource {
        ViewerSource(sections: [single], items: { _ in items }, isFresh: { _ in fresh })
    }

    func page(section: String, itemID: String) -> ViewerPage? {
        items(section)?.first { $0.id == itemID }.map { ViewerPage(section: section, item: $0) }
    }

    /// The sections either side of one, nearest first in each direction.
    func sections(around section: String) -> [String] {
        guard let index = sections.firstIndex(of: section) else { return [section] }
        return [index, index - 1, index + 1].filter { sections.indices.contains($0) }.map { sections[$0] }
    }

    /// The page before (-1) or after (+1) another, carrying on into the next section at either
    /// end. Nil at the very ends, and while the next section is still loading.
    func neighbor(of page: ViewerPage, direction: Int) -> ViewerPage? {
        if let items = items(page.section), let index = items.firstIndex(where: { $0.id == page.item.id }) {
            let next = index + direction
            if items.indices.contains(next) { return ViewerPage(section: page.section, item: items[next]) }
        }
        guard let sectionIndex = sections.firstIndex(of: page.section) else { return nil }
        var index = sectionIndex + direction
        while sections.indices.contains(index) {
            guard let items = items(sections[index]) else { return nil }
            // A section the filter leaves empty is stepped over.
            if let item = direction > 0 ? items.first : items.last {
                return ViewerPage(section: sections[index], item: item)
            }
            index += direction
        }
        return nil
    }
}

/// Someone to mark in an item: in a box drawn on a photo, or in a video at a moment.
struct MarkRequest: Identifiable {
    let item: Item
    var box: CGRect?
    var sec: Double?
    var id: String { "\(item.id)|\(box.map { "\($0)" } ?? "")|\(sec ?? -1)" }
}

/// Which item the viewer is showing, shared between its bars and its pages.
@MainActor
@Observable
final class ViewerState: Identifiable {
    private(set) var section: String
    private(set) var itemID: String
    /// Where it was opened, so the grid behind can follow if it ends up somewhere else.
    let openedSection: String
    /// The bars are out of the way, for looking at a photo.
    var barsHidden = false
    /// The video being played, as against showing its still.
    var playingID: String?
    /// A video to start as soon as it is shown: the one that was tapped to open the viewer.
    var autoplayID: String?
    /// Where to start a video, rather than where it was left: a moment a search found, or where someone is first seen.
    var startAt: (itemID: String, sec: Double)?
    /// Boxes round the faces in the photo being shown, to say who they are.
    var facesShown = false
    /// Dragging across the photo draws a box round someone the detector missed.
    var drawing = false
    /// The faces in the item being shown. Empty until known.
    var faces: [Face] = []
    /// The face being said who it is.
    var faceSheet: Face?
    /// Someone being marked who the detector missed.
    var mark: MarkRequest?
    /// The last item found, kept showing while an edit to it settles.
    @ObservationIgnored var lastShown: Item?

    init(section: String, item: Item) {
        self.section = section
        openedSection = section
        itemID = item.id
        lastShown = item
        autoplayID = item.kind == .video ? item.id : nil
    }

    func show(_ page: ViewerPage) {
        if page.item.id != itemID {
            playingID = nil
            autoplayID = nil
            startAt = nil
            drawing = false
            faces = []
        }
        if page.section != section { section = page.section }
        if page.item.id != itemID { itemID = page.item.id }
    }

    /// Follows an item to the page of the stream an edit moved it to.
    func move(toSection section: String) {
        if section != self.section { self.section = section }
    }
}
