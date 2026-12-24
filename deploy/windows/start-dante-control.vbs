' Avvia launcher.ps1 senza mostrare una finestra di console PowerShell
Option Explicit
Dim shell, fso, scriptDir, psCmd, extraArgs, i
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
extraArgs = ""
For i = 0 To WScript.Arguments.Count - 1
  extraArgs = extraArgs & " " & WScript.Arguments(i)
Next
psCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "\launcher.ps1""" & extraArgs
shell.Run psCmd, 0, False
