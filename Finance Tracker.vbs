' Finance Tracker launcher: starts the local server with no console window
' and opens the app. Double-click this file (or the desktop shortcut).
Option Explicit
Dim fso, sh, here, node, candidates, c
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)

node = "node"
candidates = Array( _
  sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
  sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe"))
For Each c In candidates
  If fso.FileExists(c) Then node = """" & c & """" : Exit For
Next

sh.CurrentDirectory = here
On Error Resume Next
sh.Run node & " --no-warnings """ & here & "\server.js""", 0, False
If Err.Number <> 0 Then
  MsgBox "Could not start Finance Tracker." & vbCrLf & vbCrLf & _
    "It needs Node.js (version 22.13 or newer) from https://nodejs.org", vbExclamation, "Finance Tracker"
End If
