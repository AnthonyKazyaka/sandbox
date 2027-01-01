// Turns lines on stdin into Windows mouse and keyboard input. Compiled and run by server.js
// through Windows PowerShell's Add-Type, so there is nothing to build or install.
//
//   m <dx> <dy>   move by this many mouse counts (Windows applies its own acceleration)
//   s <dx> <dy>   scroll; 120 units is one wheel notch, +y is up and +x is right
//   d <l|r>       button down
//   u <l|r>       button up
//   t <text>      type text
//   k <key> <modifiers> <count>
//                 press a key: a name from Keys below or a single character, with modifiers from
//                 "casw" (Ctrl, Alt, Shift, Win) or "-" for none
//   p <text|image> <base64>
//                 put UTF-8 text or a picture on the clipboard and press Ctrl+V; answers "ok" or
//                 "failed" on stdout
//
// Text and characters are ASCII, with everything else (and "\") written as \uXXXX.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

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

    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MouseInput mi;
        [FieldOffset(0)] public KeyInput ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input
    {
        public uint type;
        public InputUnion data;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetKeyboardLayout(uint thread);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern short VkKeyScanEx(char character, IntPtr layout);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint code, uint mapType);

    private const uint Move = 0x0001, LeftDown = 0x0002, LeftUp = 0x0004,
        RightDown = 0x0008, RightUp = 0x0010, Wheel = 0x0800, HWheel = 0x1000;

    private const uint Keyboard = 1, Extended = 0x0001, KeyUp = 0x0002, Unicode = 0x0004;
    private const ushort Shift = 0x10, Ctrl = 0x11, Alt = 0x12, Win = 0x5B, Enter = 0x0D, Tab = 0x09;

    private static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort> {
        { "enter", Enter }, { "tab", Tab }, { "backspace", 0x08 }, { "delete", 0x2E }, { "esc", 0x1B },
        { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 },
        { "home", 0x24 }, { "end", 0x23 }, { "win", Win },
    };

    private static bool leftHeld, rightHeld;

    private static void Send(uint flags, int dx, int dy, int data)
    {
        Input[] input = new Input[1];
        input[0].data.mi.dx = dx;
        input[0].data.mi.dy = dy;
        input[0].data.mi.mouseData = data;
        input[0].data.mi.dwFlags = flags;
        SendInput(1, input, Marshal.SizeOf(typeof(Input)));
    }

    private static void Button(string name, bool down)
    {
        if (name == "l") { Send(down ? LeftDown : LeftUp, 0, 0, 0); leftHeld = down; }
        else if (name == "r") { Send(down ? RightDown : RightUp, 0, 0, 0); rightHeld = down; }
    }

    private static void AddKey(List<Input> inputs, ushort vk, bool down)
    {
        Input input = new Input();
        input.type = Keyboard;
        input.data.ki.wVk = vk;
        input.data.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        bool extended = (vk >= 0x23 && vk <= 0x28) || vk == 0x2E || vk == Win; // End to Down, Delete
        input.data.ki.dwFlags = (extended ? Extended : 0) | (down ? 0 : KeyUp);
        inputs.Add(input);
    }

    // One call for the whole sequence, so nothing can come between a modifier and its release.
    private static void SendAll(List<Input> inputs)
    {
        if (inputs.Count > 0) SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(Input)));
    }

    private static void Type(string text)
    {
        List<Input> inputs = new List<Input>();
        foreach (char character in text)
        {
            // Programs expect the real keys for these two.
            if (character == '\n' || character == '\t')
            {
                ushort vk = character == '\n' ? Enter : Tab;
                AddKey(inputs, vk, true);
                AddKey(inputs, vk, false);
                continue;
            }
            // Characters, not keys: works for any language, whatever the PC's keyboard layout.
            Input input = new Input();
            input.type = Keyboard;
            input.data.ki.wScan = character;
            input.data.ki.dwFlags = Unicode;
            inputs.Add(input);
            input.data.ki.dwFlags = Unicode | KeyUp;
            inputs.Add(input);
        }
        SendAll(inputs);
    }

    private static void Press(string key, string modifiers, int count)
    {
        bool shift = modifiers.Contains("s");
        ushort vk;
        if (!Keys.TryGetValue(key, out vk))
        {
            if (key.Length != 1) return;
            // Shortcuts need the key that has this character in the layout of the program in front.
            IntPtr layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero));
            short scan = VkKeyScanEx(key[0], layout);
            if (scan != -1)
            {
                vk = (ushort)(scan & 0xFF);
                shift |= (scan & 0x100) != 0;
            }
            // Layouts without Latin letters still use the usual keys for shortcuts such as Ctrl+C.
            else if (key[0] >= 'a' && key[0] <= 'z') vk = char.ToUpperInvariant(key[0]);
            else return;
        }

        List<ushort> held = new List<ushort>();
        if (modifiers.Contains("c")) held.Add(Ctrl);
        if (modifiers.Contains("a")) held.Add(Alt);
        if (shift) held.Add(Shift);
        if (modifiers.Contains("w")) held.Add(Win);

        List<Input> inputs = new List<Input>();
        foreach (ushort modifier in held) AddKey(inputs, modifier, true);
        for (int i = 0; i < count; i++)
        {
            AddKey(inputs, vk, true);
            AddKey(inputs, vk, false);
        }
        held.Reverse();
        foreach (ushort modifier in held) AddKey(inputs, modifier, false);
        SendAll(inputs);
    }

    private static void SetClipboard(string kind, byte[] content)
    {
        DataObject data = new DataObject();
        if (kind == "text")
        {
            string text = Encoding.UTF8.GetString(content);
            data.SetText(Regex.Replace(text, "\r\n?|\n", "\r\n"), TextDataFormat.UnicodeText);
            Clipboard.SetDataObject(data, true, 10, 50);
            return;
        }
        using (MemoryStream stream = new MemoryStream(content))
        using (Bitmap picture = new Bitmap(stream))
        {
            // The original as well, for programs that support transparency.
            data.SetData("PNG", false, new MemoryStream(content));
            data.SetImage(picture);
            // Another program may be using the clipboard for a moment: try for half a second.
            Clipboard.SetDataObject(data, true, 10, 50);
        }
    }

    private static bool Paste(string kind, string base64)
    {
        bool done = false;
        // The clipboard needs a thread like this. A short-lived one leaves no hidden window behind.
        Thread thread = new Thread(delegate()
        {
            try
            {
                SetClipboard(kind, Convert.FromBase64String(base64));
                done = true;
            }
            catch (Exception) { } // A damaged picture or a busy clipboard: reported as "failed".
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        // Never paste what was on the clipboard before.
        if (done) Press("v", "c", 1);
        return done;
    }

    private static void Handle(string line)
    {
        if (line.StartsWith("t ", StringComparison.Ordinal))
        {
            Type(Regex.Unescape(line.Substring(2)));
            return;
        }
        string[] p = line.Split(' ');
        if (p.Length == 3 && p[0] == "p")
        {
            Console.Out.WriteLine(Paste(p[1], p[2]) ? "ok" : "failed");
            Console.Out.Flush();
            return;
        }
        int x, y;
        if (p.Length == 2 && p[0] == "d") Button(p[1], true);
        else if (p.Length == 2 && p[0] == "u") Button(p[1], false);
        else if (p.Length == 4 && p[0] == "k" && int.TryParse(p[3], out x)) Press(Regex.Unescape(p[1]), p[2], x);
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
