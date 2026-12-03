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
        GetWindowThreadProcessId(hwnd, out pid);
        var title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        return string.Format("hwnd={0} pid={1} title={2}", hwnd, pid, title);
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
                    Console.Error.WriteLine("usage: QuickTalkPasteHelper activate <hwnd>");
                    return 2;
                }
                IntPtr hwnd = new IntPtr(long.Parse(args[1]));
                if (!SetForegroundWindow(hwnd))
                {
                    Console.Error.WriteLine("SetForegroundWindow failed");
                    return 3;
                }
                Thread.Sleep(200);
                Paste();
                Console.WriteLine("ok");
                return 0;

            default:
                Console.WriteLine("usage: QuickTalkPasteHelper paste|foreground|activate <hwnd>");
                return 0;
        }
    }
}
