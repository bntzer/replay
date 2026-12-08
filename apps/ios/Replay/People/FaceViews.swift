import SwiftUI

/// A face's own small picture, in a circle. Something neutral while there is none to show.
/// Takes the library and token rather than reading them from the environment, so it can sit in the grid's header.
struct FaceImage: View {
    let faceID: String?
    let libraryID: String
    let session: MediaSession?

    @State private var image: UIImage?

    var body: some View {
        Theme.field
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    Image(systemName: "person.fill").font(.title3).foregroundStyle(.secondary)
                }
            }
            .clipShape(Circle())
            .accessibilityHidden(true)
            .task(id: "\(faceID ?? "")|\(session != nil)") {
                guard let faceID else {
                    image = nil
                    return
                }
                image = await ImageStore.shared.thumbnail(
                    libraryID: libraryID,
                    itemID: "face-\(faceID)",
                    url: session?.faceURL(faceID: faceID)
                )
            }
    }
}

extension LibraryModel {
    func faceImage(_ faceID: String?) -> FaceImage {
        FaceImage(faceID: faceID, libraryID: libraryID, session: mediaSession)
    }
}

/// A box to type a name into, offering the people it could be as it goes.
struct NameField: View {
    var exclude: String?
    var placeholder = "Who is this?"
    var submitLabel = "Save"
    var autoFocus = true
    /// False when it did not work, so that what was typed is kept.
    let onPick: (Who) async -> Bool

    @Environment(LibraryModel.self) private var library
    @State private var text = ""
    @State private var busy = false
    @FocusState private var focused: Bool

    private var named: [PersonSummary] {
        People.list(library.people, hidden: true).filter { !$0.name.isEmpty && $0.id != exclude }
    }

    private var typed: String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                TextField(placeholder, text: $text)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($focused)
                    .onSubmit(submit)
                    .onChange(of: text) {
                        if text.count > People.nameLimit { text = String(text.prefix(People.nameLimit)) }
                    }
                    .modifier(FieldStyle())
                    .disabled(busy)
                Button(busy ? "Saving…" : submitLabel, action: submit)
                    .buttonStyle(.borderedProminent)
                    .foregroundStyle(.black)
                    .disabled(busy || typed.isEmpty)
            }
            let matches = Array(People.search(named, query: text).prefix(5))
            if !matches.isEmpty {
                WrappingLayout(spacing: 6) {
                    ForEach(matches) { person in
                        Button(person.name) { pick(.person(id: person.id, name: person.name)) }
                            .font(.subheadline)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(Theme.field, in: Capsule())
                            .buttonStyle(.plain)
                            .disabled(busy)
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("People it could be")
            }
        }
        .onAppear { if autoFocus { focused = true } }
    }

    private func submit() {
        let name = typed
        guard !name.isEmpty else { return }
        let same = named.first { $0.name.lowercased() == name.lowercased() }
        pick(same.map { .person(id: $0.id, name: $0.name) } ?? .new(name: name))
    }

    private func pick(_ who: Who) {
        busy = true
        Task {
            if await onPick(who) { text = "" }
            busy = false
        }
    }
}

/// A note along the bottom saying what was just changed, with a way to take it back.
struct UndoNote: View {
    let done: EditDone
    let onClose: () -> Void

    /// How long a change can be undone from the note that says it was made. Matches the web app.
    static let shownFor: Duration = .seconds(10)

    @Environment(LibraryModel.self) private var library
    @State private var undoing = false
    @State private var failure: String?

    var body: some View {
        HStack(spacing: 12) {
            Text(failure ?? done.message)
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            if done.editIDs.isEmpty {
                Button("OK", action: onClose)
            } else {
                Button(undoing ? "Undoing…" : "Undo", action: undo)
                    .fontWeight(.medium)
                    .foregroundStyle(Theme.accent)
                    .disabled(undoing)
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 12)
        .padding(.vertical, 12)
        .background(Theme.field, in: RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.4), radius: 12)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .frame(maxWidth: 560)
        .accessibilityElement(children: .contain)
        .task(id: done.id) {
            undoing = false
            failure = nil
            try? await Task.sleep(for: Self.shownFor)
            if !Task.isCancelled, !undoing { onClose() }
        }
    }

    private func undo() {
        undoing = true
        Task {
            do {
                try await library.undo(done)
                onClose()
            } catch {
                failure = failureMessage(error, fallback: "Could not undo that. Check your connection and try again.")
                undoing = false
            }
        }
    }
}

/// What can be said about one face: who it is, that it is not who it was put with, or that it is not a face.
/// The Swift counterpart of `FacePanel` in `apps/web/src/people/FaceOverlay.tsx`.
struct FaceSheet: View {
    let face: Face
    let onDone: (EditDone?) -> Void
    /// Opens someone's page.
    let onPerson: (String) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var errorMessage: String?

    private var person: PersonSummary? { face.personID.flatMap { library.people[$0] } }
    /// Faces put together but never named: a name given here is for all of them.
    private var group: String? { face.personID != nil && (person?.name ?? "").isEmpty ? face.personID : nil }
    private var name: String { person?.label ?? People.unnamed }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 14) {
                        library.faceImage(face.id).frame(width: 64, height: 64)
                        summary.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if let group {
                        Button("Not the same person as the others") {
                            act("Taken out of the group.") { try await library.rejectFaces([face.id], from: group, message: $0) }
                        }
                        .buttonStyle(WideButtonStyle())
                    } else if let personID = face.personID {
                        HStack(spacing: 10) {
                            if face.isUnsure {
                                Button("Yes, it is \(name)") {
                                    act("Confirmed \(name).") { try await library.confirmFaces([face.id], of: personID, message: $0) }
                                }
                                .buttonStyle(WideButtonStyle(prominent: true))
                            }
                            Button("Not \(name)") {
                                act("Taken off \(name).") { try await library.rejectFaces([face.id], from: personID, message: $0) }
                            }
                            .buttonStyle(WideButtonStyle())
                        }
                    }
                    NameField(
                        exclude: face.personID,
                        placeholder: face.personID != nil && group == nil ? "Someone else?" : "Who is this?",
                        autoFocus: face.personID == nil || group != nil,
                        onPick: pick
                    )
                    Button("Not a face (a statue, a poster, a picture on a screen)") {
                        act("Marked as not a face.") { _ in try await library.ignoreFace(face.id) }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    if let errorMessage { ErrorNote(message: errorMessage) }
                }
                .padding(20)
                .disabled(busy)
            }
            .navigationTitle(face.personID == nil || group != nil ? "Who is this?" : name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private var summary: some View {
        if face.personID == nil {
            Text("Nobody has said who this is.").foregroundStyle(.secondary)
        } else if let group {
            VStack(alignment: .leading, spacing: 4) {
                Text("Nobody has named this person yet.").foregroundStyle(.secondary)
                Button(person.map { "See all \($0.count.formatted()) photos" } ?? "See the others") { open(group) }
            }
        } else if let personID = face.personID {
            HStack(spacing: 0) {
                Button(name) { open(personID) }.fontWeight(.medium)
                if face.isUnsure { Text(", by the look of it.").foregroundStyle(.secondary) }
            }
        }
    }

    private func open(_ personID: String) {
        dismiss()
        onPerson(personID)
    }

    private func pick(_ who: Who) async -> Bool {
        await perform {
            if let group {
                switch who {
                case .person(let id, let name):
                    return try await library.mergePeople([group], into: id, message: "Put with \(name).")
                case .new(let name):
                    return try await library.updatePerson(group, changes: ["name": name], message: "Named \(name).")
                }
            }
            return try await library.nameFaces([face.id], as: who)
        }
    }

    private func act(_ message: String, _ run: @escaping (String) async throws -> EditDone?) {
        Task { _ = await perform { try await run(message) } }
    }

    private func perform(_ run: () async throws -> EditDone?) async -> Bool {
        busy = true
        errorMessage = nil
        do {
            let done = try await run()
            onDone(done)
            dismiss()
            return true
        } catch {
            errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
            busy = false
            return false
        }
    }
}

/// Says who is in a box drawn on a photo, or in a video at a moment.
struct MarkSheet: View {
    let item: Item
    let box: CGRect?
    let sec: Double?
    let onDone: (EditDone?) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text(prompt).font(.subheadline).foregroundStyle(.secondary)
                NameField(onPick: pick)
                if let errorMessage { ErrorNote(message: errorMessage) }
                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle("Mark someone")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .presentationDetents([.medium])
    }

    private var prompt: String {
        if let sec { return "Who is in the video at \(Dates.formatDuration(sec))?" }
        return "Who is in the box you drew?"
    }

    private func pick(_ who: Who) async -> Bool {
        errorMessage = nil
        do {
            let result = try await library.drawFace(itemID: item.id, box: box, sec: sec, who: who)
            onDone(result.done)
            dismiss()
            return true
        } catch {
            errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
            return false
        }
    }
}
