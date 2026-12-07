import AuthenticationServices
import SwiftUI

struct SignInView: View {
    @Environment(AuthModel.self) private var auth
    @State private var email = ""
    @State private var pastedLink = ""
    @State private var isBusy = false
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 10) {
                    Wordmark(size: 52)
                    Text("Your family’s photos and videos, all in one place.")
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 72)

                if let sentTo = auth.emailAwaitingLink {
                    checkYourEmail(sentTo: sentTo)
                } else {
                    waysToSignIn
                }

                if let errorMessage { ErrorNote(message: errorMessage) }

                Text("Replay is private. You need an invite to get in.")
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 420)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .disabled(isBusy)
    }

    private var waysToSignIn: some View {
        VStack(spacing: 12) {
            if auth.canSignInWithGoogle {
                Button {
                    attempt { try await auth.signInWithGoogle() }
                } label: {
                    HStack(spacing: 8) {
                        Image("GoogleLogo").resizable().frame(width: 18, height: 18)
                        Text("Continue with Google")
                    }
                    .font(.system(size: 19, weight: .medium))
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(.white, in: RoundedRectangle(cornerRadius: 10))
                    .foregroundStyle(.black)
                }
            }

            SignInWithAppleButton(.continue) { request in
                auth.prepareAppleRequest(request)
            } onCompletion: { result in
                attempt { try await auth.completeAppleSignIn(result) }
            }
            .signInWithAppleButtonStyle(.white)
            .frame(height: 50)
            .clipShape(RoundedRectangle(cornerRadius: 10))

            HStack(spacing: 12) {
                Rectangle().frame(height: 1)
                Text("or").font(.footnote)
                Rectangle().frame(height: 1)
            }
            .foregroundStyle(.quaternary)
            .padding(.vertical, 6)

            TextField("Email address", text: $email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .onSubmit(sendLink)
                .modifier(FieldStyle())

            Button("Email me a sign-in link", action: sendLink)
                .buttonStyle(WideButtonStyle())
                .disabled(!isEmailPlausible)
        }
    }

    private func checkYourEmail(sentTo: String) -> some View {
        VStack(spacing: 16) {
            VStack(spacing: 8) {
                Text("Check your email").font(.headline)
                Text("We sent a sign-in link to \(Text(sentTo).foregroundStyle(.primary)). Open it on this device.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }

            // For when the link opens a browser instead of the app.
            VStack(alignment: .leading, spacing: 10) {
                Text("If the link does not open Replay, copy it from the email and paste it here.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                TextField("Paste the sign-in link", text: $pastedLink)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .modifier(FieldStyle())
                Button("Sign in") {
                    attempt { try await auth.completeEmailSignIn(link: pastedLink) }
                }
                .buttonStyle(WideButtonStyle(prominent: true))
                .disabled(pastedLink.trimmingCharacters(in: .whitespaces).isEmpty)
            }

            Button("Use a different way") {
                pastedLink = ""
                errorMessage = nil
                auth.forgetEmailLink()
            }
            .padding(.top, 4)
        }
        .padding(20)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
    }

    private var trimmedEmail: String { email.trimmingCharacters(in: .whitespaces) }
    private var isEmailPlausible: Bool { trimmedEmail.contains("@") && trimmedEmail.contains(".") }

    private func sendLink() {
        guard isEmailPlausible else { return }
        attempt { try await auth.sendSignInLink(to: trimmedEmail) }
    }

    private func attempt(_ action: @escaping () async throws -> Void) {
        errorMessage = nil
        isBusy = true
        Task {
            defer { isBusy = false }
            do {
                try await action()
            } catch let error as AuthModel.SignInError {
                errorMessage = error.errorDescription
            } catch {
                errorMessage = "Sign-in did not go through. Please try again."
            }
        }
    }
}
