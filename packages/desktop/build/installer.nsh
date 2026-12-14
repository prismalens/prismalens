; PrismaLens's changes to electron-builder's one-click per-user NSIS installer (#1239 (a)).

; A first install never lands in a folder holding someone else's files: /D= is applied by now.
!macro customInit
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != $INSTDIR
    ClearErrors
    FindFirst $1 $2 "$INSTDIR\*.*"
    ${DoUntil} ${Errors}
      ${If} $2 != "."
      ${AndIf} $2 != ".."
        FindClose $1
        MessageBox MB_OK|MB_ICONSTOP "PrismaLens can't install into $INSTDIR: it isn't empty and isn't a previous PrismaLens install." /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      ClearErrors
      FindNext $1 $2
    ${Loop}
    FindClose $1
  ${EndIf}
!macroend

; Keep the updater's cached installer during an in-place upgrade.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; AppInfo.updaterCacheDirName for @prismalens/desktop, never a sliced installer path.
    RMDir /r "$LOCALAPPDATA\@prismalensdesktop-updater"
  ${EndIf}
!macroend

; Only the files this build shipped, so a file the user put in the folder survives (build-app.mjs writes the list).
!macro customRemoveFiles
  SetOutPath $TEMP
  Delete "$INSTDIR\resources\app-update.yml"
  !include "${BUILD_RESOURCES_DIR}\installed-files.nsh"
!macroend
