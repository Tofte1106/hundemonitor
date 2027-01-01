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
        WindowGroup {
            // Siden fylder hele skærmen og holder selv afstand til ur og hjemmestreg.
            Side()
                .ignoresSafeArea(.container)
                .background(Color("Baggrund").ignoresSafeArea())
                .preferredColorScheme(.dark)
        }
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
        web.isOpaque = false // ellers blinker den hvidt, mens siden hentes
        web.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.uiDelegate = context.coordinator
        web.navigationDelegate = context.coordinator
        web.load(URLRequest(url: adresse))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}

// iOS spørger én gang for appen. Her slipper man for, at siden også spørger, hver gang den åbnes.
final class Tilladelser: NSObject, WKUIDelegate, WKNavigationDelegate {
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host.lowercased() == adresse.host?.lowercased() ? .grant : .deny)
    }

    // Uden net ville skærmen ellers bare være hvid.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code == .cancelled { return } // et nyt forsøg er allerede i gang
        webView.loadHTMLString("""
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <body style="font: 20px -apple-system; text-align: center; padding: 120px 24px; background: #10241f; color: #f3f7f2">
            <p>Hundemonitor kan ikke få forbindelse. Tjek dit net.</p>
            <p><a style="color: #7fc4a6" href="\(adresse.absoluteString)">Prøv igen</a></p>
            """, baseURL: nil)
    }
}
