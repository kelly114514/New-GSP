; Tauri 默认的关联宏会在同版本覆盖安装时将自己的类型写进备份值。
; 保留安装新版之前的关联，让最终卸载恢复正确的默认程序。
Var PreviousGspAssociation
Var PreviousNgspAssociation

!macro newgsp_remember EXT CLASS OUTPUT
  ReadRegStr ${OUTPUT} SHCTX "Software\Classes\.${EXT}" ""
  ${If} ${OUTPUT} == "${CLASS}"
    ReadRegStr ${OUTPUT} SHCTX "Software\Classes\.${EXT}" "${CLASS}_backup"
    ${If} ${OUTPUT} == "${CLASS}"
      StrCpy ${OUTPUT} ""
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro newgsp_remember "gsp" "原版课件" $PreviousGspAssociation
  !insertmacro newgsp_remember "ngsp" "新版课件" $PreviousNgspAssociation
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\.gsp" "原版课件_backup" "$PreviousGspAssociation"
  WriteRegStr SHCTX "Software\Classes\.ngsp" "新版课件_backup" "$PreviousNgspAssociation"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; 如果用户在安装后换了默认程序，卸载时保留用户后来选择的关联。
  !insertmacro newgsp_remember "gsp" "原版课件" $PreviousGspAssociation
  !insertmacro newgsp_remember "ngsp" "新版课件" $PreviousNgspAssociation
  WriteRegStr SHCTX "Software\Classes\.gsp" "原版课件_backup" "$PreviousGspAssociation"
  WriteRegStr SHCTX "Software\Classes\.ngsp" "新版课件_backup" "$PreviousNgspAssociation"
!macroend
