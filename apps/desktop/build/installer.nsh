; Included by electron-builder's NSIS script (nsis.include in electron-builder.config.ts).
;
; "Open in Lydie" on a folder in Explorer, and on a folder's background (right-click inside an open
; folder). It runs `Lydie.exe --open-folder="<folder>"`; a running Lydie gets it as a second
; instance and opens the folder in a window. SHCTX is HKCU for a per-user install and HKLM for a
; per-machine one. On Windows 11 the verb is under "Show more options".

!macro lydieFolderVerb KEY ARG
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Lydie" "" "Open in Lydie"
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Lydie" "Icon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Lydie\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--open-folder=${ARG}"'
!macroend

!macro customInstall
  !insertmacro lydieFolderVerb "Directory" "%V"
  !insertmacro lydieFolderVerb "Directory\Background" "%V"
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Lydie"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Lydie"
!macroend
