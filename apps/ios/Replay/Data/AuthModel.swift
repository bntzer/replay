import AuthenticationServices
import CryptoKit
import FirebaseAuth
import FirebaseCore
import FirebaseFunctions
import GoogleSignIn
import Observation
import UIKit

/// Who is signed in, which family library they belong to, and the ways to sign in.
@MainActor
@Observable
final class AuthModel {
    enum Phase {
        case loading
        case signedOut
        /// `libraryID` is nil for an account that has not been invited into a library yet.
        case signedIn(User, libraryID: String?)
    }

    private(set) var phase: Phase = .loading
    /// Every library the account belongs to, and what it may do in each.
    private(set) var memberships: [Membership] = []
    /// Why the last invite could not be used, if it could not.
    private(set) var inviteError: String?
    private(set) var isRedeeming = false
    /// The address a sign-in link was last sent to, until it is used.
    private(set) var emailAwaitingLink: String? = UserDefaults.standard.string(forKey: Keys.emailForSignIn)

    /// Google Sign-In needs the client ID from `GoogleService-Info.plist`.
    let canSignInWithGoogle = FirebaseApp.app()?.options.clientID != nil

    private enum Keys {
        static let pendingInvite = "replay.pendingInvite"
        static let emailForSignIn = "replay.emailForSignIn"
        static let library = "replay.library"
    }

    private var listener: AuthStateDidChangeListenerHandle?
    private var appleNonce: String?

    init() {
        listener = Auth.auth().addIDTokenDidChangeListener { [weak self] _, user in
            Task { @MainActor in await self?.update(for: user) }
        }
    }

    private func update(for user: User?) async {
        guard let user else {
            memberships = []
            phase = .signedOut
            // However the sign-in ended, nothing of theirs stays queued on this phone.
            UploadQueue.shared.signedOut()
            return
        }
        // Without a readable token the account is treated as not yet invited, which offers a retry.
        let claims = (try? await user.getIDTokenResult())?.claims ?? [:]
        guard Auth.auth().currentUser?.uid == user.uid else { return }
        memberships = Membership.all(from: claims)
        phase = .signedIn(user, libraryID: Self.libraryID(from: claims))
        await redeemPendingInvite()
    }

    // MARK: Signing in

    func signInWithGoogle() async throws {
        guard let clientID = FirebaseApp.app()?.options.clientID,
              let presenter = UIApplication.shared.connectedScenes
                .compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController })
                .first
        else { return }
        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID)

        let result: GIDSignInResult
        do {
            result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter)
        } catch let error as GIDSignInError where error.code == .canceled {
            return
        }
        guard let idToken = result.user.idToken?.tokenString else { throw SignInError.incomplete }
        let credential = GoogleAuthProvider.credential(
            withIDToken: idToken,
            accessToken: result.user.accessToken.tokenString
        )
        try await Auth.auth().signIn(with: credential)
    }

    /// Call from the Sign in with Apple button's request handler.
    func prepareAppleRequest(_ request: ASAuthorizationAppleIDRequest) {
        let nonce = Self.randomNonce()
        appleNonce = nonce
        request.requestedScopes = [.fullName, .email]
        request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Call from the Sign in with Apple button's completion handler.
    func completeAppleSignIn(_ result: Result<ASAuthorization, Error>) async throws {
        let authorization: ASAuthorization
        switch result {
        case .success(let value): authorization = value
        case .failure(let error as ASAuthorizationError) where error.code == .canceled: return
        case .failure(let error): throw error
        }
        guard let apple = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = apple.identityToken,
              let token = String(data: tokenData, encoding: .utf8),
              let nonce = appleNonce
        else { throw SignInError.incomplete }

        let credential = OAuthProvider.appleCredential(withIDToken: token, rawNonce: nonce, fullName: apple.fullName)
        try await Auth.auth().signIn(with: credential)
    }

    func sendSignInLink(to email: String) async throws {
        let settings = ActionCodeSettings()
        settings.url = AppConfig.webBaseURL.appending(path: "signin/email")
        settings.handleCodeInApp = true
        if !AppConfig.usesEmulators {
            // Links on this domain open the app, through its Associated Domains entitlement.
            settings.linkDomain = AppConfig.authLinkDomain
            if let bundleID = Bundle.main.bundleIdentifier { settings.setIOSBundleID(bundleID) }
        }
        try await Auth.auth().sendSignInLink(toEmail: email, actionCodeSettings: settings)
        UserDefaults.standard.set(email, forKey: Keys.emailForSignIn)
        emailAwaitingLink = email
    }

    func forgetEmailLink() {
        UserDefaults.standard.removeObject(forKey: Keys.emailForSignIn)
        emailAwaitingLink = nil
    }

    /// Finishes signing in with an emailed link, whether it opened the app or was pasted in.
    func completeEmailSignIn(link: String) async throws {
        let link = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let email = emailAwaitingLink, Auth.auth().isSignIn(withEmailLink: link) else {
            throw SignInError.notASignInLink
        }
        try await Auth.auth().signIn(withEmail: email, link: link)
        forgetEmailLink()
    }

    /// Handles a link that opened the app. Returns an error message when the link could not be used.
    func handle(url: URL) async -> String? {
        if GIDSignIn.sharedInstance.handle(url) { return nil }
        if Auth.auth().isSignIn(withEmailLink: url.absoluteString) {
            do {
                try await completeEmailSignIn(link: url.absoluteString)
                return nil
            } catch {
                return SignInError.notASignInLink.errorDescription
            }
        }
        if url.pathComponents.contains("invite"), let code = Invite.code(from: url.path()) {
            await acceptInvite(code: code)
        }
        return nil
    }

    func signOut() async {
        // Nothing of this person's is left behind: not their uploads in progress, their pictures or their tokens.
        await UploadQueue.shared.signOut()
        await MediaAccess.shared.clear()
        ImageStore.shared.clear()
        inviteError = nil
        GIDSignIn.sharedInstance.signOut()
        try? Auth.auth().signOut()
    }

    // MARK: Membership

    /// Re-reads the account's access, for someone who has just been invited or removed elsewhere.
    func recheckAccess() async {
        guard case .signedIn(let user, _) = phase else { return }
        // A fresh token fires the listener above, which updates `phase`.
        _ = try? await user.getIDTokenResult(forcingRefresh: true)
    }

    /// The account's role in one library. Nil when it is not a member.
    func role(in libraryID: String) -> Role? {
        memberships.first { $0.libraryID == libraryID }?.role
    }

    /// Opens another of the account's libraries, and remembers the choice on this phone.
    func switchLibrary(to libraryID: String) {
        guard case .signedIn(let user, _) = phase, role(in: libraryID) != nil else { return }
        UserDefaults.standard.set(libraryID, forKey: Keys.library)
        phase = .signedIn(user, libraryID: libraryID)
    }

    /// Remembers an invite code. It is redeemed as soon as someone is signed in.
    func acceptInvite(code: String) async {
        UserDefaults.standard.set(code, forKey: Keys.pendingInvite)
        inviteError = nil
        await redeemPendingInvite()
    }

    private func redeemPendingInvite() async {
        guard case .signedIn(let user, _) = phase,
              let code = UserDefaults.standard.string(forKey: Keys.pendingInvite),
              !isRedeeming
        else { return }
        defer { UserDefaults.standard.removeObject(forKey: Keys.pendingInvite) }

        isRedeeming = true
        defer { isRedeeming = false }
        do {
            let result = try await AppConfig.functions.httpsCallable("redeemInvite").call(["code": code])
            // Open the library the invite was for, should this account belong to more than one.
            if let joined = (result.data as? [String: Any])?["libraryId"] as? String {
                UserDefaults.standard.set(joined, forKey: Keys.library)
            }
            // The new claim only appears in a fresh token.
            _ = try await user.getIDTokenResult(forcingRefresh: true)
        } catch {
            inviteError = (error as NSError).domain == FunctionsErrorDomain
                ? error.localizedDescription
                : "That invite could not be used. Check your connection and try again."
        }
    }

    // MARK: Helpers

    /// The library to open, from the `libs` claim (library ID to role): the one
    /// last joined on this device if it is still theirs, otherwise the first.
    nonisolated static func libraryID(from claims: [String: Any], remembered: String? = UserDefaults.standard.string(forKey: Keys.library)) -> String? {
        let ids = Membership.all(from: claims).map(\.libraryID)
        if let remembered, ids.contains(remembered) { return remembered }
        return ids.first
    }

    enum SignInError: LocalizedError {
        case incomplete
        case notASignInLink

        var errorDescription: String? {
            switch self {
            case .incomplete: "Sign-in did not go through. Please try again."
            case .notASignInLink: "That link has expired or was already used. Request a new one."
            }
        }
    }

    private static func randomNonce() -> String {
        let alphabet = Array("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-._")
        var generator = SystemRandomNumberGenerator()
        return String((0..<32).map { _ in alphabet.randomElement(using: &generator)! })
    }
}
