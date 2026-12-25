#if CARPLAY_SCENE
import CarPlay
import UIKit

// Phase 2 skeleton only. This scene is compiled and linked only when the Xcode project is
// generated with the CarPlay entitlement capability (`configure-project.py --carplay`); builds
// without it behave exactly as Phase 1. No templates are presented yet and no CarPlay UI,
// entitlement or availability is claimed.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var interfaceController: CPInterfaceController?

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        self.interfaceController = interfaceController
        NativeAudioPlayer.shared.carPlayConnected(interfaceController)
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnectInterfaceController interfaceController: CPInterfaceController
    ) {
        NativeAudioPlayer.shared.carPlayDisconnected(interfaceController)
        if self.interfaceController === interfaceController {
            self.interfaceController = nil
        }
    }
}
#endif
