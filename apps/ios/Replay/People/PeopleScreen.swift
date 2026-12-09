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
                    .foregroundStyle(Theme.pencil)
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
                                    .displayType(.title2)
                                    .foregroundStyle(Theme.ink)
                                    .accessibilityAddTraits(.isHeader)
                                Text("Faces that look like one person. Give them a name and every photo of them can be found.")
                                    .font(.brand(.footnote))
                                    .foregroundStyle(Theme.pencil)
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
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if hiddenCount > 0 {
                Button(showHidden ? "Leave out hidden" : "Show \(hiddenCount) hidden") { showHidden.toggle() }
                    .font(.brand(.subheadline))
            }
        }
    }
}

private struct PersonTile: View {
    let person: PersonSummary
    @Environment(LibraryModel.self) private var library

    var body: some View {
        NavigationLink(value: Route.person(person.id)) {
            VStack(spacing: 8) {
                library.faceImage(person.coverFaceID)
                    .aspectRatio(1, contentMode: .fit)
                    .background(RoundedRectangle(cornerRadius: 3).fill(Theme.ink).offset(x: 2, y: 2))
                Text(person.name.isEmpty ? "Add a name" : person.name)
                    .font(.brand(.subheadline, weight: .semibold))
                    .foregroundStyle(person.name.isEmpty ? Theme.pencil : Theme.ink)
                    .lineLimit(1)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .sticker(cornerRadius: 3, fill: person.name.isEmpty ? Theme.page : Theme.label, shadow: 1.5)
                    .rotationEffect(.degrees(-1))
                Text(plural(person.count, "photo")).osd(10).foregroundStyle(Theme.pencil)
            }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Shows every photo of them")
    }
}
