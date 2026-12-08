import SwiftUI

/// Everyone the faces belong to: the named first, then the groups nobody has named yet, biggest first.
/// The Swift counterpart of `apps/web/src/people/PeoplePage.tsx`.
struct PeopleScreen: View {
    @Environment(LibraryModel.self) private var library
    @State private var showHidden = false

    private let columns = [GridItem(.adaptive(minimum: 92, maximum: 140), spacing: 14, alignment: .top)]

    var body: some View {
        let all = People.list(library.people, hidden: showHidden)
        let named = all.filter { !$0.name.isEmpty }
        let unnamed = all.filter { $0.name.isEmpty }
        let hiddenCount = library.people.values.filter { $0.hidden && $0.count > 0 }.count

        Group {
            if !library.peopleLoaded {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if all.isEmpty {
                Text("Nobody yet. Faces are found as photos and videos are added, and grouped into people overnight.")
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(40)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 28) {
                        if !named.isEmpty {
                            LazyVGrid(columns: columns, spacing: 20) {
                                ForEach(named) { PersonTile(person: $0) }
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityLabel("People with names")
                        }
                        if !unnamed.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Not named yet")
                                    .font(.system(.title3, design: .serif).weight(.semibold))
                                    .accessibilityAddTraits(.isHeader)
                                Text("Faces that look like one person. Give them a name and every photo of them can be found.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            LazyVGrid(columns: columns, spacing: 20) {
                                ForEach(unnamed) { PersonTile(person: $0) }
                            }
                        }
                    }
                    .padding(16)
                }
            }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.background, for: .navigationBar)
        .toolbar {
            if hiddenCount > 0 {
                Button(showHidden ? "Leave out hidden" : "Show \(hiddenCount) hidden") { showHidden.toggle() }
                    .font(.subheadline)
            }
        }
    }
}

private struct PersonTile: View {
    let person: PersonSummary
    @Environment(LibraryModel.self) private var library

    var body: some View {
        NavigationLink(value: Route.person(person.id)) {
            VStack(spacing: 6) {
                library.faceImage(person.coverFaceID).aspectRatio(1, contentMode: .fit)
                Text(person.name.isEmpty ? "Add a name" : person.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(person.name.isEmpty ? .secondary : .primary)
                    .lineLimit(1)
                Text(plural(person.count, "photo")).font(.caption).foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Shows every photo of them")
    }
}
