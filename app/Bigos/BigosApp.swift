import SwiftUI

@main
struct BigosApp: App {
    @State private var vm = VMController()
    @State private var library = VMLibrary()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                #if DEBUG
                if CommandLine.arguments.contains("--smoke") {
                    ZStack {
                        Color.black
                        if let view = vm.webView { VMWebView(webView: view) }
                    }
                    .task { await SmokeTest.runIfRequested(vm) }
                } else {
                    ContentView(vm: vm, library: library)
                }
                #else
                ContentView(vm: vm, library: library)
                #endif
            }
            .preferredColorScheme(.dark)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { vm.didBecomeActive() }
        }
    }
}
