import FirebaseAuth
import FirebaseCore
import FirebaseFirestore
import FirebaseFunctions
import Foundation

/// Where the app's services live. Values come from the xcconfig files through Info.plist.
enum AppConfig {
    /// The Cloudflare Worker that issues media tokens and serves video.
    static let mediaBaseURL = url(forKey: "ReplayMediaBaseURL")
    /// The web app. Emailed sign-in links are addressed to it.
    static let webBaseURL = url(forKey: "ReplayWebBaseURL")
    /// The Firebase Hosting domain whose links open this app.
    static let authLinkDomain = string(forKey: "ReplayAuthLinkDomain")
    static let functionsRegion = "us-central1"

    /// Debug builds without a `GoogleService-Info.plist` talk to the local emulators.
    static let usesEmulators: Bool = {
        #if DEBUG
        return Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") == nil
        #else
        return false
        #endif
    }()

    private static let emulatorHost = "127.0.0.1"

    static var functions: Functions { Functions.functions(region: functionsRegion) }

    private static var isConfigured = false

    /// Call before anything touches Firebase. On the main thread.
    static func configureFirebase() {
        // Asked for from more than one place, since the system can start the app without showing it.
        // Kept here rather than asked of Firebase, which logs an error when asked too early.
        guard !isConfigured else { return }
        isConfigured = true
        guard usesEmulators else {
            FirebaseApp.configure()
            return
        }
        // Placeholder identifiers in the shapes Firebase checks for. The emulators accept anything.
        let options = FirebaseOptions(googleAppID: "1:123456789012:ios:0123456789abcdef", gcmSenderID: "123456789012")
        options.projectID = "demo-replay"
        options.apiKey = "AIzaSy-LocalEmulatorPlaceholderKey-0000"
        FirebaseApp.configure(options: options)

        Auth.auth().useEmulator(withHost: emulatorHost, port: 9099)
        functions.useEmulator(withHost: emulatorHost, port: 5001)

        // Set directly: the emulator speaks plain HTTP, and nothing from it is worth keeping on disk.
        let settings = Firestore.firestore().settings
        settings.host = "\(emulatorHost):8080"
        settings.isSSLEnabled = false
        settings.cacheSettings = MemoryCacheSettings()
        Firestore.firestore().settings = settings
    }

    private static func string(forKey key: String) -> String {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String, !value.isEmpty else {
            fatalError("\(key) is missing from Info.plist. Check Config/Base.xcconfig and Config/Local.xcconfig.")
        }
        return value
    }

    private static func url(forKey key: String) -> URL {
        let value = string(forKey: key)
        guard let url = URL(string: value), url.scheme != nil, url.host() != nil else {
            fatalError("\(key) is not a URL: \(value)")
        }
        return url
    }
}
