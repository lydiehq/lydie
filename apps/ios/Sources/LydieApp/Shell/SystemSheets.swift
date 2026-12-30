import AuthenticationServices
import LydieCore
import UIKit

// The system's own sheets that the core asks for by name (js/phone/native.ts): a web sign-in and Apple's.
@MainActor
func provideSystemSheets(to core: Core) {
    core.provide("auth.web") { json in
        struct Ask: Decodable { let url: URL, returnTo: String }
        let ask = try JSONDecoder().decode(Ask.self, from: Data(json.utf8))
        let url = await WebSignIn().run(ask.url, scheme: URL(string: ask.returnTo)?.scheme ?? "lydie")
        return String(decoding: try JSONEncoder().encode(["type": url == nil ? "cancel" : "success", "url": url?.absoluteString]), as: UTF8.self)
    }
    core.provide("auth.apple") { json in
        struct Ask: Decodable { let nonce: String, wantsName: Bool }
        let ask = try JSONDecoder().decode(Ask.self, from: Data(json.utf8))
        guard let credential = try await AppleSignIn().run(nonce: ask.nonce, wantsName: ask.wantsName) else { return #"{"cancelled":true}"# }
        struct Name: Encodable { let givenName: String?, familyName: String? }
        struct Answer: Encodable { let identityToken: String?, authorizationCode: String?, email: String?, fullName: Name? }
        let text = { (data: Data?) in data.flatMap { String(data: $0, encoding: .utf8) } }
        let answer = Answer(
            identityToken: text(credential.identityToken), authorizationCode: text(credential.authorizationCode), email: credential.email,
            fullName: credential.fullName.map { Name(givenName: $0.givenName, familyName: $0.familyName) })
        return String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)
    }
}

@MainActor
private func window() -> UIWindow {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first.map(UIWindow.init(windowScene:)) ?? UIWindow()
}

@MainActor
final class WebSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var done: CheckedContinuation<URL?, Never>?
    // The server takes a sign-in's return for ten minutes (PROVIDER_SIGN_IN_TTL_MS): after that waiting is for nothing.
    private let lasts: Duration
    private let start: (ASWebAuthenticationSession) -> Bool

    init(lasts: Duration = .seconds(600), start: @escaping (ASWebAuthenticationSession) -> Bool = { $0.start() }) { (self.lasts, self.start) = (lasts, start) }

    // Nil: closed by the person, or it could not be shown. The core says which attempt it was.
    func run(_ url: URL, scheme: String) async -> URL? {
        let session = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { url, _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { self.end(url) } }
        }
        session.presentationContextProvider = self
        let limit = Task {
            guard (try? await Task.sleep(for: lasts)) != nil else { return }
            session.cancel()
            end(nil)
        }
        defer { limit.cancel() }
        return await withCheckedContinuation { continuation in
            done = continuation
            // It does not call back when it could not begin.
            if !start(session) { end(nil) }
        }
    }
    private func end(_ url: URL?) {
        done?.resume(returning: url)
        done = nil
    }
    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor { window() }
}

@MainActor
private final class AppleSignIn: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var done: CheckedContinuation<ASAuthorizationAppleIDCredential?, Error>?
    private var itself: AppleSignIn?

    func run(nonce: String, wantsName: Bool) async throws -> ASAuthorizationAppleIDCredential? {
        itself = self
        defer { itself = nil }
        return try await withCheckedThrowingContinuation { continuation in
            done = continuation
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.nonce = nonce
            request.requestedScopes = wantsName ? [.fullName, .email] : []
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }
    func presentationAnchor(for _: ASAuthorizationController) -> ASPresentationAnchor { window() }
    func authorizationController(controller _: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        done?.resume(returning: authorization.credential as? ASAuthorizationAppleIDCredential)
        done = nil
    }
    func authorizationController(controller _: ASAuthorizationController, didCompleteWithError error: Error) {
        if (error as? ASAuthorizationError)?.code == .canceled { done?.resume(returning: nil) } else { done?.resume(throwing: error) }
        done = nil
    }
}
