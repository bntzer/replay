import SwiftUI

/// The menu in the corner: which library this is, the others to switch to, and signing out.
struct LibraryMenu: View {
    /// Starts picking photos and videos to change together.
    let onPick: () -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(AuthModel.self) private var auth
    @Environment(\.openURL) private var openURL
    @AppStorage(UploadSettings.mobileDataKey) private var usesMobileData = false

    var body: some View {
        Menu {
            Section {
                ForEach(library.otherLibraries) { choice in
                    Button("Switch to \(choice.name)", systemImage: "arrow.left.arrow.right") {
                        library.switchLibrary(to: choice.id)
                    }
                }
                Button("Pick photos and videos", systemImage: "checkmark.circle", action: onPick)
                if library.isAdmin {
                    // Members, invites, the upload queue and the clean-up queues are looked after on the web.
                    Button("Manage the library", systemImage: "person.2") {
                        openURL(AppConfig.webBaseURL.appending(path: "admin"))
                    }
                    Button("Clean up the library", systemImage: "sparkles") {
                        openURL(AppConfig.webBaseURL.appending(path: "cleanup"))
                    }
                }
            } header: {
                Text([library.library?.name ?? "Library", library.user.email ?? library.user.displayName]
                    .compactMap { $0 }
                    .joined(separator: "\n"))
            }
            Section {
                Toggle("Use mobile data for uploads", systemImage: "antenna.radiowaves.left.and.right", isOn: $usesMobileData)
            }
            Section {
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    Task { await auth.signOut() }
                }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("Menu")
        .onChange(of: usesMobileData) { UploadQueue.shared.mobileDataChanged() }
    }
}
