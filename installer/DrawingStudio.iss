; Windows installer for Drawing Studio (Inno Setup 6).
; The GitHub build (.github/workflows/build.yml) fills build\Drawing Studio first, then runs:
;   ISCC /DAppVersion=0.1.0 installer\DrawingStudio.iss
; It installs for the current Windows user only, so no admin rights are needed and the app
; can keep its settings, backups and model copies (data, cache) next to itself.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppName "Drawing Studio"

[Setup]
AppId={{6E1C2B57-3F0A-4D52-9B7E-2A9D41C0F8B3}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
AllowNoIcons=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=DrawingStudio-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
LZMANumBlockThreads=4
WizardStyle=modern
UninstallDisplayName={#AppName}
UninstallDisplayIcon={sys}\shell32.dll,269
ChangesAssociations=yes
CloseApplications=yes

[Tasks]
Name: "desktopicon"; Description: "Put a shortcut on the desktop"
Name: "sdrw"; Description: "Open .sdrw drawings in Drawing Studio with a double-click"

[Files]
Source: "..\build\Drawing Studio\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Drawing Studio.vbs"""; WorkingDir: "{app}"; IconFilename: "{sys}\shell32.dll"; IconIndex: 269
Name: "{autodesktop}\{#AppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Drawing Studio.vbs"""; WorkingDir: "{app}"; IconFilename: "{sys}\shell32.dll"; IconIndex: 269; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Classes\.sdrw"; ValueType: string; ValueData: "DrawingStudio.Drawing"; Flags: uninsdeletevalue; Tasks: sdrw
Root: HKCU; Subkey: "Software\Classes\DrawingStudio.Drawing"; ValueType: string; ValueData: "Drawing Studio drawing"; Flags: uninsdeletekey; Tasks: sdrw
Root: HKCU; Subkey: "Software\Classes\DrawingStudio.Drawing\DefaultIcon"; ValueType: string; ValueData: "{sys}\shell32.dll,269"; Tasks: sdrw
Root: HKCU; Subkey: "Software\Classes\DrawingStudio.Drawing\shell\open\command"; ValueType: string; ValueData: """{sys}\wscript.exe"" ""{app}\Drawing Studio.vbs"" ""%1"""; Tasks: sdrw

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\Drawing Studio.vbs"""; WorkingDir: "{app}"; Description: "Start Drawing Studio now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; Model copies and the window's browser profile can always be made again. Settings, backups and
; drawings that were never saved to a file (data) are left in place.
Type: filesandordirs; Name: "{app}\cache"
Type: filesandordirs; Name: "{app}\app\__pycache__"
