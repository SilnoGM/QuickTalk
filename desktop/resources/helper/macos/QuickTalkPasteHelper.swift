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

func foregroundJSON() {
    let app = NSWorkspace.shared.frontmostApplication
    let info: [String: Any] = [
        "pid": app?.processIdentifier ?? 0,
        "bundleId": app?.bundleIdentifier ?? "",
        "name": app?.localizedName ?? "",
    ]
    if let data = try? JSONSerialization.data(withJSONObject: info),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("{}")
    }
}

func activateAndPaste(pidString: String) {
    guard let pidValue = Int32(pidString) else {
        fputs("invalid pid\n", stderr)
        exit(2)
    }
    guard let app = NSRunningApplication(processIdentifier: pid_t(pidValue)) else {
        fputs("application not found\n", stderr)
        exit(3)
    }
    if !app.activate(options: [.activateIgnoringOtherApps]) {
        fputs("activate failed\n", stderr)
        exit(4)
    }
    usleep(250_000)
    paste()
    print("ok")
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
    foregroundJSON()
case "activate-paste":
    activateAndPaste(pidString: args.count > 2 ? args[2] : "")
default:
    print("usage: QuickTalkPasteHelper paste|trusted|foreground|activate-paste <pid>")
}
