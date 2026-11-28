Option Explicit
' B站下载助手 · 后台服务静默启动器（无窗口）
' 计划任务 / 手动双击都用它
Dim fso, sh, dir
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run """" & dir & "\node.exe"" """ & dir & "\server.js""", 0, False
