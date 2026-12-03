; Inno Setup script for Man Bun Rip on Windows. Built by build_win.ps1, which passes:
;   /DEdition=basic|advanced  /DAppName="..."  /DAppVersion=x.y.z  /DSetupName=...
; Installs for the current user only (no admin prompt), with a Start menu shortcut.

#ifndef Edition
  #define Edition "advanced"
#endif
#ifndef AppName
  #define AppName "Man Bun Rip Advanced"
#endif
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SetupName
  #define SetupName "Man-Bun-Rip-Advanced-Windows-Setup"
#endif

[Setup]
#if Edition == "basic"
AppId={{6F1B6C2E-3C55-4D8B-9B1E-6A4D2C8F0B11}
#else
AppId={{A8E0D4F7-91C2-4B6A-8E35-2F7C9D1B4E22}
#endif
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Man Bun Rip
AppPublisherURL=https://github.com/work-kelv/man-bun-rip
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename={#SetupName}
SetupIconFile=..\build\AppIcon.ico
UninstallDisplayIcon={app}\{#AppName}.exe
LicenseFile=..\LICENSE
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "..\dist\{#AppName}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppName}.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppName}.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppName}.exe"; Description: "Open {#AppName} now"; Flags: nowait postinstall skipifsilent
