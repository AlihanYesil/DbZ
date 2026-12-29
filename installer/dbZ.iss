; dbZ Windows kurulum sihirbazı (Inno Setup 6)
; Derleme: ISCC /DAppVersion=1.0.0.0 installer\dbZ.iss   (önce dist\publish hazırlanır)
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{9D3F6C2A-5B1E-4A77-8E04-2C9A61F7D5B3}
AppName=dbZ
AppVersion={#AppVersion}
AppPublisher=dbZ
AppPublisherURL=https://github.com/AlihanYesil/DbZ
AppSupportURL=https://github.com/AlihanYesil/DbZ/issues
; yönetici izni istemez; güncelleme de sorunsuz yapılır
PrivilegesRequired=lowest
DefaultDirName={autopf}\dbZ
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist\installer
OutputBaseFilename=dbZ-Setup-{#AppVersion}
SetupIconFile=..\src\dbZ.App\dbZ.ico
UninstallDisplayIcon={app}\dbZ.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
AppMutex=dbZ-app
CloseApplications=no

[Languages]
Name: "tr"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; eski arayüz dosyaları birikmesin
Type: filesandordirs; Name: "{app}\wwwroot"

[Files]
Source: "..\dist\publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\dbZ"; Filename: "{app}\dbZ.exe"
Name: "{autodesktop}\dbZ"; Filename: "{app}\dbZ.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\dbZ.exe"; Description: "{cm:LaunchProgram,dbZ}"; Flags: nowait postinstall skipifsilent
; uygulama içinden güncellemede yeniden açılır
Filename: "{app}\dbZ.exe"; Flags: nowait; Check: WizardSilent
