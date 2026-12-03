using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Program
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern IntPtr SetFocus(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO
    {
        public int cbSize;
        public int flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMoveSize;
        public IntPtr hwndCaret;
        public RECT rcCaret;
    }

    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_V = 0x56;
    private const int SW_RESTORE = 9;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    private static void Key(ushort vk, bool up)
    {
        INPUT input = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT
                {
                    wVk = vk,
                    dwFlags = up ? KEYEVENTF_KEYUP : 0
                }
            }
        };
        SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
    }

    private static void Paste()
    {
        Key(VK_CONTROL, false);
        Key(VK_V, false);
        Key(VK_V, true);
        Key(VK_CONTROL, true);
    }

    private static string Foreground()
    {
        IntPtr hwnd = GetForegroundWindow();
        uint pid;
        uint threadId = GetWindowThreadProcessId(hwnd, out pid);
        var info = new GUITHREADINFO { cbSize = Marshal.SizeOf(typeof(GUITHREADINFO)) };
        GetGUIThreadInfo(threadId, ref info);
        var title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        return string.Format(
            "hwnd={0} pid={1} thread={2} focus={3} title={4}",
            hwnd,
            pid,
            threadId,
            info.hwndFocus,
            title
        );
    }

    private static bool ActivateAndPaste(IntPtr hwnd, IntPtr focusHwnd, uint targetThread)
    {
        ShowWindow(hwnd, SW_RESTORE);
        if (!SetForegroundWindow(hwnd))
        {
            Console.Error.WriteLine("SetForegroundWindow failed");
            return false;
        }

        for (int i = 0; i < 20 && GetForegroundWindow() != hwnd; i++)
        {
            Thread.Sleep(50);
        }

        if (focusHwnd != IntPtr.Zero && targetThread != 0)
        {
            uint currentThread = GetCurrentThreadId();
            AttachThreadInput(currentThread, targetThread, true);
            SetFocus(focusHwnd);
            AttachThreadInput(currentThread, targetThread, false);
        }

        Thread.Sleep(350);
        Paste();
        return true;
    }

    public static int Main(string[] args)
    {
        string command = args.Length > 0 ? args[0] : "";

        switch (command)
        {
            case "paste":
                Paste();
                Console.WriteLine("ok");
                return 0;

            case "foreground":
                Console.WriteLine(Foreground());
                return 0;

            case "activate":
                if (args.Length < 2)
                {
                    Console.Error.WriteLine("usage: QuickTalkPasteHelper activate <hwnd> [focusHwnd] [threadId]");
                    return 2;
                }
                IntPtr hwnd = new IntPtr(long.Parse(args[1]));
                IntPtr focus = args.Length > 2 ? new IntPtr(long.Parse(args[2])) : IntPtr.Zero;
                uint thread = args.Length > 3 ? uint.Parse(args[3]) : 0;
                if (!ActivateAndPaste(hwnd, focus, thread)) return 3;
                Console.WriteLine("ok hwnd={0} focus={1}", hwnd, focus);
                return 0;

            default:
                Console.WriteLine("usage: QuickTalkPasteHelper paste|foreground|activate <hwnd> [focusHwnd] [threadId]");
                return 0;
        }
    }
}
