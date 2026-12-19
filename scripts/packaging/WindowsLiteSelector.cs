// Stable Start Menu target. The only activation pointer is the per-user
// uninstall entry's DisplayVersion. Never resolve a path or command from it.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("MAW Lite")]
[assembly: AssemblyCompany("Moyf")]
[assembly: AssemblyVersion("1.0.0.0")]

public static class MawLite
{
    private const string Id = "{36E19BCC-B940-4F46-A17B-3F36D26836FB}";
    private const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + Id + "_is1";
    private const string Version = @"\A1\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-(beta|rc)\.[1-9][0-9]{0,3})?\z";

    private static void RequirePlain(string path)
    {
        for (var p = path; !String.IsNullOrEmpty(p); p = Path.GetDirectoryName(p))
            if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException();
    }

    // The rehearsal calls this same resolver; it does not start a desktop session.
    public static string Resolve()
    {
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\MAW");
        var self = Assembly.GetExecutingAssembly().Location;
        if (!String.Equals(self, Path.Combine(root, "MAW-Lite.exe"), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        RequirePlain(self);
        string version;
        using (var key = Registry.CurrentUser.OpenSubKey(Key))
        {
            if (key == null || !String.Equals((string)key.GetValue("InstallLocation"), root, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException();
            version = (string)key.GetValue("DisplayVersion");
        }
        if (String.IsNullOrEmpty(version) || !Regex.IsMatch(version, Version))
            throw new InvalidDataException();
        var executable = Path.Combine(root, version, "MAW.exe");
        var marker = Path.Combine(root, version, "maw-install.json");
        RequirePlain(executable);
        RequirePlain(marker);
        var expected = "{\"schema\":1,\"channel\":\"lite\",\"platform\":\"windows-x64\",\"installer\":\"inno\",\"version\":\""
                       + version + "\",\"app_id\":\"" + Id + "\"}";
        if (new FileInfo(marker).Length != expected.Length || File.ReadAllText(marker) != expected)
            throw new InvalidDataException();
        return executable;
    }

    [STAThread]
    private static int Main()
    {
        try
        {
            string exe = Resolve();
            Process.Start(new ProcessStartInfo(exe) {
                WorkingDirectory = Path.GetDirectoryName(exe), UseShellExecute = false
            });
            return 0;
        }
        catch (Exception)
        {
            MessageBox.Show("MAW Lite could not start. Wait for setup to finish or run the previous version.",
                            "MAW Lite", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }
}
