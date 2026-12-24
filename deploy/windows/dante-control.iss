; Dante Control Linux — Installer Grafico Windows (Inno Setup 6)
; Compilare con: scripts\build-windows-installer.ps1  (oppure ISCC.exe deploy\windows\dante-control.iss)

#ifndef MyAppName
  #define MyAppName "Dante Control Linux"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef MyAppPublisher
  #define MyAppPublisher "Dante Control Linux"
#endif
#ifndef StageDir
  #define StageDir "..\..\build-win\stage"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\build-win\out"
#endif
#ifndef AppPort
  #define AppPort "3000"
#endif

[Setup]
AppId={{8F4C3D2E-7A91-4B6E-9D15-3C2A8E6F1042}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=DanteControlLinux-Setup-{#MyAppVersion}-x64
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
UninstallDisplayName={#MyAppName}
CloseApplications=yes

[Languages]
Name: "italian"; MessagesFile: "compiler:Languages\Italian.isl"

[Tasks]
Name: "desktopicon"; Description: "Crea un'icona sul Desktop"; GroupDescription: "Collegamenti:"
Name: "firewall"; Description: "Configura regole Windows Firewall LAN (UDP 4440, 8700, 5353, 9875, 5004-5020 e TCP {#AppPort} locale)"; GroupDescription: "Rete Dante / AES67:"
Name: "autostart"; Description: "Avvia automaticamente il server locale all'accesso di Windows"; GroupDescription: "Avvio:"; Flags: unchecked

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort}"; WorkingDir: "{app}"
Name: "{group}\Arresta {#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort} -Stop"; WorkingDir: "{app}"
Name: "{group}\Disinstalla {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort}"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort} -NoBrowser"; WorkingDir: "{app}"; Tasks: autostart

[Run]
; Regole Windows Firewall limitate alla LAN privata/dominio e subnet locale
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - ARC (UDP 4440)"" dir=in action=allow protocol=UDP localport=4440 profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - ConMon (UDP 8700)"" dir=in action=allow protocol=UDP localport=8700 profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - mDNS (UDP 5353)"" dir=in action=allow protocol=UDP localport=5353 profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - AES67 SAP (UDP 9875)"" dir=in action=allow protocol=UDP localport=9875 profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - AES67 RTP (UDP 5004-5020)"" dir=in action=allow protocol=UDP localport=5004-5020 profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Dante Control - UI (TCP {#AppPort})"" dir=in action=allow protocol=TCP localport={#AppPort} remoteip=LocalSubnet profile=private,domain"; Flags: runhidden waituntilterminated; Tasks: firewall

; Avvio immediato opzionale al termine dell'installazione
Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort}"; Description: "Avvia {#MyAppName}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; Arresta eventuale server attivo e rimuove tutte le regole firewall create dal setup
Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-dante-control.vbs"" -Port {#AppPort} -Stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopDanteServer"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - ARC (UDP 4440)"""; Flags: runhidden waituntilterminated; RunOnceId: "DelArcRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - ConMon (UDP 8700)"""; Flags: runhidden waituntilterminated; RunOnceId: "DelConMonRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - mDNS (UDP 5353)"""; Flags: runhidden waituntilterminated; RunOnceId: "DelMdnsRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - AES67 SAP (UDP 9875)"""; Flags: runhidden waituntilterminated; RunOnceId: "DelSapRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - AES67 RTP (UDP 5004-5020)"""; Flags: runhidden waituntilterminated; RunOnceId: "DelRtpRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Dante Control - UI (TCP {#AppPort})"""; Flags: runhidden waituntilterminated; RunOnceId: "DelUiRule"

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\DanteControlLinux');
    if DirExists(DataDir) then
    begin
      if MsgBox('Vuoi eliminare anche i preset XML e i log salvati in:' + #13#10 + DataDir, mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      begin
        DelTree(DataDir, True, True, True);
      end;
    end;
  end;
end;
