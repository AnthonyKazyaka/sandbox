// Turns lines on stdin into Windows mouse input. Compiled and run by server.js
// through Windows PowerShell's Add-Type, so there is nothing to build or install.
//
//   m <dx> <dy>   move by this many mouse counts (Windows applies its own acceleration)
//   s <dx> <dy>   scroll; 120 units is one wheel notch, +y is up and +x is right
//   d <l|r>       button down
//   u <l|r>       button up
using System;
using System.Runtime.InteropServices;

public static class TrackpadInjector
{
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput
    {
        public int dx;
        public int dy;
        public int mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    // The native struct is a union; MouseInput is its largest member, so this has the right size.
    [StructLayout(LayoutKind.Sequential)]
    private struct Input
    {
        public uint type;
        public MouseInput mi;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);

    private const uint Move = 0x0001, LeftDown = 0x0002, LeftUp = 0x0004,
        RightDown = 0x0008, RightUp = 0x0010, Wheel = 0x0800, HWheel = 0x1000;

    private static bool leftHeld, rightHeld;

    private static void Send(uint flags, int dx, int dy, int data)
    {
        Input[] input = new Input[1];
        input[0].mi.dx = dx;
        input[0].mi.dy = dy;
        input[0].mi.mouseData = data;
        input[0].mi.dwFlags = flags;
        SendInput(1, input, Marshal.SizeOf(typeof(Input)));
    }

    private static void Button(string name, bool down)
    {
        if (name == "l") { Send(down ? LeftDown : LeftUp, 0, 0, 0); leftHeld = down; }
        else if (name == "r") { Send(down ? RightDown : RightUp, 0, 0, 0); rightHeld = down; }
    }

    private static void Handle(string line)
    {
        string[] p = line.Split(' ');
        int x, y;
        if (p.Length == 2 && p[0] == "d") Button(p[1], true);
        else if (p.Length == 2 && p[0] == "u") Button(p[1], false);
        else if (p.Length == 3 && int.TryParse(p[1], out x) && int.TryParse(p[2], out y))
        {
            if (p[0] == "m") Send(Move, x, y, 0);
            else if (p[0] == "s")
            {
                if (y != 0) Send(Wheel, 0, 0, y);
                if (x != 0) Send(HWheel, 0, 0, x);
            }
        }
    }

    public static void Run()
    {
        Console.Out.WriteLine("ready");
        Console.Out.Flush();
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null) Handle(line);
        }
        finally
        {
            // The server went away: never leave a button stuck down.
            if (leftHeld) Button("l", false);
            if (rightHeld) Button("r", false);
        }
    }
}
