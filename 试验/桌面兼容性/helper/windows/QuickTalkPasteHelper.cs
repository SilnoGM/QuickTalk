using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Program
{
    private static TextWriter _stdout = Console.Out;
    private static TextWriter _stderr = Console.Error;

    private static void WriteOut(string value)
    {
        _stdout.WriteLine(value);
    }

    private static void WriteOut(string format, params object[] args)
    {
        _stdout.WriteLine(format, args);
    }

    private static void WriteErr(string value)
    {
        _stderr.WriteLine(value);
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern IntPtr SetFocus(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT point);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int x;
        public int y;
    }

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
    private const uint KEYEVENTF_SCANCODE = 0x0008;
    private const ushort SCAN_CONTROL = 0x1D;
    private const ushort SCAN_V = 0x2F;
    private const int SW_RESTORE = 9;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    private static void KeyScan(ushort scan, bool up)
    {
        INPUT input = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT
                {
                    wVk = 0,
                    wScan = scan,
                    dwFlags = KEYEVENTF_SCANCODE | (up ? KEYEVENTF_KEYUP : 0)
                }
            }
        };
        uint sent = SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 0)
        {
            WriteErr("SendInput failed: " + Marshal.GetLastWin32Error());
        }
    }

    private static void Paste()
    {
        KeyScan(SCAN_CONTROL, false);
        Thread.Sleep(30);
        KeyScan(SCAN_V, false);
        Thread.Sleep(30);
        KeyScan(SCAN_V, true);
        Thread.Sleep(30);
        KeyScan(SCAN_CONTROL, true);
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
        POINT cursor;
        GetCursorPos(out cursor);
        return string.Format(
            "hwnd={0} pid={1} thread={2} focus={3} cursorX={4} cursorY={5} title={6}",
            hwnd,
            pid,
            threadId,
            info.hwndFocus,
            cursor.x,
            cursor.y,
            title
        );
    }

    private static bool ActivateAndPaste(
        IntPtr hwnd,
        IntPtr focusHwnd,
        uint targetThread,
        int cursorX,
        int cursorY
    )
    {
        uint currentThread = GetCurrentThreadId();
        IntPtr previousForeground = GetForegroundWindow();
        uint previousPid;
        uint previousThread = GetWindowThreadProcessId(previousForeground, out previousPid);

        if (previousThread != 0)
        {
            AttachThreadInput(currentThread, previousThread, true);
        }
        if (targetThread != 0)
        {
            AttachThreadInput(currentThread, targetThread, true);
        }

        bool wasIconic = IsIconic(hwnd);
        bool wasZoomed = IsZoomed(hwnd);
        if (wasIconic)
        {
            ShowWindow(hwnd, SW_RESTORE);
        }
        SetForegroundWindow(hwnd);

        for (int i = 0; i < 20 && GetForegroundWindow() != hwnd; i++)
        {
            Thread.Sleep(50);
        }

        if (GetForegroundWindow() != hwnd)
        {
            SwitchToThisWindow(hwnd, true);
            for (int i = 0; i < 20 && GetForegroundWindow() != hwnd; i++)
            {
                Thread.Sleep(50);
            }
        }

        bool isForeground = GetForegroundWindow() == hwnd;
        bool focusRestored = false;

        if (isForeground)
        {
            // 等窗口激活/布局稳定后再恢复输入控件焦点。
            Thread.Sleep(300);
        }

        if (isForeground && focusHwnd != IntPtr.Zero && targetThread != 0)
        {
            SetFocus(focusHwnd);
            Thread.Sleep(200);

            var info = new GUITHREADINFO { cbSize = Marshal.SizeOf(typeof(GUITHREADINFO)) };
            GetGUIThreadInfo(targetThread, ref info);
            focusRestored = info.hwndFocus == focusHwnd;
        }

        // 只有 SetFocus 未生效时才用鼠标落点补点击，避免点击把刚拿到的光标弄丢。
        if (isForeground && !focusRestored && cursorX >= 0 && cursorY >= 0)
        {
            uint targetPid;
            GetWindowThreadProcessId(hwnd, out targetPid);
            POINT point = new POINT { x = cursorX, y = cursorY };
            IntPtr hit = WindowFromPoint(point);
            uint hitPid;
            GetWindowThreadProcessId(hit, out hitPid);
            if (hitPid == targetPid)
            {
                SetCursorPos(cursorX, cursorY);
                mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
                mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            }
        }

        WriteOut(
            "isForeground={0} focusRestored={1} foreground={2} target={3} iconic={4} zoomed={5}",
            isForeground,
            focusRestored,
            GetForegroundWindow(),
            hwnd,
            wasIconic,
            wasZoomed
        );

        if (!isForeground)
        {
            WriteErr("target did not become foreground");
            return false;
        }

        // 保持线程附加直到进程退出；提前 detach 会把目标线程的键盘焦点带走。
        Thread.Sleep(600);
        Paste();
        Thread.Sleep(300);
        return true;
    }

    public static int Main(string[] args)
    {
        // GUI 子系统 helper 没有控制台；由调用方指定输出文件，避免创建/激活控制台窗口。
        string outputPath = Environment.GetEnvironmentVariable("QUICKTALK_HELPER_OUT");
        StreamWriter writer = null;
        if (!string.IsNullOrEmpty(outputPath))
        {
            writer = new StreamWriter(outputPath, false, Encoding.UTF8);
            writer.AutoFlush = true;
            _stdout = writer;
            _stderr = writer;
        }

        try
        {
            return Run(args);
        }
        finally
        {
            if (writer != null) writer.Dispose();
        }
    }

    private static int Run(string[] args)
    {
        string command = args.Length > 0 ? args[0] : "";

        switch (command)
        {
            case "paste":
                Paste();
                WriteOut("ok");
                return 0;

            case "trusted":
                WriteOut("true");
                return 0;

            case "foreground":
                WriteOut(Foreground());
                return 0;

            case "activate":
                if (args.Length < 2)
                {
                    WriteErr("usage: QuickTalkPasteHelper activate <hwnd> [focusHwnd] [threadId] [cursorX] [cursorY]");
                    return 2;
                }
                IntPtr hwnd = new IntPtr(long.Parse(args[1]));
                IntPtr focus = args.Length > 2 ? new IntPtr(long.Parse(args[2])) : IntPtr.Zero;
                uint thread = args.Length > 3 ? uint.Parse(args[3]) : 0;
                int cursorX = args.Length > 4 ? int.Parse(args[4]) : -1;
                int cursorY = args.Length > 5 ? int.Parse(args[5]) : -1;
                if (!ActivateAndPaste(hwnd, focus, thread, cursorX, cursorY)) return 3;
                WriteOut("ok hwnd={0} focus={1} cursor={2},{3}", hwnd, focus, cursorX, cursorY);
                return 0;

            default:
                WriteOut("usage: QuickTalkPasteHelper paste|foreground|activate <hwnd> [focusHwnd] [threadId] [cursorX] [cursorY]");
                return 0;
        }
    }
}
