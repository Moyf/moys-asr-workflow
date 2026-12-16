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
CreateUninstallRegKey=PayloadReady
UninstallDisplayIcon={app}\{#Version}\MAW.exe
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
#include Stage + "\files.iss"

[Icons]
Name: "{userprograms}\MAW Lite"; Filename: "{app}\{#Version}\MAW.exe"; WorkingDir: "{app}\{#Version}"; Check: PayloadReady

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{{#ProductId}}_is1';
  EdgeKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Busy = 'MAW is in use. Finish your work and close all installed MAW windows before continuing.';
  Unsafe = 'MAW Lite cannot verify the installation folder. No files will be replaced.';

var
  Manifest: TArrayOfString;
  Complete: Boolean;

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
begin
  Result := TakeSetupLock;
end;

function IsLink(Path: String): Boolean;
var
  Attr: Cardinal;
begin
  Attr := Attributes(Path);
  Result := (Attr <> $FFFFFFFF) and ((Attr and $400) <> 0);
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

function CheckContents(Path: String; TopLevel: Boolean): String;
var
  Entry: TFindRec;
  Child: String;
  Number: Int64;
  Test: TFileStream;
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
            if not VersionNumber(Entry.Name, Number) or not IsOurVersion(Path, Entry.Name) then Exit;
            { Old payloads may predate the launcher's lifetime mutex. }
            try
              Test := TFileStream.Create(Child + '\MAW.exe', fmOpenReadWrite or fmShareExclusive);
              Test.Free;
            except
              Result := Busy;
              Exit;
            end;
          end;
          Result := CheckContents(Child, False);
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

function ValidateTarget(Removing: Boolean): String;
var
  Root, Location, Previous, Shortcut, Target: String;
  OldNumber, NewNumber: Int64;
begin
  Result := Unsafe;
  Root := ExpandConstant('{localappdata}\Programs\MAW');
  Shortcut := ExpandConstant('{userprograms}\MAW Lite.lnk');
  Target := Root + '\{#Version}';
  if (CompareText(ExpandConstant('{app}'), Root) <> 0)
    or IsLink(ExtractFileDir(Root)) or IsLink(Root) or IsLink(Shortcut) then Exit;
  if not Removing and (DirExists(Target) or FileExists(Target) or IsLink(Target)) then begin
    Result := 'This version already exists. MAW Lite never overwrites a version folder.';
    Exit;
  end;
  if not RegKeyExists(HKCU, UninstallKey) then begin
    if not Removing and not DirExists(Root) and not FileExists(Root)
      and not FileExists(Shortcut) then Result := '';
    Exit;
  end;
  if not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Location)
    or (CompareText(RemoveBackslashUnlessRoot(Location), Root) <> 0)
    or not RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Previous)
    or not VersionNumber(Previous, OldNumber) or not IsOurVersion(Root, Previous) then Exit;
  if not Removing and (not VersionNumber('{#Version}', NewNumber)
      or (ComparePackedVersion(OldNumber, NewNumber) >= 0)) then begin
    Result := 'A newer or equal version is already installed.';
    Exit;
  end;
  Result := CheckContents(Root, True);
end;

function InitializeUninstall: Boolean;
var
  Error: String;
begin
  Result := TakeSetupLock;
  if not Result then Exit;
  Error := ValidateTarget(True);
  Result := (Error = '');
  if not Result then SuppressibleMsgBox(Error, mbError, MB_OK, IDOK);
end;

function MatchesManifest(Directory: String): Boolean;
var
  I: Integer;
  FileName: String;
begin
  Result := False;
  if GetArrayLength(Manifest) = 0 then Exit;
  for I := 0 to GetArrayLength(Manifest) - 1 do begin
    FileName := Directory + '\' + Copy(Manifest[I], 66, Length(Manifest[I]));
    if not FileExists(FileName) or IsLink(FileName)
      or (CompareText(GetSHA256OfFile(FileName), Copy(Manifest[I], 1, 64)) <> 0) then Exit;
  end;
  Result := True;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Prefix: String;
begin
  Result := ValidateTarget(False);
  if Result <> '' then Exit;
  { Preflight BEFORE writing anything. BeforeInstall exceptions are swallowed by Inno. }
  Result := 'MAW Lite could not verify the installer. Download it again and retry.';
  try
    ExtractTemporaryFile('payload.sha256');
    if not LoadStringsFromFile(ExpandConstant('{tmp}\payload.sha256'), Manifest) then Exit;
    Prefix := '{app}\{#Version}';
    if ExtractTemporaryFiles(Prefix + '\*') <> GetArrayLength(Manifest) then Exit;
    if not MatchesManifest(ExpandConstant('{tmp}\') + Prefix) then Exit;
    Result := ValidateTarget(False);
  except
    Log('The Lite payload failed preflight; nothing was activated.');
  end;
end;

function PayloadReady: Boolean;
begin
  { Both the shortcut and the Add/Remove entry require the same verified files.
    A user who chooses Ignore after an I/O error must not activate a partial copy. }
  if not Complete and (GetArrayLength(Manifest) > 0) then begin
    try
      Complete := MatchesManifest(ExpandConstant('{app}\{#Version}'));
    except
      Complete := False;
    end;
  end;
  Result := Complete;
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if (Step = ssPostInstall) and not Complete then SuppressibleMsgBox(
    'Incomplete MAW Lite installation. This version was not activated.', mbError, MB_OK, IDOK);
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
