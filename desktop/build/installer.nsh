; Picked up by electron-builder (buildResources/installer.nsh). docs/18 §Releasing.
;
; Updating over 0.2.6 or older: the old uninstaller fails with code 2 ("Failed to uninstall old application files")
; because those versions' resources\server held pnpm folders with paths over Windows' 260-character limit, which it
; can neither move nor delete — so the new version never installed. When that happens, clear the old server folder with
; robocopy (it handles long paths) and carry on: the new files are written over the old install, the app data in
; %APPDATA% is not touched. Only a folder that is really this app's install (it has resources\app.asar) is cleared.

!macro billingClearOldInstall
  ${if} $R0 != 0
    ${if} ${FileExists} "$INSTDIR\resources\app.asar"
      DetailPrint "The old version could not remove its files (code $R0): clearing its server folder and installing over it"
      CreateDirectory "$PLUGINSDIR\empty"
      nsExec::Exec '"$SYSDIR\robocopy.exe" "$PLUGINSDIR\empty" "$INSTDIR\resources\server" /MIR /R:2 /W:1 /NJH /NJS /NFL /NDL /NP'
      Pop $R1
      RMDir "$INSTDIR\resources\server"
      StrCpy $R0 0
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
      DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
      SetErrorLevel 2
      Quit
    ${endIf}
  ${endIf}
!macroend

!macro customUnInstallCheck
  !insertmacro billingClearOldInstall
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro billingClearOldInstall
!macroend

; Closing the running app before its files are replaced (installer and uninstaller). The stock step left a running
; 0.2.6 open on a test PC, so its files stayed and the update only changed the version number in "Installed apps".
; First ask it to close (taskkill without /F = the window's close: the app stops its database cleanly), wait up to
; 15 s for everything running from this install folder — the app, its server and its database — to end, then end
; whatever is left.
!macro billingInstallProcs ACTION
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -ExecutionPolicy Bypass -C "$$p = @(Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith('$INSTDIR\', 'OrdinalIgnoreCase') }); ${ACTION}"`
!macroend

!macro customCheckAppRunning
  nsExec::Exec `"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  StrCpy $R9 0
  ${Do}
    !insertmacro billingInstallProcs "if ($$p.Count) { exit 0 } else { exit 1 }"
    Pop $0
    ${If} $0 != 0
    ${OrIf} $R9 >= 15
      ${ExitDo}
    ${EndIf}
    IntOp $R9 $R9 + 1
    Sleep 1000
  ${Loop}
  !insertmacro billingInstallProcs "$$p | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"
  Pop $0
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 1000
!macroend

; Updates run with the installer's own window (updates.ts: quitAndInstall not silent), so the shop sees a progress bar
; instead of nothing for a minute — a PC that showed nothing got the app opened again mid-install, from half-replaced
; files. On an update: keep the install mode of the current install (no "for all users / only for me" question), and
; at the end open the app by itself instead of waiting on the Finish page. A first install keeps the normal pages.
!macro customInstallMode
  ${if} ${isUpdated}
    ${if} $installMode == "all"
      StrCpy $isForceMachineInstall "1"
    ${else}
      StrCpy $isForceCurrentInstall "1"
    ${endif}
  ${endif}
!macroend

!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function billingFinishPre
    ${if} ${isUpdated}
      HideWindow
      Call StartApp
      Abort
    ${endif}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE billingFinishPre
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
