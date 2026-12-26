using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

// Reads only the already-selected capture window. Emits physical screen pixels.
internal class WindowAnchor
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out Rect rect, int size);
    [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] private static extern int GetDwmFlag(IntPtr h, int attr, out int value, int size);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint direction);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr h, int index);
    // Published as an immutable snapshot when Turkcord opens/closes a floating viewer.
    private static volatile IntPtr[] floating = new IntPtr[0];
    private static void ReadFloatingWindows()
    {
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            var next = new List<IntPtr>();
            foreach (var item in line.Split(' '))
            {
                long handle;
                if (long.TryParse(item, NumberStyles.None, CultureInfo.InvariantCulture, out handle) && handle > 0)
                    next.Add(new IntPtr(handle));
            }
            floating = next.ToArray();
        }
        Environment.Exit(0);
    }
    private static uint cachedPid;
    private static string cachedName = "";

    // A snip freezes the current desktop; keep its already-visible ink in
    // place while the Windows selection surface is above the shared app.
    private static bool IsSnipOverlay(IntPtr h)
    {
        if (h == IntPtr.Zero) return false;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        if (pid != cachedPid)
        {
            cachedPid = pid; cachedName = "";
            try { using (Process p = Process.GetProcessById((int)pid)) cachedName = p.ProcessName.ToLowerInvariant(); }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }
        return cachedName == "screenclippinghost" || ((cachedName == "snippingtool" || cachedName == "screensketch") && (GetWindowLong(h, -20) & 8) != 0);
    }

    // The user may be typing on another monitor while still watching the shared
    // window. Only show its board if the entire source is exposed.
    private static bool Uncovered(IntPtr[] windows, Rect source, bool showing)
    {
        IntPtr above = windows[0];
        for (int i = 0; i < 256; i++)
        {
            above = GetWindow(above, 3); // GW_HWNDPREV
            if (above == IntPtr.Zero) return true;
            if (above == windows[1] || above == windows[2] || Array.IndexOf(floating, above) >= 0 || !IsWindowVisible(above) || IsIconic(above)) continue;
            int cloaked;
            if (GetDwmFlag(above, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) continue;
            Rect r;
            if (DwmGetWindowAttribute(above, 9, out r, Marshal.SizeOf(typeof(Rect))) == 0 &&
                r.Right > source.Left && r.Left < source.Right && r.Bottom > source.Top && r.Top < source.Bottom &&
                !(showing && IsSnipOverlay(above)))
                return false;
        }
        return false;
    }

    public static int Main(string[] args)
    {
        if (args.Length != 3) return 2;
        IntPtr[] windows = new IntPtr[3];
        for (int i = 0; i < windows.Length; i++)
        {
            long value;
            if (!long.TryParse(args[i], NumberStyles.None, CultureInfo.InvariantCulture, out value) || value <= 0) return 2;
            windows[i] = new IntPtr(value);
        }
        // The pipe closes if Electron exits unexpectedly.
        new Thread(ReadFloatingWindows) { IsBackground = true }.Start();
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        string previous = null;
        while (IsWindow(windows[0]))
        {
            IntPtr active = GetForegroundWindow();
            bool visible = active == windows[1] || active == windows[2] ||
                active == windows[0] || GetAncestor(active, 3) == windows[0];
            bool showing = previous != null && previous != "-";
            Rect r;
            string line = "-";
            int cloaked;
            if (IsWindowVisible(windows[0]) && !IsIconic(windows[0]) &&
                GetDwmFlag(windows[0], 14, out cloaked, sizeof(int)) == 0 && cloaked == 0 &&
                DwmGetWindowAttribute(windows[0], 9, out r, Marshal.SizeOf(typeof(Rect))) == 0 &&
                r.Right > r.Left && r.Bottom > r.Top && (visible || (showing && IsSnipOverlay(active)) || Uncovered(windows, r, showing)))
                line = string.Format(CultureInfo.InvariantCulture, "{0} {1} {2} {3}", r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top);
            if (line != previous) { Console.WriteLine(line); previous = line; }
            Thread.Sleep(60);
        }
        return 0;
    }
}
