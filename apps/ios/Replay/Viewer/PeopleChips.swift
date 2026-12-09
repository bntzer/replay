import SwiftUI

/// Who is in a photo, each opening their page.
struct PeopleChips: View {
    let personIDs: [String]
    let onPerson: (String) -> Void

    @Environment(LibraryModel.self) private var library

    var body: some View {
        let shown = personIDs.compactMap { library.people[$0] }.filter { !$0.hidden }
        if !shown.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(shown) { person in
                        Button {
                            onPerson(person.id)
                        } label: {
                            Chip(face: library.faceImage(person.coverFaceID), text: person.label)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Shows every photo of them")
                    }
                }
                .padding(.horizontal, 16)
            }
            .padding(.horizontal, -16)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityLabel("People in this")
        }
    }
}

/// Who is in a video and when. A tap goes to where they are first seen, and each tap after to the next time.
struct Appearances: View {
    let item: Item
    let faces: [Face]
    let onSeek: (Double) -> Void
    /// Says who a face is.
    let onFace: (Face) -> Void
    let onPerson: (String) -> Void

    @Environment(LibraryModel.self) private var library
    /// How many times each has been tapped, by its ID.
    @State private var taps: [String: Int] = [:]

    private struct Appearance: Identifiable {
        let id: String
        let face: Face
        let personID: String?
        /// Every second they are seen at, in order.
        let times: [Double]
    }

    private var appearances: [Appearance] {
        var byPerson: [String: [Face]] = [:]
        var strangers: [Face] = []
        for face in faces where face.kind == .video {
            if let personID = face.personID {
                if library.people[personID]?.hidden == true { continue }
                byPerson[personID, default: []].append(face)
            } else {
                strangers.append(face)
            }
        }
        let people = byPerson.map { personID, faces in
            let first = faces.min { $0.firstSeen < $1.firstSeen }!
            let times = Set(faces.flatMap { $0.seenAt.isEmpty ? [$0.firstSeen] : $0.seenAt }).sorted()
            return Appearance(id: personID, face: first, personID: personID, times: times)
        }
        let others = strangers.map { Appearance(id: $0.id, face: $0, personID: nil, times: [$0.firstSeen]) }
        return (people + others).sorted { ($0.times.first ?? 0) < ($1.times.first ?? 0) }
    }

    var body: some View {
        let shown = appearances
        if !shown.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(shown) { appearance in
                        let person = appearance.personID.flatMap { library.people[$0] }
                        let name = person.map { $0.name.isEmpty ? "Who is this?" : $0.name } ?? "Who is this?"
                        let index = (taps[appearance.id] ?? 0) % max(1, appearance.times.count)
                        Button {
                            if person?.name.isEmpty != false {
                                onFace(appearance.face)
                                return
                            }
                            onSeek(appearance.times[index])
                            taps[appearance.id] = index + 1
                        } label: {
                            Chip(
                                face: library.faceImage(appearance.face.id),
                                text: name,
                                detail: Dates.formatDuration(appearance.times[index])
                            )
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button("Who is this?", systemImage: "person.crop.square") { onFace(appearance.face) }
                            if let person, !person.name.isEmpty {
                                Button("Every photo of \(person.name)", systemImage: "person.2") { onPerson(person.id) }
                            }
                        }
                        .accessibilityHint(person?.name.isEmpty == false ? "Goes to where they are seen" : "Says who this is")
                    }
                }
                .padding(.horizontal, 16)
            }
            .padding(.horizontal, -16)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityLabel("Who is in it")
        }
    }
}

private struct Chip: View {
    let face: FaceImage
    let text: String
    var detail: String?

    var body: some View {
        HStack(spacing: 6) {
            face.frame(width: 26, height: 26)
            Text(text).font(.brand(.caption, weight: .medium)).lineLimit(1)
            if let detail {
                Text(detail).osd(10).foregroundStyle(Theme.label)
            }
        }
        .padding(.leading, 2)
        .padding(.trailing, 10)
        .padding(.vertical, 2)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 4))
        .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Theme.paper.opacity(0.25), lineWidth: Theme.line))
        .foregroundStyle(Theme.paper)
    }
}
