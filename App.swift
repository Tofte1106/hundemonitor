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
    func makeUIView(context: Context) -> WKWebView {
        let opsaetning = WKWebViewConfiguration()
        opsaetning.allowsInlineMediaPlayback = true
        opsaetning.allowsPictureInPictureMediaPlayback = true
        opsaetning.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: opsaetning)
        web.load(URLRequest(url: adresse))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}
