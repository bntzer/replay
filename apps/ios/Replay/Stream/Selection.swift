import Observation
import SwiftUI

/// Items picked in a grid, to change all at once. The Swift counterpart of `apps/web/src/stream/Selection.tsx`.
@MainActor
@Observable
final class Selection {
    private(set) var active = false
    /// The items picked, in the order they were picked, as they were then, with any tags changed here since.
    private(set) var items: [Item] = []

    var ids: Set<String> { Set(items.map(\.id)) }

    func start() { active = true }

    func stop() {
        active = false
        items = []
    }

    func toggle(_ item: Item) {
        if let index = items.firstIndex(where: { $0.id == item.id }) {
            items.remove(at: index)
        } else {
            items.append(item)
        }
    }

    func clear() { items = [] }

    func drop(_ ids: [String]) {
        items.removeAll { ids.contains($0.id) }
    }

    /// Keeps the picked items' tags in step with a change made here.
    func retag(add: [String], remove: [String]) {
        items = items.map { item in
            let tags = Set(item.tags.filter { !remove.contains($0) } + add).sorted()
            return Item(
                id: item.id,
                kind: item.kind,
                takenAt: item.takenAt,
                datePrecision: item.datePrecision,
                bucket: item.bucket,
                event: item.event,
                caption: item.caption,
                width: item.width,
                height: item.height,
                durationSec: item.durationSec,
                live: item.live,
                original: item.original,
                uploadedBy: item.uploadedBy,
                people: item.people,
                tags: tags
            )
        }
    }
}

/// Along the bottom while picking: what can be done to all the picked items at once.
struct SelectionBar: View {
    let selection: Selection
    /// Says what was done, for the note that offers to undo it.
    let onDone: (EditDone) -> Void

    @Environment(LibraryModel.self) private var library
    @State private var sheet: Sheet?
    @State private var confirmingDelete = false
    @State private var busy = false
    @State private var errorMessage: String?

    private enum Sheet: String, Identifiable {
        case tags, dates
        var id: String { rawValue }
    }

    var body: some View {
        let count = selection.items.count
        VStack(spacing: 8) {
            if let errorMessage { ErrorNote(message: errorMessage) }
            HStack(spacing: 10) {
                Text(count == 0 ? "Tap photos and videos to pick them." : "\(plural(count, "item")) picked")
                    .font(.brand(.subheadline, weight: .medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.updatesFrequently)
                if count > 0 {
                    Button("Tags") { sheet = .tags }
                    if library.isAdmin {
                        Button("Date") { sheet = .dates }
                            .accessibilityLabel("Date and event")
                        Button(role: .destructive) {
                            confirmingDelete = true
                        } label: {
                            Image(systemName: "trash")
                        }
                        .buttonStyle(StickerButtonStyle(.danger, wide: false))
                        .accessibilityLabel("Delete")
                    }
                }
            }
            .buttonStyle(StickerButtonStyle(wide: false))
            .disabled(busy)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Theme.page.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Theme.ink.frame(height: Theme.line) }
        .confirmationDialog(
            "Delete \(plural(count, "item")) from the library for everyone? This cannot be undone.",
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive, action: remove)
            Button("Keep", role: .cancel) {}
        }
        .sheet(item: $sheet) { which in
            switch which {
            case .tags: SelectionTagsSheet(selection: selection, onDone: onDone)
            case .dates: SelectionDatesSheet(selection: selection, onDone: onDone)
            }
        }
    }

    private func remove() {
        let ids = selection.items.map(\.id)
        busy = true
        errorMessage = nil
        Task {
            do {
                let deleted = try await library.deleteItems(ids)
                selection.drop(ids)
                onDone(EditDone(editIDs: [], message: "Deleted \(plural(deleted, "item"))."))
            } catch {
                errorMessage = failureMessage(error, fallback: "That did not work. Check your connection and try again.")
            }
            busy = false
        }
    }
}

/// Adds a tag to every picked item, or takes one off them all.
private struct SelectionTagsSheet: View {
    let selection: Selection
    let onDone: (EditDone) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var busy = false
    @State private var errorMessage: String?

    /// The tags on the picked items, most common first.
    private var onThem: [(tag: String, count: Int)] {
        var counts: [String: Int] = [:]
        for item in selection.items {
            for tag in item.tags { counts[tag, default: 0] += 1 }
        }
        return counts.map { ($0.key, $0.value) }.sorted { $0.count != $1.count ? $0.count > $1.count : $0.tag < $1.tag }
    }

    private var suggestions: [TagEntry] {
        let typed = Tags.normalize(text)
        guard !typed.isEmpty else { return [] }
        return Array(library.tags.filter { $0.name.hasPrefix(typed) && $0.name != typed }.prefix(6))
    }

    var body: some View {
        let count = selection.items.count
        NavigationStack {
            PaperForm {
                if let errorMessage {
                    Section { ErrorNote(message: errorMessage).listRowInsets(EdgeInsets()) }
                }
                Section {
                    HStack {
                        TextField("Add a tag to all \(plural(count, "item"))", text: $text)
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit { add(Tags.normalize(text)) }
                        Button("Add") { add(Tags.normalize(text)) }
                            .disabled(busy || Tags.normalize(text).isEmpty)
                    }
                    ForEach(suggestions) { tag in
                        Button(tag.name) { add(tag.name) }.foregroundStyle(Theme.pencil)
                    }
                }
                if !onThem.isEmpty {
                    Section("On the picked items") {
                        ForEach(onThem, id: \.tag) { entry in
                            HStack {
                                Text(entry.tag)
                                Spacer()
                                Text(entry.count == count ? "all" : "\(entry.count) of \(count)")
                                    .osd(11, relativeTo: .footnote)
                                    .foregroundStyle(Theme.pencil)
                                Button {
                                    change(add: [], remove: [entry.tag])
                                } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.pencil)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Take “\(entry.tag)” off all of them")
                            }
                        }
                    }
                }
            }
            .disabled(busy)
            .navigationTitle("Tags")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .paperSheet()
        .presentationDetents([.medium, .large])
    }

    private func add(_ tag: String) {
        guard !tag.isEmpty else { return }
        text = ""
        change(add: [tag], remove: [])
    }

    private func change(add: [String], remove: [String]) {
        busy = true
        errorMessage = nil
        Task {
            do {
                let done = try await library.tagItems(selection.items.map(\.id), add: add, remove: remove)
                selection.retag(add: add, remove: remove)
                if let done { onDone(done) }
            } catch {
                errorMessage = failureMessage(error, fallback: "That did not work. Check your connection and try again.")
            }
            busy = false
        }
    }
}

/// Gives every picked item one date, or files them all under one event. Admins only.
private struct SelectionDatesSheet: View {
    let selection: Selection
    let onDone: (EditDone) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var date = ""
    @State private var event = ""
    @State private var busy = false
    @State private var errorMessage: String?

    private var suggestions: [EventEntry] {
        let typed = event.trimmingCharacters(in: .whitespaces).lowercased()
        guard !typed.isEmpty else { return [] }
        return Array(library.events.filter { $0.name.lowercased().contains(typed) && $0.name.lowercased() != typed }.prefix(5))
    }

    var body: some View {
        let typedDate = date.trimmingCharacters(in: .whitespaces)
        let typedEvent = event.trimmingCharacters(in: .whitespaces)
        NavigationStack {
            PaperForm {
                if let errorMessage {
                    Section { ErrorNote(message: errorMessage).listRowInsets(EdgeInsets()) }
                }
                Section {
                    TextField("1990s, 1994, 1994-12 or 1994-12-25", text: $date)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button(typedDate.isEmpty ? "Mark them undated" : "Set the date") {
                        if !typedDate.isEmpty, Dates.parseInput(typedDate) == nil {
                            errorMessage = "That date is not valid. Use 1990s, 1994, 1994-12 or 1994-12-25."
                            return
                        }
                        apply(ItemsChange(date: typedDate), typedDate.isEmpty ? "Marked undated" : "Set the date to \(typedDate)")
                    }
                } header: {
                    Text("Date")
                } footer: {
                    Text("For all \(plural(selection.items.count, "item")).")
                }
                Section("Event") {
                    TextField("Event", text: $event)
                    ForEach(suggestions) { suggestion in
                        Button(suggestion.name) { event = suggestion.name }.foregroundStyle(Theme.pencil)
                    }
                    Button(typedEvent.isEmpty ? "Take them out of their event" : "File them under this event") {
                        apply(
                            ItemsChange(event: .some(typedEvent.isEmpty ? nil : typedEvent)),
                            typedEvent.isEmpty ? "Took out of their event" : "Filed under \(typedEvent)"
                        )
                    }
                }
            }
            .disabled(busy)
            .navigationTitle("Date and event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .paperSheet()
        .presentationDetents([.medium, .large])
    }

    private func apply(_ change: ItemsChange, _ what: String) {
        busy = true
        errorMessage = nil
        Task {
            do {
                let done = try await library.editItems(selection.items.map(\.id), change: change, saying: what)
                onDone(done ?? EditDone(editIDs: [], message: "They already had that."))
                dismiss()
            } catch {
                errorMessage = failureMessage(error, fallback: "That did not work. Check your connection and try again.")
                busy = false
            }
        }
    }
}
