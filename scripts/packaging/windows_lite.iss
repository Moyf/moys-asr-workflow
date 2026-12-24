; Compile via windows_lite.py only. No portable/user files are scanned at install time.
[Setup]
AppId={{{#ProductId}}
AppName=MAW Lite
AppVersion={#Version}
AppPublisher=Moyf
AppPublisherURL=https://github.com/Moyf/moys-asr-workflow
VersionInfoVersion={#NumericVersion}
VersionInfoProductName=MAW Lite
VersionInfoProductTextVersion={#Version}
MinVersion=10.0
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\MAW
DisableDirPage=yes
UsePreviousAppDir=no
DisableProgramGroupPage=yes
DisableReadyPage=no
CloseApplications=no
RestartApplications=no
UninstallLogMode=append
CreateUninstallRegKey=no
OutputBaseFilename=MAW-lite-Windows-x64-v{#Version}-Setup
SetupIconFile=..\..\assets\maw.ico
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
#ifdef SignRelease
SignTool=maw
SignedUninstaller=yes
#endif

[Files]
Source: "{#Stage}\payload.sha256"; Flags: dontcopy
Source: "{#Stage}\MAW-Lite.exe"; DestDir: "{app}"; Flags: ignoreversion onlyifdoesntexist
#include Stage + "\files.iss"

[Icons]
Name: "{userprograms}\MAW Lite"; Filename: "{app}\MAW-Lite.exe"; WorkingDir: "{app}"; Check: MissingShortcut

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{{#ProductId}}_is1';
  EdgeKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Busy = 'MAW is in use. Finish your work and close all installed MAW windows before continuing.';
  Unsafe = 'MAW Lite cannot verify the installation folder. No files will be replaced.';

var
  Manifest: TArrayOfString;
  Complete: Boolean;
  Locked: array of Cardinal;
  LockedFolders: TArrayOfString;

function OpenForMaintenance(Path: String; Access, Share, Security, Disposition, Attr, Template: Cardinal): Cardinal;
  external 'CreateFileW@kernel32.dll stdcall';
function ReleaseFile(Handle: Cardinal): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function AcquireMutex(Security: Cardinal; Owner: Boolean; Name: String): Cardinal;
  external 'CreateMutexW@kernel32.dll stdcall';
function Attributes(Name: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function TakeSetupLock: Boolean;
var
  Handle: Cardinal;
  ErrorCode: Cardinal;
begin
  { Keep this handle until process exit, for both Setup and Uninstall. }
  Handle := AcquireMutex(0, False, 'Local\MAW.Lite.Setup.36E19BCC');
  ErrorCode := DLLGetLastError;
  Result := (Handle <> 0) and (ErrorCode <> 183) and
    not CheckForMutexes('Local\MAW.Lite.Running.36E19BCC');
  if not Result then SuppressibleMsgBox(Busy, mbError, MB_OK, IDOK);
end;

function InitializeSetup: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/NOICONS') = 0 then Exit;
  Result := TakeSetupLock;
end;

function IsLink(Path: String): Boolean;
var
  Attr: Cardinal;
begin
  Attr := Attributes(Path);
  Result := (Attr <> $FFFFFFFF) and ((Attr and $400) <> 0);
end;

function PlainAncestry(Path: String): Boolean;
var
  Parent: String;
begin
  Result := False;
  if Copy(Path, 2, 2) <> ':\' then Exit;
  while Length(Path) > 3 do begin
    if IsLink(Path) then Exit;
    Parent := ExtractFileDir(Path);
    if Length(Parent) >= Length(Path) then Exit;
    Path := Parent;
  end;
  Result := not IsLink(Path);
end;

function RootPath: String;
begin
  Result := ExpandConstant('{localappdata}\Programs\MAW');
end;

function LinkPath: String;
begin
  Result := ExpandConstant('{userprograms}\MAW Lite.lnk');
end;

function MissingShortcut: Boolean;
begin
  Result := PlainAncestry(LinkPath) and not FileExists(LinkPath);
end;

function ValidShortcut: Boolean;
var
  Shell, Link: Variant;
  Target, Arguments: String;
begin
  Result := False;
  if not PlainAncestry(LinkPath) or not FileExists(LinkPath) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(LinkPath);
    Target := Link.TargetPath;
    Arguments := Link.Arguments;
    Result := (CompareText(Target, RootPath + '\MAW-Lite.exe') = 0) and (Arguments = '');
  except
    Result := False;
  end;
end;

function ValidSelector: Boolean;
var
  Hash, Selector: String;
begin
  Selector := RootPath + '\MAW-Lite.exe';
  Result := PlainAncestry(Selector) and FileExists(Selector) and
    RegQueryStringValue(HKCU, UninstallKey, 'SelectorSHA256', Hash) and
    (CompareText(GetSHA256OfFile(Selector), Hash) = 0);
end;

function VersionNumber(Value: String; var Number: Int64): Boolean;
var
  I, Build, Serial: Integer;
  Suffix, SerialText: String;
begin
  Result := False;
  Build := 65535;
  I := Pos('-', Value);
  if I <> 0 then begin
    Suffix := Copy(Value, I + 1, Length(Value));
    Value := Copy(Value, 1, I - 1);
    if Pos('beta.', Suffix) = 1 then Build := 0
    else if Pos('rc.', Suffix) = 1 then Build := 30000
    else Exit;
    SerialText := Copy(Suffix, Pos('.', Suffix) + 1, Length(Suffix));
    Serial := StrToIntDef(SerialText, 0);
    if (Serial <= 0) or (Serial > 9999) or (IntToStr(Serial) <> SerialText) then Exit;
    Build := Build + Serial;
  end;
  Value := Value + '.' + IntToStr(Build);
  Result := (Pos('1.', Value) = 1) and StrToVersion(Value, Number)
    and (VersionToStr(Number) = Value);
end;

function IsOurVersion(Root, Version: String): Boolean;
var
  Dir: String;
  Contents: AnsiString;
begin
  Dir := Root + '\' + Version;
  Result := not IsLink(Dir) and not IsLink(Dir + '\maw-install.json')
    and not IsLink(Dir + '\MAW.exe') and FileExists(Dir + '\MAW.exe')
    and LoadStringFromFile(Dir + '\maw-install.json', Contents)
    and (String(Contents) = '{"schema":1,"channel":"lite","platform":"windows-x64","installer":"inno","version":"'
      + Version + '","app_id":"{{#ProductId}}"}');
end;

function HoldVersion(Folder: String): Boolean;
var
  H: Cardinal;
  N: Integer;
begin
  { GENERIC_READ | WRITE; FILE_SHARE_DELETE only. An executable image in use
    refuses this open, and our handle then prevents launches until closed.
    Deletion is shareable so the uninstaller can mark the image for deletion. }
  H := OpenForMaintenance(Folder + '\MAW.exe', $C0000000, 4, 0, 3, $80, 0);
  Result := H <> $FFFFFFFF;
  if not Result then Exit;
  N := GetArrayLength(Locked);
  SetArrayLength(Locked, N + 1);
  SetArrayLength(LockedFolders, N + 1);
  Locked[N] := H;
  LockedFolders[N] := Folder;
end;

procedure ReleaseVersions(Removing: Boolean);
var
  I: Integer;
begin
  for I := 0 to GetArrayLength(Locked) - 1 do begin
    ReleaseFile(Locked[I]);
    if Removing then RemoveDir(LockedFolders[I]); { empty only, never recursive }
  end;
  SetArrayLength(Locked, 0);
  SetArrayLength(LockedFolders, 0);
end;

function CheckContents(Path, Pending: String; TopLevel, TakeLocks: Boolean): String;
var
  Entry: TFindRec;
  Child: String;
  Number: Int64;
begin
  Result := Unsafe;
  if not FindFirst(Path + '\*', Entry) then Exit;
  try
    repeat
      if (Entry.Name <> '.') and (Entry.Name <> '..') then begin
        Child := Path + '\' + Entry.Name;
        if (Entry.Attributes and $400) <> 0 then Exit;
        if (Entry.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then begin
          if TopLevel then begin
            if not VersionNumber(Entry.Name, Number) then Exit;
            if (Entry.Name <> Pending) and not IsOurVersion(Path, Entry.Name) then Exit;
            if TakeLocks and (IsUninstaller or (Entry.Name <> Pending))
              and FileExists(Child + '\MAW.exe') and not HoldVersion(Child) then begin
              Result := Busy;
              Exit;
            end;
          end;
          Result := CheckContents(Child, Pending, False, False);
          if Result <> '' then Exit;
          Result := Unsafe;
        end;
      end;
    until not FindNext(Entry);
    Result := '';
  finally
    FindClose(Entry);
  end;
end;

function ValidateTarget(Removing, TakeLocks: Boolean): String;
var
  Root, Location, Previous, Target, Pending: String;
  OldNumber, NewNumber: Int64;
begin
  Result := Unsafe;
  Root := RootPath;
  Target := Root + '\{#Version}';
  if (CompareText(ExpandConstant('{app}'), Root) <> 0)
    or not PlainAncestry(Root) or not PlainAncestry(LinkPath) then Exit;
  if not RegKeyExists(HKCU, UninstallKey) then begin
    if not Removing and not DirExists(Root) and not FileExists(Root)
      and not FileExists(LinkPath) then Result := '';
    Exit;
  end;
  if not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Location)
    or (CompareText(Location, Root) <> 0) then Exit;
  Previous := '';
  Pending := '';
  RegQueryStringValue(HKCU, UninstallKey, 'PendingVersion', Pending);
  RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Previous);
  if Pending = Previous then Pending := '';
  if (Pending <> '') and not VersionNumber(Pending, NewNumber) then Exit;
  if (Previous = '') and (Pending = '') then Exit;
  if Previous <> '' then begin
    if not VersionNumber(Previous, OldNumber) or not IsOurVersion(Root, Previous) then Exit;
    if not Removing and (not VersionNumber('{#Version}', NewNumber)
        or (ComparePackedVersion(OldNumber, NewNumber) >= 0)) then begin
      Result := 'A newer or equal version is already installed.';
      Exit;
    end;
  end;
  if not Removing then begin
    if (Pending <> '') and (Pending <> '{#Version}') then begin
      Result := 'Retry the incomplete MAW Lite version or uninstall it before upgrading.';
      Exit;
    end;
    if (DirExists(Target) and (Pending <> '{#Version}')) or FileExists(Target) or IsLink(Target) then Exit;
    if FileExists(LinkPath) and not ValidShortcut then Exit;
    if FileExists(Root + '\MAW-Lite.exe') and not ValidSelector then Exit;
  end;
  if DirExists(Root) then Result := CheckContents(Root, Pending, True, TakeLocks)
  else if (Previous = '') and (Pending = '{#Version}') then Result := '';
end;

function InitializeUninstall: Boolean;
var
  Error: String;
begin
  Result := TakeSetupLock;
  if not Result then Exit;
  Error := ValidateTarget(True, True);
  Result := (Error = '');
  if not Result then SuppressibleMsgBox(Error, mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Location: String;
begin
  if Step = usUninstall then begin
    if ValidateTarget(True, False) <> '' then Abort;
  end;
  if Step = usPostUninstall then begin
    ReleaseVersions(True);
    RemoveDir(RootPath); { only when empty after the last pending deletion }
    if RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Location)
      and (CompareText(Location, RootPath) = 0) then RegDeleteKeyIncludingSubkeys(HKCU, UninstallKey);
  end;
end;

function MatchesManifest(Directory: String): Boolean;
var
  I: Integer;
  FileName: String;
begin
  Result := False;
  if GetArrayLength(Manifest) = 0 then begin
    Log('MAW-LITE-CHECK: empty');
    Exit;
  end;
  for I := 0 to GetArrayLength(Manifest) - 1 do begin
    FileName := Directory + '\' + Copy(Manifest[I], 66, Length(Manifest[I]));
    if not FileExists(FileName) then begin
      Log('MAW-LITE-CHECK: missing ' + IntToStr(I + 1));
      Exit;
    end;
    if IsLink(FileName) then begin
      Log('MAW-LITE-CHECK: link ' + IntToStr(I + 1));
      Exit;
    end;
    if CompareText(GetSHA256OfFile(FileName), Copy(Manifest[I], 1, 64)) <> 0 then begin
      Log('MAW-LITE-CHECK: digest ' + IntToStr(I + 1));
      Exit;
    end;
  end;
  Result := True;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Prefix: String;
  Extracted: Integer;
  ManifestBytes: AnsiString;
  ManifestText: String;
begin
  ReleaseVersions(False);
  Result := ValidateTarget(False, False);
  if Result <> '' then Exit;
  { Preflight BEFORE writing anything. BeforeInstall exceptions are swallowed by Inno. }
  Result := 'MAW Lite could not verify the installer. Download it again and retry.';
  try
    ExtractTemporaryFile('payload.sha256');
    { prepare writes one UTF-8 BOM and LF-delimited rows. Decode the whole
      byte stream before splitting so non-ASCII paths survive every line. }
    if not LoadStringFromFile(ExpandConstant('{tmp}\payload.sha256'), ManifestBytes) then begin
      Log('MAW-LITE-CHECK: unreadable');
      Exit;
    end;
    ManifestText := UTF8Decode(ManifestBytes);
    if (Length(ManifestText) < 2) or (Ord(ManifestText[1]) <> $FEFF)
      or (ManifestText[Length(ManifestText)] <> #10) then begin
      Log('MAW-LITE-CHECK: unreadable');
      Exit;
    end;
    Delete(ManifestText, 1, 1);
    Manifest := StringSplit(ManifestText, [#10], stExcludeLastEmpty);
    Prefix := '{app}\{#Version}';
    Extracted := ExtractTemporaryFiles(Prefix + '\*');
    if Extracted <> GetArrayLength(Manifest) then begin
      Log('MAW-LITE-CHECK: count ' + IntToStr(Extracted) + '/' + IntToStr(GetArrayLength(Manifest)));
      Exit;
    end;
    if not MatchesManifest(ExpandConstant('{tmp}\') + Prefix) then Exit;
    Log('MAW-LITE-CHECK: ok ' + IntToStr(Extracted));
    Result := ValidateTarget(False, True);
    if Result <> '' then ReleaseVersions(False);
  except
    Log('MAW-LITE-CHECK: exception');
    Log('The Lite payload failed preflight; nothing was activated.');
  end;
end;

function RecordPending: Boolean;
begin
  { A failed copy is retryable, but only its own inactive version can be repaired.
    The old selector, shortcut and DisplayVersion remain unchanged. }
  Result := RegWriteStringValue(HKCU, UninstallKey, 'InstallLocation', RootPath)
    and RegWriteStringValue(HKCU, UninstallKey, 'PendingVersion', '{#Version}');
  if Result and not FileExists(RootPath + '\MAW-Lite.exe') then
    Result := RegWriteStringValue(HKCU, UninstallKey, 'SelectorSHA256', '{#SelectorHash}');
end;

function RegisterAndActivate: Boolean;
var
  Uninstall, PreviousCommand: String;
begin
  Result := False;
  Uninstall := ExpandConstant('{uninstallexe}');
  if not PlainAncestry(Uninstall) or not FileExists(Uninstall) then Exit;
  if RegValueExists(HKCU, UninstallKey, 'DisplayVersion') then begin
    if not RegQueryStringValue(HKCU, UninstallKey, 'UninstallString', PreviousCommand)
      or (CompareText(PreviousCommand, '"' + Uninstall + '"') <> 0) then Exit;
  end else begin
    if not RegWriteStringValue(HKCU, UninstallKey, 'UninstallString', '"' + Uninstall + '"')
      or not RegWriteStringValue(HKCU, UninstallKey, 'DisplayName', 'MAW Lite')
      or not RegWriteStringValue(HKCU, UninstallKey, 'Publisher', 'Moyf')
      or not RegWriteStringValue(HKCU, UninstallKey, 'DisplayIcon', RootPath + '\MAW-Lite.exe')
      or not RegWriteDWordValue(HKCU, UninstallKey, 'NoModify', 1)
      or not RegWriteDWordValue(HKCU, UninstallKey, 'NoRepair', 1) then Exit;
  end;
  if not ValidShortcut or not ValidSelector or not PlainAncestry(RootPath + '\{#Version}')
    or not MatchesManifest(RootPath + '\{#Version}') then Exit;
  { The stable Start shortcut resolves this same single value. No [Icons]
    replacement on upgrades, no second active pointer and no late ARP save. }
  Result := RegWriteStringValue(HKCU, UninstallKey, 'DisplayVersion', '{#Version}');
  if Result then RegDeleteValue(HKCU, UninstallKey, 'PendingVersion');
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if Step = ssInstall then begin
    if not RecordPending then Abort;
  end else if Step = ssPostInstall then begin
    try
      Complete := RegisterAndActivate;
    except
      Complete := False;
    end;
    if not Complete then SuppressibleMsgBox(
      'MAW Lite was not activated. Retry this installer or use the previous version.', mbError, MB_OK, IDOK);
  end;
end;

function GetCustomSetupExitCode: Integer;
begin
  if Complete then Result := 0 else Result := 12;
end;

function HasWebView2(Hive: Integer): Boolean;
var
  PV: String;
  Number: Int64;
begin
  Result := RegQueryStringValue(Hive, EdgeKey, 'pv', PV)
    and StrToVersion(PV, Number) and (Number > 0);
end;

function HasMediaTools: Boolean;
var
  Search: String;
begin
  Search := RemoveQuotes(GetEnv('FFMPEG_PATH'));
  if Search = '' then Search := GetEnv('PATH')
  else if FileExists(Search) then Search := ExtractFileDir(Search);
  Result := (FileSearch('ffmpeg.exe', Search) <> '') and (FileSearch('ffprobe.exe', Search) <> '');
end;

function UpdateReadyMemo(Space, NewLine, UserInfo, DirInfo, TypeInfo, ComponentsInfo,
    GroupInfo, TasksInfo: String): String;
begin
  Result := 'Install MAW Lite {#Version} for this user:' + NewLine +
    Space + ExpandConstant('{app}\{#Version}') + NewLine + NewLine +
    'Settings, keys and models stay in your existing user data folder. Files beside a portable MAW.exe are not imported.';
  if not (HasWebView2(HKLM32) or HasWebView2(HKCU)) then
    Result := Result + NewLine + NewLine +
      'WebView2 Runtime was not detected. The Launcher needs it: https://aka.ms/webview2';
  if not HasMediaTools then
    Result := Result + NewLine + NewLine +
      'Lite does not include FFmpeg/FFprobe. Check the FFmpeg path in MAW settings or use the full portable ZIP.';
end;
