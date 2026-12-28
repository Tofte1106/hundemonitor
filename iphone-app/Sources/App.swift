import AVFoundation
import SwiftUI
import WebKit

// Byggeopskriften på GitHub skifter ADRESSE_HER ud med din GitHub Pages-adresse.
let adresse = URL(string: "ADRESSE_HER")!

@main
struct HundemonitorApp: App {
    init() {
        // "Afspilning" er den lydtype, iOS kræver for lille vindue og for lyd, mens man bruger andre apps.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    var body: some Scene {
        WindowGroup { Side() }
    }
}

// Appen viser blot den samme side som før, men med de rettigheder en rigtig app har.
struct Side: UIViewRepresentable {
    func makeCoordinator() -> Tilladelser { Tilladelser() }

    func makeUIView(context: Context) -> WKWebView {
        let opsaetning = WKWebViewConfiguration()
        opsaetning.allowsInlineMediaPlayback = true
        opsaetning.allowsPictureInPictureMediaPlayback = true
        opsaetning.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: opsaetning)
        web.uiDelegate = context.coordinator
        web.load(URLRequest(url: adresse))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}

// iOS spørger én gang for appen. Her slipper man for, at siden også spørger, hver gang den åbnes.
final class Tilladelser: NSObject, WKUIDelegate {
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host.lowercased() == adresse.host?.lowercased() ? .grant : .deny)
    }
}
