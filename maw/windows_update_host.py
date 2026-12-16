"""Windows inbox host for the two native trust checks and the post-exit handoff.

No shell, generated script files, inherited credentials, mutable plan files or
user-selected program/arguments. The broker must own a handle to this process
and acknowledge it before this process leaves. Setup remains interactive.
"""

from __future__ import annotations

import ctypes
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import threading

from maw.diagnostics import BUNDLED_APP_VERSION
from maw.launcher_lite_update import Staged
from maw.windows_lite_install import _local_app_data, _plain_path


# Kept in the frozen app rather than running a script found beside a download.
# All data is read through stdin; no value is interpolated into PowerShell.
_CHECK = r"""
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
$plan = [Console]::ReadLine() | ConvertFrom-Json
if ($plan.version -cnotmatch '^1\.[0-9]{1,5}\.[0-9]{1,5}$' -or
    $plan.token -cnotmatch '^[0-9a-f]{32}$' -or $plan.pin -cnotmatch '^[0-9a-f]{64}$' -or
    $plan.hash -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid request' }
$local = [Environment]::GetFolderPath('LocalApplicationData')
$root = Join-Path $local 'Programs\MAW'
$cache = Join-Path $local 'MAW-Lite-Updates'
$folder = Join-Path $cache $plan.token
$file = Join-Path $folder ('MAW-lite-Windows-x64-v' + $plan.version + '-Setup.exe')
$appId = '{36E19BCC-B940-4F46-A17B-3F36D26836FB}'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $appId + '_is1'
function Assert-Plain($path) {
    if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
}
function Assert-Installed($version) {
    $entry = Get-ItemProperty -LiteralPath $key
    $app = Join-Path $root $version
    $marker = Join-Path $app 'maw-install.json'
    $selector = Join-Path $root 'MAW-Lite.exe'
    $exe = Join-Path $app 'MAW.exe'
    if (![IO.File]::Exists($selector) -or ![IO.File]::Exists($exe)) { throw 'Incomplete installation' }
    foreach ($path in @($local, (Join-Path $local 'Programs'), $root, $selector, $app, $marker, $exe)) {
        Assert-Plain $path
    }
    $record = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
    if ($entry.InstallLocation.TrimEnd('\') -ine $root -or $entry.DisplayVersion -cne $version -or
        $record.schema -ne 1 -or $record.app_id -cne $appId -or $record.version -cne $version -or
        $record.channel -cne 'lite' -or $record.platform -cne 'windows-x64' -or $record.installer -cne 'inno') {
        throw 'Unexpected installation'
    }
}
function Assert-Publisher($signature, $info) {
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') { throw 'Bad signature' }
    $cert = [Security.Cryptography.SHA256]::Create().ComputeHash($signature.SignerCertificate.RawData)
    $fingerprint = [BitConverter]::ToString($cert).Replace('-', '').ToLowerInvariant()
    if ($fingerprint -cne $plan.pin -or $info.ProductVersion.Trim() -cne $plan.version -or
        $info.ProductName.Trim() -cne 'MAW Lite' -or $info.CompanyName.Trim() -cne 'Moyf') { throw 'Wrong publisher or product' }
}
function Assert-Setup {
    Assert-Installed $plan.current
    if (Test-Path -LiteralPath (Join-Path $root $plan.version)) { throw 'No overwrite' }
    foreach ($path in @($cache, $folder, $file)) { Assert-Plain $path }
    if ([IO.Directory]::GetFileSystemEntries($folder).Length -ne 1) { throw 'Unexpected staged files' }
    $stream.Position = 0
    $digest = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($stream.Length -ne $plan.size -or $digest -cne $plan.hash) { throw 'Bad setup' }
    Assert-Publisher (Get-AuthenticodeSignature -LiteralPath $file) ([Diagnostics.FileVersionInfo]::GetVersionInfo($file))
}
function Wait-ForParent {
    $parent = [Diagnostics.Process]::GetProcessById($plan.parent)
    $null = $parent.Handle
    [Console]::WriteLine('READY')
    if ([Console]::ReadLine() -cne 'CONFIRM') { throw 'No consent' }
    if (!$parent.WaitForExit(60000) -or $parent.ExitCode -ne 0) { throw 'Abnormal exit' }
}
function Assert-Complete($setup) {
    $setup.WaitForExit()
    if ($setup.ExitCode -ne 0) { throw 'Setup did not finish' }
    Assert-Installed $plan.version
}
"""

_HOST = _CHECK + r"""
$committed = $false
$stream = [IO.File]::Open($file, 'Open', 'Read', 'Read')
try {
    Assert-Setup
    if ($plan.action -ceq 'verify') { [Console]::WriteLine('VERIFIED'); exit 0 }
    if ($plan.action -cne 'handoff') { exit 1 }
    Wait-ForParent
    $committed = $true
    Assert-Setup
    $start = [Diagnostics.ProcessStartInfo]::new($file, '/NORESTART /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS')
    $start.UseShellExecute = $false
    $start.WorkingDirectory = [Environment]::SystemDirectory
    $setup = [Diagnostics.Process]::Start($start)
    Assert-Complete $setup
} catch {
    if ($committed) {
        Add-Type -AssemblyName System.Windows.Forms
        [void][Windows.Forms.MessageBox]::Show(
          'Update not confirmed. Check the installed version, then retry from MAW or use the official release page.', 'MAW Lite')
    }
    exit 1
} finally {
    $stream.Dispose()
    if ($committed) {
        Assert-Plain $cache
        Assert-Plain $folder
        [IO.File]::Delete($file)
        [IO.Directory]::Delete($folder, $false)
    }
}
"""


def _command() -> dict:
    directory = ctypes.create_unicode_buffer(260)
    if not 0 < ctypes.windll.kernel32.GetSystemDirectoryW(directory, len(directory)) < len(directory):
        raise OSError("No Windows system directory")
    system = Path(directory.value)
    home = system / "WindowsPowerShell" / "v1.0"
    host = home / "powershell.exe"
    if not host.is_file() or not _plain_path(host):
        raise OSError("No supported verification host")
    local = _local_app_data()
    if not local or not _plain_path(local / "Temp"):
        raise OSError("No private temporary directory")
    environment = {"SystemRoot": str(system.parent), "WINDIR": str(system.parent), "PATH": str(system),
                   "PSModulePath": str(home / "Modules"), "LOCALAPPDATA": str(local),
                   "TEMP": str(local / "Temp"), "TMP": str(local / "Temp")}
    return {"args": [str(host), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", _HOST],
            "cwd": system, "env": environment, "creationflags": subprocess.CREATE_NO_WINDOW,
            "stdout": subprocess.PIPE, "stderr": subprocess.DEVNULL}


def _request(staged: Staged, pin: str, action: str) -> bytes:
    if not re.fullmatch("[a-f0-9]{64}", pin) or not staged.valid():
        raise ValueError("Untrusted update")
    return (json.dumps({
        "action": action, "parent": os.getpid(), "token": staged.token, "current": BUNDLED_APP_VERSION,
        "version": staged.package.version, "size": staged.package.size, "hash": staged.package.sha256, "pin": pin,
    }) + "\n").encode("ascii")


def verified(staged: Staged, pin: str) -> bool:
    result = subprocess.run(**_command(), input=_request(staged, pin, "verify"), timeout=45)
    return result.returncode == 0 and result.stdout.strip() == b"VERIFIED"


def handoff(staged: Staged, pin: str) -> bool:
    request = _request(staged, pin, "handoff")
    # No wait() after confirmation: the broker waits for our successful exit.
    broker = subprocess.Popen(**_command(), stdin=subprocess.PIPE)
    ready = queue.SimpleQueue()

    def listen():
        with broker.stdout:
            ready.put(broker.stdout.readline().strip())

    threading.Thread(target=listen, name="maw-setup-ack", daemon=True).start()
    with broker.stdin:
        broker.stdin.write(request)
        broker.stdin.flush()
        try:
            if ready.get(timeout=45) != b"READY" or broker.poll() is not None:
                return False
        except queue.Empty:
            return False
        broker.stdin.write(b"CONFIRM\n")
        broker.stdin.flush()
    return True
