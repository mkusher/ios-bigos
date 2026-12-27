import SwiftUI

@main
struct BigosApp: App {
    @State private var vm = VMController()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView(vm: vm)
                .preferredColorScheme(.dark)
                #if DEBUG
                .task { await SmokeTest.runIfRequested(vm) }
                #endif
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { vm.didBecomeActive() }
        }
    }
}
