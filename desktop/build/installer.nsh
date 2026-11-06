; Picked up by electron-builder (buildResources/installer.nsh). docs/18 §Releasing.
;
; Updating over 0.2.6 or older: the old uninstaller fails with code 2 ("Failed to uninstall old application files")
; because those versions' resources\server held pnpm folders with paths over Windows' 260-character limit, which it
; can neither move nor delete — so the new version never installed. When that happens, clear the old server folder with
; robocopy (it handles long paths) and carry on: the new files are written over the old install, the app data in
; %APPDATA% is not touched. Only a folder that is really this app's install (it has resources\app.asar) is cleared.

!macro billingClearOldInstall
  ${if} $R0 != 0
    ${if} ${FileExists} "$installationDir\resources\app.asar"
      DetailPrint "The old version could not remove its files (code $R0): clearing its server folder and installing over it"
      CreateDirectory "$PLUGINSDIR\empty"
      nsExec::Exec '"$SYSDIR\robocopy.exe" "$PLUGINSDIR\empty" "$installationDir\resources\server" /MIR /R:2 /W:1 /NJH /NJS /NFL /NDL /NP'
      Pop $R1
      RMDir "$installationDir\resources\server"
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
