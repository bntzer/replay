import SwiftUI

/// Shown to someone who is signed in but is not a member.
struct NotInvitedView: View {
    let email: String?
    @Environment(AuthModel.self) private var auth
    @State private var pasted = ""
    @State private var pasteError: String?
    @State private var isChecking = false

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Wordmark(size: 52).padding(.top, 72)

                if auth.isRedeeming {
                    ProgressView("Using your invite").padding(.top, 24)
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("You need an invite").font(.headline)
                        Text(explanation)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        TextField("Paste your invite link", text: $pasted)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(useInvite)
                            .modifier(FieldStyle())
                        Button("Use invite", action: useInvite)
                            .buttonStyle(WideButtonStyle(prominent: true))
                            .disabled(pasted.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    .padding(20)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))

                    if let message = pasteError ?? auth.inviteError { ErrorNote(message: message) }

                    HStack {
                        Button(isChecking ? "Checking…" : "Check again") {
                            isChecking = true
                            Task {
                                await auth.recheckAccess()
                                isChecking = false
                            }
                        }
                        .disabled(isChecking)
                        Spacer()
                        Button("Sign out") {
                            Task { await auth.signOut() }
                        }
                    }
                    .padding(.horizontal, 4)
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 420)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private var explanation: String {
        let account = email.map { "You are signed in as \($0), but this account" } ?? "This account"
        return "\(account) has not been invited yet. Ask for an invite link, then paste it here."
    }

    private func useInvite() {
        guard let code = Invite.code(from: pasted) else {
            pasteError = "That does not look like an invite link."
            return
        }
        pasteError = nil
        Task { await auth.acceptInvite(code: code) }
    }
}
