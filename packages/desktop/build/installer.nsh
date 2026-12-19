; Added to the Windows installer by electron-builder (buildResources/installer.nsh).
;
; Uninstalling asks whether to remove Warsha's data as well: projects' history, agents,
; paired devices and task folders (%LOCALAPPDATA%\Warsha), and the window's own storage
; (%APPDATA%\Warsha). Project folders are never touched. An update runs the uninstaller
; too, silently; it never asks then and keeps everything.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove your Warsha data on this computer?$\r$\n$\r$\nThis removes every project's history, the agents, paired devices and the task folders. Your project folders are not touched." /SD IDNO IDNO warsha_keep_data
      RMDir /r "$LOCALAPPDATA\Warsha"
      RMDir /r "$APPDATA\Warsha"
    warsha_keep_data:
  ${endIf}
!macroend
