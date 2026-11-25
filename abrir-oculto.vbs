' Lunatic: corre start.bat sin mostrar ninguna ventana.
' Lo usan el acceso directo del escritorio y la tarea programada.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
args = ""
For Each a In WScript.Arguments
  args = args & " " & a
Next
If sh.Run("cmd /c where node >nul 2>nul", 0, True) <> 0 Then
  MsgBox "Node.js no esta instalado. Instalalo desde https://nodejs.org y volve a abrir el asistente.", 48, "Lunatic"
  WScript.Quit 1
End If
sh.CurrentDirectory = dir
sh.Run "cmd /c """ & dir & "\start.bat""" & args, 0, False
