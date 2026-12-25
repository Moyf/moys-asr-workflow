; CI fixture only: exercise 2.x behavior with a predictable 1.x neighbor.
; The unmodified #585 installer is built and checked in a different job.
[Setup]
AppId={{{#ProductId}}
AppName=MAW Lite CI fixture
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\MAW
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
CloseApplications=no
RestartApplications=no
CreateUninstallRegKey=no
OutputBaseFilename=MAW-1x-CI-fixture
Compression=lzma2/fast
SolidCompression=yes

[Files]
Source: "{#Stage}\MAW-Lite.exe"; DestDir: "{app}"; Flags: ignoreversion
#include Stage + "\files.iss"

[Icons]
Name: "{userprograms}\MAW Lite"; Filename: "{app}\MAW-Lite.exe"; WorkingDir: "{app}"

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\{{{#ProductId}}_is1"; ValueType: string; ValueName: "InstallLocation"; ValueData: "{app}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\{{{#ProductId}}_is1"; ValueType: string; ValueName: "DisplayVersion"; ValueData: "{#Version}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\{{{#ProductId}}_is1"; ValueType: string; ValueName: "UninstallString"; ValueData: """{uninstallexe}"""; Flags: uninsdeletevalue uninsdeletekeyifempty

[Code]
function IsTestRunner: Boolean;
begin
  Result := (GetEnv('GITHUB_ACTIONS') = 'true') and (GetEnv('RUNNER_ENVIRONMENT') = 'github-hosted')
    and (GetEnv('GITHUB_REPOSITORY') = 'Moyf/moys-asr-workflow')
    and (GetEnv('GITHUB_BASE_REF') = '2.0dev') and (GetEnv('GITHUB_EVENT_NAME') = 'pull_request');
end;

function InitializeSetup: Boolean;
begin
  Result := IsTestRunner;
end;

function InitializeUninstall: Boolean;
begin
  Result := IsTestRunner;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := 'Requires a clean 1.x fixture location';
  if (CompareText(ExpandConstant('{app}'), ExpandConstant('{localappdata}\Programs\MAW')) = 0)
    and not DirExists(ExpandConstant('{app}')) and not FileExists(ExpandConstant('{app}'))
    and not FileExists(ExpandConstant('{userprograms}\MAW Lite.lnk'))
    and not RegKeyExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{{#ProductId}}_is1')
    then Result := '';
end;
