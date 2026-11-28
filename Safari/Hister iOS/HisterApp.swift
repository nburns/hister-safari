import SwiftUI

@main
struct HisterApp: App {
    var body: some Scene {
        WindowGroup {
            SetupView()
        }
    }
}

private struct SetupView: View {
    private let accent = Color(red: 0.52, green: 0.50, blue: 0.76)

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("HISTER")
                            .font(.system(.largeTitle, design: .monospaced, weight: .black))
                            .foregroundStyle(accent)
                        Text("Your browsing, searchable.")
                            .font(.headline)
                        Text("This app installs the Safari extension. Configure your server and access token inside Safari, not here.")
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 8)
                }

                Section("1. Enable the extension") {
                    Text("In Settings, open Apps → Safari → Extensions → Hister and turn it on. On iOS 17, Safari is directly in Settings.")
                    Text("Allow access to the websites you want to index. Choose All Websites if you want automatic indexing across sites.")
                }

                Section("2. Connect your server") {
                    Text("Connect Tailscale if your server uses it. In Safari, open the page menu, choose Hister, then tap the settings gear.")
                    Text("Enter your server URL (including any subpath) and access token, then tap Save. Settings are stored in this Safari extension, separately from your desktop browser.")
                }

                Section("3. Try one page") {
                    Text("Open or reload a webpage, open Hister, and tap Index this page now. Check for the page in your Hister server before testing automatic indexing.")
                }

                Section("Personal development build") {
                    Text("Free-account signing expires after 7 days. Run the same app from Xcode again to renew it. Keep the same signing team and bundle identifier; do not delete the app first.")
                    Text("This is an experimental iOS port. PDF indexing and uploads after Safari is backgrounded are not yet verified.")
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Safari setup")
            .navigationBarTitleDisplayMode(.inline)
        }
        .tint(accent)
    }
}
