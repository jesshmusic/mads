; MADS keeps everything in one MADS folder and nothing in AppData (owner, 2026-12-17; rule in apps/broker/src/home.cjs):
; the program goes in <MADS>\app, with data and backups beside it. Uninstalling removes only <MADS>\app.
; electron-builder includes this file after its defines and before its own script, so code that uses its includes
; (LogicLib, StrContains, FileFunc, multiUser) lives in macros that it inserts later.

!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose your MADS folder. MADS installs the program in its app folder and keeps your data and backups beside it, private to your Windows account. Nothing goes in AppData or Program Files."

; electron-builder copies the installer into LocalAppData for an updater MADS does not use. Point that copy at the NUL
; device (any number of .. ends at the drive root, where NUL is the device): nothing is written, and the template does not
; check the result. The real name is kept to remove a copy an earlier installer left.
!ifndef APP_INSTALLER_STORE_FILE
  !error "electron-builder no longer defines APP_INSTALLER_STORE_FILE before this file; recheck the installer cache"
!endif
!define MADS_OLD_INSTALLER_STORE "${APP_INSTALLER_STORE_FILE}"
!undef APP_INSTALLER_STORE_FILE
!define APP_INSTALLER_STORE_FILE "..\..\..\..\..\..\..\..\..\..\..\..\..\..\..\..\NUL"

; Turns $INSTDIR into <MADS folder>\app. The chosen folder is the MADS folder; one not named ${APP_FILENAME} (in any
; case) gets a ${APP_FILENAME} folder inside it, and the name is written exactly as ${APP_FILENAME} so electron-builder's
; own case-sensitive check adds nothing after app. AppData and Program Files become C:\${APP_FILENAME}.
!macro madsAppFolder
  Push $0
  Push $1
  StrCpy $0 "$INSTDIR" "" -1
  ${If} $0 == "\"
    StrCpy $INSTDIR "$INSTDIR" -1
  ${EndIf}
  StrCpy $0 "$INSTDIR" "" -4
  ${If} $0 == "\app"
    StrCpy $INSTDIR "$INSTDIR" -4
  ${EndIf}
  ${StrContains} $0 "\AppData\" "$INSTDIR\"
  ${If} $0 == ""
    ${StrContains} $0 "$LOCALAPPDATA\" "$INSTDIR\"
  ${EndIf}
  ${If} $0 == ""
    ${StrContains} $0 "$APPDATA\" "$INSTDIR\"
  ${EndIf}
  ${If} $0 == ""
    ${StrContains} $0 "$PROGRAMFILES64\" "$INSTDIR\"
  ${EndIf}
  ${If} $0 == ""
    ${StrContains} $0 "$PROGRAMFILES32\" "$INSTDIR\"
  ${EndIf}
  ${If} $0 != ""
    StrCpy $INSTDIR "C:\${APP_FILENAME}"
  ${EndIf}
  ${GetFileName} "$INSTDIR" $0
  ${GetParent} "$INSTDIR" $1
  ${If} $0 == "${APP_FILENAME}"
    StrCpy $INSTDIR "$1\${APP_FILENAME}"
  ${Else}
    StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
  ${EndIf}
  StrCpy $INSTDIR "$INSTDIR\app"
  Pop $1
  Pop $0
!macroend

; The MADS folder belongs to this Windows account only (plus SYSTEM and Administrators), set before any file is copied
; into it or run from it. The installer runs the app's own rule, apps/broker/src/make-private.ps1 (the same script the app
; runs on every start), from its own staging folder with Windows PowerShell: the account comes from the installer's
; process token, the folder's list is replaced in one write, and everything already inside (an earlier app folder, data
; and backups) is checked and repaired. Windows PowerShell's own profile files go to the staging folder too (USERPROFILE,
; then restored). If the folder cannot be made private, nothing is installed.
!macro madsSecureFolder
  Push $0
  Push $1
  Push $2
  Push $3
  InitPluginsDir
  File "/oname=$PLUGINSDIR\make-private.ps1" "${PROJECT_DIR}\..\broker\src\make-private.ps1"
  ${GetParent} "$INSTDIR" $0
  CreateDirectory "$0"
  ReadEnvStr $2 USERPROFILE
  ReadEnvStr $3 LOCALAPPDATA
  System::Call 'kernel32::SetEnvironmentVariable(t "USERPROFILE", t "$PLUGINSDIR")'
  System::Call 'kernel32::SetEnvironmentVariable(t "LOCALAPPDATA", t "$PLUGINSDIR")'
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\make-private.ps1" -Root "$0"'
  Pop $1
  System::Call 'kernel32::SetEnvironmentVariable(t "USERPROFILE", t "$2")'
  System::Call 'kernel32::SetEnvironmentVariable(t "LOCALAPPDATA", t "$3")'
  ${If} $1 != "0"
    MessageBox MB_OK|MB_ICONSTOP "MADS could not make $0 private to your Windows account (code $1). Nothing was installed; choose another folder and install again." /SD IDOK
    Quit
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; Silent installs (/S, /D=) and the first folder shown. A silent install secures its folder here, before any file.
!macro customInit
  !insertmacro madsAppFolder
  ${If} ${Silent}
    !insertmacro madsSecureFolder
  ${EndIf}
!macroend

; Adds no page. MADS installs for the current user only: the install-mode page ("Anyone using this computer" puts it
; in Program Files, which MADS refuses) is skipped from its pre function.
!macro customWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_PRE madsSkipInstallMode
!macroend

; The last word before files are copied, whatever was typed or chosen.
!macro customPageAfterChangeDir
  Page custom madsFolderPage
  Function madsFolderPage
    !insertmacro madsAppFolder
    !insertmacro madsSecureFolder
  FunctionEnd
  Function madsSkipInstallMode
    !insertmacro setInstallModePerUser
    !insertmacro madsAppFolder
    Abort
  FunctionEnd
!macroend

!macro customInstall
  Push $0
  ; A copy of an earlier installer that electron-builder left in LocalAppData.
  Delete "$LOCALAPPDATA\${MADS_OLD_INSTALLER_STORE}"
  ${GetParent} "$LOCALAPPDATA\${MADS_OLD_INSTALLER_STORE}" $0
  RMDir "$0"
  Pop $0
!macroend
