import Cocoa
import ApplicationServices

func isTrusted() -> Bool {
    return AXIsProcessTrusted()
}

func paste() {
    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fputs("CGEventSource unavailable\n", stderr)
        exit(2)
    }
    let vKey: CGKeyCode = 9
    let down = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: true)
    down?.flags = .maskCommand
    down?.post(tap: .cghidEventTap)
    usleep(30_000)
    let up = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: false)
    up?.flags = .maskCommand
    up?.post(tap: .cghidEventTap)
}

let args = CommandLine.arguments
let command = args.count > 1 ? args[1] : ""

switch command {
case "paste":
    paste()
    print("ok")
case "trusted":
    print(isTrusted() ? "true" : "false")
case "foreground":
    print(NSWorkspace.shared.frontmostApplication?.localizedName ?? "")
default:
    print("usage: QuickTalkPasteHelper paste|trusted|foreground")
}
