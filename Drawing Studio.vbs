' Starts Drawing Studio without a console window. Double-click this file (or the desktop shortcut).
' A drawing file passed to it (a double-clicked .sdrw) is opened.
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = here
q = Chr(34)
cmd = q & here & "\.venv\Scripts\pythonw.exe" & q & " " & q & here & "\app\server.py" & q
If WScript.Arguments.Count > 0 Then cmd = cmd & " " & q & WScript.Arguments(0) & q
sh.Run cmd, 0, False
