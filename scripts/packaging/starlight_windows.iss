; Fresh installs only. Never share the 1.x or former Electron suite directory.
[Setup]
AppId={{{#ProductId}}
AppName=MAW Starlight Preview
AppVersion={#Version}
AppPublisher=Moyf
DefaultDirName={localappdata}\Programs\MAW-Starlight
UninstallDisplayIcon={app}\MAW-Starlight.exe
DisableDirPage=yes
UsePreviousAppDir=no
UsePreviousTasks=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
CloseApplications=no
RestartApplications=no
ChangesAssociations=yes
SetupIconFile=..\..\assets\maw.ico
OutputBaseFilename=MAW-Starlight-Lite-Windows-x64-v{#Version}-Setup
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes

[Tasks]
Name: "openwith"; Description: "Register MAWE for .mosp projects (choose the default in Windows Settings)"; Flags: unchecked

[Files]
#include Stage + "\files.iss"
Source: "{#Stage}\starlight-install.json"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\MAW Starlight Preview"; Filename: "{app}\MAW-Starlight.exe"; WorkingDir: "{app}"; AppUserModelID: "Moyf.MAW.Starlight"

[Registry]
; Own this ProgID only. Never touch .mosp's default, UserChoice or another ProgID.
Root: HKCU; Subkey: "Software\Classes\{#ProgId}"; ValueType: string; ValueData: "MAWE Subtitle Project"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\DefaultIcon"; ValueType: string; ValueData: """{app}\_internal\assets\mose.ico"",0"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\shell"; Flags: uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\shell\open"; Flags: uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\shell\open\command"; ValueType: string; ValueData: """{app}\MAW-Starlight.exe"" --open-project ""%1"""; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\.mosp\OpenWithProgids"; ValueName: "{#ProgId}"; ValueType: string; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\Capabilities"; ValueName: "ApplicationName"; ValueType: string; ValueData: "MAWE (Starlight)"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\Capabilities"; ValueName: "ApplicationDescription"; ValueType: string; ValueData: "Open subtitle projects in the MAWE desktop editor"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\Capabilities"; ValueName: "ApplicationIcon"; ValueType: string; ValueData: """{app}\_internal\assets\mose.ico"",0"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\Classes\{#ProgId}\Capabilities\FileAssociations"; ValueName: ".mosp"; ValueType: string; ValueData: "{#ProgId}"; Flags: uninsdeletevalue uninsdeletekeyifempty; Tasks: openwith
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueName: "MAW.Starlight"; ValueType: string; ValueData: "Software\Classes\{#ProgId}\Capabilities"; Flags: uninsdeletevalue; Tasks: openwith

[Run]
Filename: "ms-settings:defaultapps?registeredAppUser=MAW.Starlight"; Description: "Choose MAWE as the default for .mosp in Windows Settings"; Tasks: openwith; Flags: postinstall shellexec nowait skipifsilent

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{{#ProductId}}_is1';
  Unsafe = 'MAW Starlight requires its own empty location. Uninstall an existing preview first.';

function Attributes(Path: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function AcquireMutex(Security: Cardinal; Owner: Boolean; Name: String): Cardinal;
  external 'CreateMutexW@kernel32.dll stdcall';

function Maintain: Boolean;
var
  Handle: Cardinal;
  Last: Cardinal;
begin
  { Hold the handle until Setup or Uninstall exits. }
  Handle := AcquireMutex(0, False, 'Local\MAW.Starlight.Setup.7CBE9B5C');
  Last := DLLGetLastError;
  Result := (Handle <> 0) and (Last <> 183)
    and not CheckForMutexes('Local\MAW.Starlight.Running.7CBE9B5C');
  if not Result then SuppressibleMsgBox('Close all MAW Starlight windows before continuing.', mbError, MB_OK, IDOK);
end;

function Plain(Path: String; MustBeAbsent: Boolean): Boolean;
var
  Attr, Last: Cardinal;
  Parent: String;
begin
  Result := False;
  repeat
    Attr := Attributes(Path);
    Last := DLLGetLastError;
    if Attr = $FFFFFFFF then begin
      if (Last <> 2) and (Last <> 3) then Exit;
    end else if MustBeAbsent or ((Attr and $400) <> 0) then Exit;
    MustBeAbsent := False;
    Parent := ExtractFileDir(Path);
    if (Path = Parent) or (Parent = '') then Break;
    Path := Parent;
  until False;
  Result := True;
end;

function PlainTree(Path: String): Boolean;
var
  Entry: TFindRec;
begin
  Result := False;
  if not FindFirst(Path + '\*', Entry) then Exit;
  try
    repeat
      if (Entry.Name <> '.') and (Entry.Name <> '..') then begin
        if (Entry.Attributes and $400) <> 0 then Exit;
        if (Entry.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then
          if not PlainTree(Path + '\' + Entry.Name) then Exit;
      end;
    until not FindNext(Entry);
    Result := True;
  finally
    FindClose(Entry);
  end;
end;

function OwnedPaths(Fresh: Boolean): Boolean;
var
  Root: String;
begin
  Root := ExpandConstant('{localappdata}\Programs\MAW-Starlight');
  Result := (CompareText(ExpandConstant('{app}'), Root) = 0) and Plain(Root, Fresh)
    and Plain(ExpandConstant('{userprograms}\MAW Starlight Preview.lnk'), Fresh);
end;

function InitializeSetup: Boolean;
begin
  Result := Maintain;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := Unsafe;
  if not OwnedPaths(True) or RegKeyExists(HKCU, UninstallKey) then Exit;
  if WizardIsTaskSelected('openwith') and (RegKeyExists(HKCU, 'Software\Classes\{#ProgId}')
      or RegValueExists(HKCU, 'Software\RegisteredApplications', 'MAW.Starlight')
      or RegValueExists(HKCU, 'Software\Classes\.mosp\OpenWithProgids', '{#ProgId}')) then Exit;
  Result := '';
end;

function InitializeUninstall: Boolean;
begin
  Result := Maintain and OwnedPaths(False)
    and FileExists(ExpandConstant('{app}\starlight-install.json')) and PlainTree(ExpandConstant('{app}'));
end;

function UpdateReadyMemo(Space, NewLine, UserInfo, DirInfo, TypeInfo, ComponentsInfo,
    GroupInfo, TasksInfo: String): String;
begin
  Result := 'MAW Starlight Preview (Lite) ' + ExpandConstant('{app}') + NewLine + NewLine +
    'Your 1.x settings, keys, projects and default app stay unchanged. This unsigned preview will not update itself.' +
    NewLine + 'Requires WebView2. Set up FFmpeg and FFprobe separately.' + NewLine + TasksInfo;
end;
