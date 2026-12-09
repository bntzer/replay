import SwiftUI

/// Where an admin changes an item's caption, event and date.
struct EditItemSheet: View {
    static let captionLimit = 2000
    static let eventLimit = 200

    let item: Item
    /// Events already in the library, to pick from rather than retype.
    let events: [EventEntry]
    let onSave: (_ caption: String, _ event: String?, _ date: String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var caption: String
    @State private var event: String
    @State private var date: String
    @State private var saving = false
    @State private var errorMessage: String?
    @FocusState private var eventFocused: Bool

    init(
        item: Item,
        events: [EventEntry],
        onSave: @escaping (_ caption: String, _ event: String?, _ date: String) async throws -> Void
    ) {
        self.item = item
        self.events = events
        self.onSave = onSave
        _caption = State(initialValue: item.caption)
        _event = State(initialValue: item.event ?? "")
        _date = State(initialValue: Dates.formatInput(item.date))
    }

    /// Events whose names contain what has been typed, when that is not yet one of them.
    private var suggestions: [EventEntry] {
        let typed = event.trimmingCharacters(in: .whitespaces).lowercased()
        guard eventFocused, !typed.isEmpty else { return [] }
        return events
            .filter { $0.name.lowercased().contains(typed) && $0.name.lowercased() != typed }
            .prefix(5)
            .map { $0 }
    }

    var body: some View {
        NavigationStack {
            PaperForm {
                // First, so that it is in view however little of the sheet is showing.
                if let errorMessage {
                    Section { ErrorNote(message: errorMessage).listRowInsets(EdgeInsets()) }
                }
                Section("Caption") {
                    TextField("Caption", text: $caption, axis: .vertical)
                        .accessibilityLabel("Caption")
                        .lineLimit(2...6)
                        .onChange(of: caption) {
                            if caption.count > Self.captionLimit { caption = String(caption.prefix(Self.captionLimit)) }
                        }
                }
                Section("Event") {
                    TextField("Event", text: $event)
                        .accessibilityLabel("Event")
                        .focused($eventFocused)
                        .onChange(of: event) {
                            if event.count > Self.eventLimit { event = String(event.prefix(Self.eventLimit)) }
                        }
                    ForEach(suggestions) { suggestion in
                        Button(suggestion.name) {
                            event = suggestion.name
                            eventFocused = false
                        }
                        .foregroundStyle(Theme.pencil)
                    }
                }
                Section {
                    TextField("1994-12-25, 1994-12, 1994 or 1990s", text: $date)
                        .accessibilityLabel("Date")
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Date")
                } footer: {
                    Text("Written as 1994-12-25. Just 1994-12, 1994 or 1990s is fine, and empty if nobody knows.")
                }
            }
            .navigationTitle(item.kind == .video ? "Edit video" : "Edit photo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save", action: save).disabled(saving)
                }
            }
            .interactiveDismissDisabled(saving)
        }
        .paperSheet()
        .presentationDetents([.medium, .large])
    }

    private func save() {
        let typedDate = date.trimmingCharacters(in: .whitespaces)
        // The server has the last word, but an obvious slip need not go that far.
        if !typedDate.isEmpty, Dates.parseInput(typedDate) == nil {
            errorMessage = "That date is not valid. Use 1990s, 1994, 1994-12 or 1994-12-25."
            return
        }
        let typedEvent = event.trimmingCharacters(in: .whitespaces)
        saving = true
        errorMessage = nil
        Task {
            do {
                try await onSave(caption, typedEvent.isEmpty ? nil : typedEvent, typedDate)
                dismiss()
            } catch {
                errorMessage = failureMessage(error, fallback: "Could not save. Check your connection and try again.")
                saving = false
            }
        }
    }
}
