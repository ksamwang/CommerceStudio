!macro customInstall
  nsExec::ExecToStack '"$INSTDIR\resources\runtime\node.exe" "$INSTDIR\resources\install-runtime.cjs" install'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Application resource installation failed ($0).$\r$\n$1" /SD IDOK
    Abort
  ${EndIf}
  nsExec::ExecToStack '"$INSTDIR\resources\runtime\node.exe" "$INSTDIR\resources\install-browser-native.mjs" --source "$INSTDIR\resources\runtime\commerce-browser-native.exe" --extension-directory "$INSTDIR\resources\extensions\chrome" --owner "$INSTDIR"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Browser component installation failed ($0).$\r$\n$1" /SD IDOK
    Abort
  ${EndIf}
  CreateShortCut "$SMPROGRAMS\CommerceStudio Browser Extension.lnk" "$WINDIR\explorer.exe" '"$INSTDIR\resources\extensions"'
!macroend

!macro customUnInstall
  FileOpen $2 "$TEMP\CommerceStudio-uninstall.log" w
  # Node can remove resource paths longer than the NSIS file APIs can handle.
  nsExec::ExecToStack '"$INSTDIR\resources\runtime\node.exe" "$INSTDIR\resources\install-runtime.cjs" uninstall'
  Pop $0
  Pop $1
  FileWrite $2 "Application cleanup ($0): $1$\r$\n"
  ${If} $0 != 0
    DetailPrint "Application resource cleanup failed ($0): $1"
  ${EndIf}
  # Upgrades keep the registration alive until the new installer replaces it.
  ${IfNot} ${isUpdated}
    nsExec::ExecToStack '"$INSTDIR\resources\runtime\node.exe" "$INSTDIR\resources\install-browser-native.mjs" --uninstall --extension-directory "$INSTDIR\resources\extensions\chrome" --owner "$INSTDIR"'
    Pop $0
    Pop $1
    FileWrite $2 "Browser cleanup ($0): $1$\r$\n"
    ${If} $0 != 0
      DetailPrint "Browser component cleanup failed ($0): $1"
    ${EndIf}
    Delete "$SMPROGRAMS\CommerceStudio Browser Extension.lnk"
  ${Else}
    FileWrite $2 "Upgrade: keeping browser registration.$\r$\n"
  ${EndIf}
  FileClose $2
!macroend
