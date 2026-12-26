// Windows PowerShell 5.1 needs a normal process without a console. Starting
// it directly as a detached Node child can skip the script, while a regular
// Node child is terminated with Electron's Windows job on exit. This small
// detached GUI host launches the script and leaves before its own replacement.
using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;

internal static class UpdateHost
{
    private static string Quote(string value)
    {
        if (value.Contains("\"") || value.EndsWith("\\")) throw new ArgumentException();
        return "\"" + value + "\"";
    }

    private static int Main(string[] args)
    {
        try {
            Guid jobId;
            int pid;
            if (args.Length != 4 || !Guid.TryParseExact(args[0], "D", out jobId) ||
                !int.TryParse(args[1], out pid) || pid <= 0 ||
                !Regex.IsMatch(args[2], @"\A[a-f0-9]{64}\z") ||
                !Regex.IsMatch(args[3], @"\A\d{1,5}\.\d{1,5}\.\d{1,5}\z")) return 1;

            var root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..")).TrimEnd(Path.DirectorySeparatorChar);
            var temp = Environment.GetEnvironmentVariable("TEMP") ?? Path.GetTempPath();
            var job = Path.Combine(temp, "Turkcord-Update-" + jobId.ToString("D"));
            var ready = Path.Combine(job, "ready");
            var helper = Path.Combine(job, "Install-Update.ps1");
            var installed = Path.Combine(root, "resources", "app", "Install-Update.ps1");
            if (!File.Exists(helper) || File.Exists(ready)) return 1;
            // Keep the copied script read-locked after comparing it to the
            // installed helper, up to the point where it signals readiness.
            using (var file = File.Open(helper, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (file.Length != new FileInfo(installed).Length || file.Length > 1024 * 1024) return 1;
                foreach (byte value in File.ReadAllBytes(installed)) if (file.ReadByte() != value) return 1;
                var launch = new ProcessStartInfo {
                    FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                    WorkingDirectory = temp, UseShellExecute = false, CreateNoWindow = true,
                    Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + Quote(helper)
                        + " -InstallDir " + Quote(root) + " -Archive " + Quote(Path.Combine(job, "update.zip"))
                        + " -AppProcessId " + pid + " -ExpectedHash " + args[2] + " -ExpectedVersion " + args[3]
                };
                using (var child = Process.Start(launch)) {
                    var clock = Stopwatch.StartNew();
                    while (!child.WaitForExit(150)) {
                        if (File.Exists(ready)) return 0;
                        if (clock.Elapsed.TotalMinutes >= 3) {
                            File.WriteAllText(Path.Combine(job, "cancel"), "cancel");
                            return 1;
                        }
                    }
                }
            }
        } catch { return 1; }
        return 1;
    }
}
