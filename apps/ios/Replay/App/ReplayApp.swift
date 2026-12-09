import SwiftUI

/// Hears from the system when it has news of uploads sent while the app was not running.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        guard identifier == UploadTransport.identifier else {
            completionHandler()
            return
        }
        AppConfig.configureFirebase()
        UploadQueue.shared.backgroundEvents(completion: completionHandler)
    }
}

@main
struct ReplayApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var auth: AuthModel

    init() {
        AppConfig.configureFirebase()
        _auth = State(initialValue: AuthModel())
        // Picks up the uploads the system has been sending, so that news of them has somewhere to go.
        _ = UploadQueue.shared
        // Thumbnails are kept between visits, up to a limit.
        Task.detached(priority: .utility) { ImageStore.shared.trim() }
        Self.styleNavigationBars()
    }

    /// Paper navigation bars with an ink rule under them and condensed titles, as on the web.
    private static func styleNavigationBars() {
        let ink = UIColor(Theme.ink)
        let bar = UINavigationBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = UIColor(Theme.paper)
        bar.shadowColor = ink
        if let title = UIFont(name: "BarlowCondensed-Bold", size: 19) {
            bar.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: title), .foregroundColor: ink]
        }
        if let large = UIFont(name: "BarlowCondensed-Bold", size: 36) {
            bar.largeTitleTextAttributes = [.font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: large), .foregroundColor: ink]
        }
        let item = UIBarButtonItemAppearance()
        if let button = UIFont(name: "Barlow-Medium", size: 17) {
            item.normal.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .body).scaledFont(for: button)]
        }
        bar.buttonAppearance = item
        bar.doneButtonAppearance = item
        let appearance = UINavigationBar.appearance()
        appearance.standardAppearance = bar
        appearance.scrollEdgeAppearance = bar
        appearance.compactAppearance = bar
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(auth)
                .tint(Theme.accent)
                .font(.brand(.body))
                .preferredColorScheme(.light)
        }
    }
}

/// Chooses the screen for the current sign-in state.
struct RootView: View {
    @Environment(AuthModel.self) private var auth
    /// The signed-in member's library. It follows the account, not which views are on
    /// screen, because full-screen video makes SwiftUI report every view here as gone.
    @State private var library: LibraryModel?
    @State private var linkError: String?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch auth.phase {
            case .loading:
                ProgressView()
            case .signedOut:
                SignInView()
            case .signedIn(let user, let libraryID):
                if libraryID == nil {
                    NotInvitedView(email: user.email)
                } else if let library, library.key == memberKey {
                    // Keyed so that one person's library never shows to the next on a shared device.
                    StreamScreen().environment(library).id(library.key)
                } else {
                    ProgressView()
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.paper.ignoresSafeArea())
        // Runs again whenever this view comes back, as it does after full-screen video,
        // so it must leave a library that already belongs to this account alone.
        .onChange(of: memberKey, initial: true) {
            guard library?.key != memberKey else { return }
            library?.stop()
            library = nil
            if case .signedIn(let user, let libraryID?) = auth.phase, let role = auth.role(in: libraryID) {
                let model = LibraryModel(user: user, libraryID: libraryID, role: role, auth: auth)
                model.start()
                library = model
            }
        }
        // Uploads that could not be finished while the app was away are picked up when it comes back.
        .onChange(of: scenePhase) {
            if scenePhase == .active { Task { await UploadQueue.shared.resume() } }
        }
        // Emailed sign-in links, invite links and the return from Google Sign-In.
        .onOpenURL { url in
            Task { linkError = await auth.handle(url: url) }
        }
        .alert(
            "That link did not work",
            isPresented: Binding(get: { linkError != nil }, set: { if !$0 { linkError = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(linkError ?? "")
        }
    }

    /// The account and library that should be loaded, if there is one. The role is part of
    /// it, so that someone made an admin, or no longer one, sees what they may now do.
    private var memberKey: String? {
        if case .signedIn(let user, let libraryID?) = auth.phase, let role = auth.role(in: libraryID) {
            return "\(user.uid):\(libraryID):\(role.rawValue)"
        }
        return nil
    }
}
