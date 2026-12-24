; Tauri runs PREINSTALL and PREUNINSTALL before it looks for a running app and ends it by force. A forced end takes the
; watcher too and would leave the Windows taskbar hidden, so the app is asked to end first.
!include WinVer.nsh

!macro END_AERVELL HOW
  ${If} ${FileExists} "$INSTDIR\glass-spike.exe"
    ExecWait '"$INSTDIR\glass-spike.exe" ${HOW}' $0
    ${If} $0 <> 0
      nsExec::Exec 'taskkill /F /IM glass-spike.exe'
      Pop $0
      ExecWait '"$INSTDIR\glass-spike.exe" ${HOW}'
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${AtLeastBuild} 22000
    MessageBox MB_OK|MB_ICONSTOP "Aervell needs Windows 11." /SD IDOK
    Abort
  ${EndIf}
  !insertmacro END_AERVELL "--quit"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode = 1
    !insertmacro END_AERVELL "--quit"
  ${Else}
    !insertmacro END_AERVELL "--uninstall"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RmDir /r "$LOCALAPPDATA\TaskbarStudioGlassSpike"
  ${EndIf}
!macroend
