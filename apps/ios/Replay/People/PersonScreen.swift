import SwiftUI

/// One person's photos and videos, with what is known about them and the ways to put them right.
/// The Swift counterpart of `apps/web/src/people/PersonPage.tsx`.
struct PersonScreen: View {
    let personID: String
    let onRoute: (Route) -> Void
    /// Goes to the person these faces now belong to, in place of this page.
    let onMerged: (String) -> Void

    @Environment(LibraryModel.self) private var library
    @State private var details: PersonDetails?
    @State private var detailsLoaded = false
    @State private var items: [Item]?
    @State private var fresh = false
    @State private var appearances: [String: Double] = [:]
    @State private var sheet: PersonSheet?
    @State private var done: EditDone?

    enum PersonSheet: String, Identifiable {
        case edit, name, merge, review
        var id: String { rawValue }
    }

    private var name: String { details?.name ?? library.people[personID]?.name ?? "" }
    private var label: String { name.isEmpty ? People.unnamed : name }
    private var gone: Bool { detailsLoaded && details == nil }

    var body: some View {
        ItemsScreen(
            title: gone ? "Not found" : detailsLoaded ? label : "",
            subtitle: subtitle,
            items: gone ? [] : items,
            fresh: fresh,
            empty: gone ? "This person is no longer in the library." : "No photos of them yet.",
            onRoute: onRoute,
            jumpTo: appearances,
            extra: details == nil ? nil : AnyView(header)
        )
        .task(id: personID) {
            items = nil
            fresh = false
            detailsLoaded = false
            let listeners = [
                library.listen(toPersonDetails: personID) { found in
                    details = found
                    detailsLoaded = true
                },
                library.listen(toPerson: personID) { found, isFresh in
                    items = found ?? items ?? []
                    fresh = isFresh
                },
                library.listen(toAppearancesOf: personID) { appearances = $0 },
            ]
            defer { listeners.forEach { $0.remove() } }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        }
        .onChange(of: details?.mergedInto) {
            if let into = details?.mergedInto { onMerged(into) }
        }
        .sheet(item: $sheet) { which in
            Group {
                switch which {
                case .edit:
                    if let details {
                        EditPersonSheet(personID: personID, details: details) { done = $0 }
                    }
                case .name:
                    NamePersonSheet(personID: personID, merge: false, onDone: { done = $0 }, onMerged: onMerged)
                case .merge:
                    NamePersonSheet(personID: personID, merge: true, onDone: { done = $0 }, onMerged: onMerged)
                case .review:
                    ReviewFacesSheet(personID: personID, name: label) { done = $0 }
                }
            }
            .environment(library)
        }
        .overlay(alignment: .bottom) {
            if let done { UndoNote(done: done) { self.done = nil } }
        }
    }

    /// "120 photos · born 1980 · also Nana".
    private var subtitle: String {
        [
            library.people[personID].map { plural($0.count, "photo") },
            details?.born.map { "born \($0)" },
            details.flatMap { $0.aliases.isEmpty ? nil : "also \($0.aliases.joined(separator: ", "))" },
            details?.hidden == true ? "hidden" : nil,
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }

    /// Sits in the grid's header, so takes what it needs rather than reading the environment.
    private var header: some View {
        let (session, libraryID, isAdmin, named) = (library.mediaSession, library.libraryID, library.isAdmin, !name.isEmpty)
        return HStack(alignment: .center, spacing: 14) {
            FaceImage(faceID: details?.coverFaceID, libraryID: libraryID, session: session)
                .frame(width: 64, height: 64)
            VStack(alignment: .leading, spacing: 8) {
                if !named {
                    Button("Who is this?") { sheet = .name }
                        .buttonStyle(StickerButtonStyle(.primary, wide: false))
                }
                HStack(spacing: 8) {
                    Button(named ? "Check faces" : "Check these") { sheet = .review }
                    Menu {
                        Button("Edit details", systemImage: "pencil") { sheet = .edit }
                        if named, isAdmin {
                            Button("Merge with someone", systemImage: "arrow.triangle.merge") { sheet = .merge }
                        }
                    } label: {
                        Label("More", systemImage: "ellipsis")
                            .font(.brand(.body, weight: .medium))
                            .foregroundStyle(Theme.ink)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .sticker(cornerRadius: 6)
                    }
                }
                .buttonStyle(StickerButtonStyle(wide: false))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .tint(Theme.accent)
    }
}

/// Changes someone's name, other names, year of birth, and whether they are listed.
private struct EditPersonSheet: View {
    let personID: String
    let details: PersonDetails
    let onDone: (EditDone?) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var aliases: String
    @State private var born: String
    @State private var hidden: Bool
    @State private var saving = false
    @State private var errorMessage: String?

    init(personID: String, details: PersonDetails, onDone: @escaping (EditDone?) -> Void) {
        self.personID = personID
        self.details = details
        self.onDone = onDone
        _name = State(initialValue: details.name)
        _aliases = State(initialValue: details.aliases.joined(separator: ", "))
        _born = State(initialValue: details.born.map(String.init) ?? "")
        _hidden = State(initialValue: details.hidden)
    }

    var body: some View {
        NavigationStack {
            PaperForm {
                if let errorMessage {
                    Section { ErrorNote(message: errorMessage).listRowInsets(EdgeInsets()) }
                }
                Section("Name") {
                    TextField("Who is this?", text: $name).textInputAutocapitalization(.words)
                }
                Section {
                    TextField("Nana, Grandma", text: $aliases).textInputAutocapitalization(.words)
                } header: {
                    Text("Other names, with commas between")
                } footer: {
                    Text("Search finds them by any of these. Up to \(People.aliasesMax).")
                }
                Section("Year born") {
                    TextField("1980", text: $born)
                        .keyboardType(.numberPad)
                        .onChange(of: born) { born = String(born.filter(\.isNumber).prefix(4)) }
                }
                Section {
                    Toggle("Hide from the list of people", isOn: $hidden)
                } footer: {
                    Text("For strangers in the background.")
                }
            }
            .disabled(saving)
            .navigationTitle("Edit details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) { Button(saving ? "Saving…" : "Save", action: save).disabled(saving) }
            }
        }
        .paperSheet()
        .presentationDetents([.large])
    }

    private func save() {
        var changes: [String: Any] = [:]
        let typed = name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if !typed.isEmpty, typed != details.name { changes["name"] = String(typed.prefix(People.nameLimit)) }
        let others = aliases.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if others != details.aliases { changes["aliases"] = others }
        let year = Int(born)
        if year != details.born { changes["born"] = year ?? NSNull() }
        if hidden != details.hidden { changes["hidden"] = hidden }
        guard !changes.isEmpty else {
            dismiss()
            return
        }
        saving = true
        errorMessage = nil
        Task {
            do {
                onDone(try await library.updatePerson(personID, changes: changes, message: "Saved."))
                dismiss()
            } catch {
                errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
                saving = false
            }
        }
    }
}

/// Names a group of faces, or merges someone into another person.
private struct NamePersonSheet: View {
    let personID: String
    /// Merging needs someone already in the library. Naming takes a new name too.
    let merge: Bool
    let onDone: (EditDone?) -> Void
    let onMerged: (String) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var errorMessage: String?

    private var label: String { library.people[personID]?.label ?? People.unnamed }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text(
                    merge
                        ? "Merge \(label) into someone else, when they are the same person. Their faces move across and \(label) goes. It can be undone."
                        : "Type a new name, or choose someone already here to put these faces with them."
                )
                .font(.brand(.subheadline))
                .foregroundStyle(Theme.pencil)
                NameField(exclude: personID, placeholder: merge ? "Merge into…" : "Who is this?", submitLabel: merge ? "Merge" : "Save", onPick: pick)
                if let errorMessage { ErrorNote(message: errorMessage) }
                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle(merge ? "Merge" : "Who is this?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .paperSheet()
        .presentationDetents([.medium, .large])
    }

    private func pick(_ who: Who) async -> Bool {
        errorMessage = nil
        do {
            switch who {
            case .person(let id, let name):
                onDone(try await library.mergePeople([personID], into: id, message: merge ? "Merged \(label) into \(name)." : "Put with \(name)."))
                dismiss()
                onMerged(id)
            case .new(let name):
                if merge {
                    errorMessage = "Choose someone already in the library to merge with."
                    return false
                }
                onDone(try await library.updatePerson(personID, changes: ["name": name], message: "Named \(name)."))
                dismiss()
            }
            return true
        } catch {
            errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
            return false
        }
    }
}

/// The faces put with someone that nobody has checked, least sure first. Tap the ones that are not them, then say the rest are.
/// The Swift counterpart of `apps/web/src/people/ReviewPage.tsx`.
private struct ReviewFacesSheet: View {
    let personID: String
    let name: String
    let onDone: (EditDone?) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var faces: [Face]?
    @State private var notThem: Set<String> = []
    @State private var busy = false
    @State private var errorMessage: String?

    /// Enough to look through at once.
    private static let shown = 60
    private let columns = [GridItem(.adaptive(minimum: 76), spacing: 10)]

    var body: some View {
        let batch = Array((faces ?? []).prefix(Self.shown))
        NavigationStack {
            Group {
                if let faces {
                    if faces.isEmpty {
                        Text("Nothing to check. Every face put with \(name) has been looked at.")
                            .foregroundStyle(Theme.pencil)
                            .multilineTextAlignment(.center)
                            .padding(40)
                    } else {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 14) {
                                Text("Tap any that are not \(name), then save. The rest are taken to be them.")
                                    .font(.brand(.subheadline))
                                    .foregroundStyle(Theme.pencil)
                                if let errorMessage { ErrorNote(message: errorMessage) }
                                LazyVGrid(columns: columns, spacing: 10) {
                                    ForEach(batch) { face in
                                        Button {
                                            if notThem.contains(face.id) { notThem.remove(face.id) } else { notThem.insert(face.id) }
                                        } label: {
                                            library.faceImage(face.id)
                                                .aspectRatio(1, contentMode: .fit)
                                                .overlay {
                                                    if notThem.contains(face.id) {
                                                        RoundedRectangle(cornerRadius: 3).fill(Theme.paper.opacity(0.6))
                                                        Image(systemName: "xmark").font(.title2.weight(.bold)).foregroundStyle(Theme.danger)
                                                    }
                                                }
                                                .overlay(
                                                    RoundedRectangle(cornerRadius: 3)
                                                        .strokeBorder(notThem.contains(face.id) ? Theme.danger : .clear, lineWidth: 3)
                                                )
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel(notThem.contains(face.id) ? "Not \(name)" : name)
                                        .accessibilityAddTraits(notThem.contains(face.id) ? .isSelected : [])
                                    }
                                }
                            }
                            .padding(16)
                        }
                    }
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle("Is this \(name)?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { save(batch) }.disabled(busy || batch.isEmpty)
                }
            }
        }
        .paperSheet()
        .task(id: personID) {
            let listener = library.listen(toFacesToCheck: personID) { faces = $0 ?? [] }
            defer { listener.remove() }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        }
    }

    private func save(_ batch: [Face]) {
        let rejected = batch.filter { notThem.contains($0.id) }.map(\.id)
        let confirmed = batch.filter { !notThem.contains($0.id) }.map(\.id)
        busy = true
        errorMessage = nil
        Task {
            do {
                var editIDs: [String] = []
                if !rejected.isEmpty, let done = try await library.rejectFaces(rejected, from: personID, message: "") {
                    editIDs += done.editIDs
                }
                if !confirmed.isEmpty, let done = try await library.confirmFaces(confirmed, of: personID, message: "") {
                    editIDs += done.editIDs
                }
                let message = [
                    confirmed.isEmpty ? nil : "Confirmed \(plural(confirmed.count, "face"))",
                    rejected.isEmpty ? nil : "took \(plural(rejected.count, "face")) off \(name)",
                ]
                .compactMap { $0 }
                .joined(separator: " and ")
                onDone(editIDs.isEmpty ? nil : EditDone(editIDs: editIDs, message: message.prefix(1).uppercased() + message.dropFirst() + "."))
                notThem = []
                busy = false
            } catch {
                errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
                busy = false
            }
        }
    }
}
