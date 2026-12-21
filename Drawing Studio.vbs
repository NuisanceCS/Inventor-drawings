' Starts Drawing Studio without a console window. Double-click this file (or the desktop shortcut).
' A drawing file passed to it (a double-clicked .sdrw) is opened.
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = here
q = Chr(34)
py = here & "\python\pythonw.exe" ' the installed app carries its own Python
If Not fso.FileExists(py) Then py = here & "\.venv\Scripts\pythonw.exe"
cmd = q & py & q & " " & q & here & "\app\launch.py" & q
If WScript.Arguments.Count > 0 Then cmd = cmd & " " & q & WScript.Arguments(0) & q
sh.Run cmd, 0, False
