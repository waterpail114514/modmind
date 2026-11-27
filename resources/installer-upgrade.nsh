!include "getProcessInfo.nsh"
!define MODMIND_UPGRADE_HOOK_PATH "${__FILEDIR__}\installer-upgrade-hook.nsh"
Var pid

; Keep electron-builder's process checks, including the uninstaller checks.
!macro customCheckAppRunning
  ; Newer templates initialize this only on their non-custom branch.
  !ifmacrodef IS_POWERSHELL_AVAILABLE
    !insertmacro IS_POWERSHELL_AVAILABLE
  !endif
  !insertmacro _CHECK_APP_RUNNING
  ; installUtil.nsh has been expanded by this point. Replace only its call
  ; macro, not the bundled template or signed uninstaller generation.
  !ifndef BUILD_UNINSTALLER
    !include "${MODMIND_UPGRADE_HOOK_PATH}"
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
Var ModMindUpgradeRoot
Var ModMindUpgradeCommand
Var ModMindUpgradeUninstaller
Var ModMindUpgradeDirectory
Var ModMindUpgradeArguments
Var ModMindUpgradeBackup
Var ModMindUpgradeBackupTarget
Var ModMindUpgradeBackupInPlace
Var ModMindUpgradeCommitted
Var ModMindUpgradeLog
Var ModMindUpgradeMessage
Var ModMindUpgradeResult
Var ModMindUpgradeUninstallResult
Var ModMindUpgradeRecordMatches
Var ModMindUpgradeAttempt
Var ModMindUpgradeFinished
Var ModMindPreviousVersion
Var ModMindUninstallTemp
Var ModMindSavedTemp
Var ModMindSavedTmp
Var ModMindTempRedirected

!macro ModMindReadUpgradeRegistry OUTPUT KEY VALUE
  ${If} $ModMindUpgradeRoot == "HKEY_CURRENT_USER"
    ReadRegStr ${OUTPUT} HKCU "${KEY}" "${VALUE}"
  ${Else}
    ReadRegStr ${OUTPUT} SHELL_CONTEXT "${KEY}" "${VALUE}"
  ${EndIf}
!macroend

!macro ModMindUpgradeFunctions
Function ModMindLogUpgrade
  Push $0
  Push $1
  ${If} $ModMindUpgradeLog == ""
    System::Call 'kernel32::GetCurrentProcessId() i.r0'
    StrCpy $ModMindUpgradeLog "$TEMP\ModMind-install-${VERSION}-$0.log"
  ${EndIf}
  ClearErrors
  FileOpen $0 "$ModMindUpgradeLog" a
  ${IfNot} ${Errors}
    FileSeek $0 0 END $1
    ${If} $1 == 0
      FileWriteWord $0 0xFEFF
    ${EndIf}
    FileWriteUTF16LE $0 "$ModMindUpgradeMessage$\r$\n"
    FileClose $0
  ${EndIf}
  Pop $1
  Pop $0
  ClearErrors
FunctionEnd

Function ModMindUninstallOldVersion
  Pop $ModMindUpgradeRoot
  StrCpy $ModMindUpgradeCommand ""
  !insertmacro ModMindReadUpgradeRegistry $ModMindUpgradeCommand "${UNINSTALL_REGISTRY_KEY}" UninstallString
  !ifdef UNINSTALL_REGISTRY_KEY_2
    ${If} $ModMindUpgradeCommand == ""
      !insertmacro ModMindReadUpgradeRegistry $ModMindUpgradeCommand "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    ${EndIf}
  !endif
  ${If} $ModMindUpgradeCommand == ""
    ; Preserve upstream handling of a fresh installation.
    Push $ModMindUpgradeRoot
    Call uninstallOldVersion
    Return
  ${EndIf}

  ; Capture this before the old uninstaller removes its registry values.
  !insertmacro ModMindReadUpgradeRegistry $ModMindPreviousVersion "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  !ifdef UNINSTALL_REGISTRY_KEY_2
    ${If} $ModMindPreviousVersion == ""
      !insertmacro ModMindReadUpgradeRegistry $ModMindPreviousVersion "${UNINSTALL_REGISTRY_KEY_2}" DisplayVersion
    ${EndIf}
  !endif

  Push $ModMindUpgradeCommand
  Call GetInQuotes
  Pop $ModMindUpgradeUninstaller
  !insertmacro ModMindReadUpgradeRegistry $ModMindUpgradeDirectory "${INSTALL_REGISTRY_KEY}" InstallLocation
  Call ModMindCheckUpgradeRecord
  ${If} $ModMindUpgradeDirectory == ""
  ${AndIf} $ModMindUpgradeUninstaller != ""
    Push $ModMindUpgradeUninstaller
    Call GetFileParent
    Pop $ModMindUpgradeDirectory
  ${EndIf}
  ${If} $ModMindUpgradeDirectory == ""
    StrCpy $ModMindUpgradeResult "旧版安装记录缺少安装路径"
    Goto unsafe_upgrade
  ${EndIf}
  !ifdef MODMIND_FEATURE_TEST_INPLACE_UPGRADE
    ; The test app has a stable file layout and a separate identity. Updating
    ; it in place avoids launching a temporary copy of the old uninstaller.
    GetFullPathName $0 "$ModMindUpgradeDirectory"
    GetFullPathName $1 "$INSTDIR"
    ${If} $0 != $1
      StrCpy $ModMindUpgradeResult "测试版升级请使用原安装目录"
      Goto unsafe_upgrade
    ${EndIf}
    ${If} $ModMindUpgradeRoot == "HKEY_CURRENT_USER"
    ${AndIf} $installMode == "all"
      StrCpy $ModMindUpgradeResult "测试版升级请保留原安装范围"
      Goto unsafe_upgrade
    ${EndIf}
    IfFileExists "$0\${APP_EXECUTABLE_FILENAME}" 0 feature_test_invalid_install
    IfFileExists "$0\resources\app.asar" 0 feature_test_invalid_install
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    IntOp $1 $1 & 0x400
    ${If} $1 != 0
      feature_test_invalid_install:
      StrCpy $ModMindUpgradeResult "测试版安装文件缺失或目录是链接，请修复原安装"
      Goto unsafe_upgrade
    ${EndIf}
    StrCpy $ModMindUpgradeMessage "same-directory test upgrade; existing files retained; old uninstaller not launched; directory=$ModMindUpgradeDirectory"
    Call ModMindLogUpgrade
    StrCpy $R0 0
    ClearErrors
    Return
  !endif
  StrCpy $ModMindUpgradeArguments "/allusers"
  ${If} $installMode == "CurrentUser"
  ${OrIf} $ModMindUpgradeRoot == "HKEY_CURRENT_USER"
    StrCpy $ModMindUpgradeArguments "/currentuser"
  ${EndIf}
  ; Upgrades must never ask an old uninstaller to delete application data.
  StrCpy $ModMindUpgradeArguments "$ModMindUpgradeArguments --updated /KEEP_APP_DATA"
  StrCpy $0 "true"
  !ifdef allowToChangeInstallationDirectory
    ${IfNot} ${isUpdated}
      StrCpy $0 "false"
    ${EndIf}
  !endif
  ${If} $0 == "true"
    !insertmacro ModMindReadUpgradeRegistry $0 "${INSTALL_REGISTRY_KEY}" KeepShortcuts
    ${If} $0 == "true"
    ${AndIf} ${FileExists} "$appExe"
      StrCpy $ModMindUpgradeArguments "$ModMindUpgradeArguments --keep-shortcuts"
    ${EndIf}
  ${EndIf}
  StrCpy $ModMindUpgradeAttempt 0
  Call ModMindPrepareUninstallTemp
  ${If} $ModMindUpgradeResult == "old-directory-missing"
    StrCpy $ModMindUpgradeMessage "stale installation record; old directory absent=$ModMindUpgradeDirectory target=$INSTDIR"
    Call ModMindLogUpgrade
    StrCpy $R0 0
    Return
  ${EndIf}
  ${If} $ModMindUpgradeResult != 0
    Goto unsafe_upgrade
  ${EndIf}

  retry_uninstall:
  IntOp $ModMindUpgradeAttempt $ModMindUpgradeAttempt + 1
  StrCpy $ModMindUpgradeUninstallResult "launch-failed"
  ClearErrors
  CopyFiles /SILENT "$ModMindUpgradeUninstaller" "$PLUGINSDIR\old-uninstaller.exe"
  ${IfNot} ${Errors}
    ClearErrors
    ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S $ModMindUpgradeArguments _?=$ModMindUpgradeDirectory' $ModMindUpgradeUninstallResult
  ${EndIf}
  ${If} ${Errors}
    ClearErrors
    ExecWait '"$ModMindUpgradeUninstaller" /S $ModMindUpgradeArguments _?=$ModMindUpgradeDirectory' $ModMindUpgradeUninstallResult
    ${If} ${Errors}
      StrCpy $ModMindUpgradeUninstallResult "launch-failed"
    ${EndIf}
  ${EndIf}
  Call ModMindRestoreUninstallTemp
  StrCpy $ModMindUpgradeMessage "uninstall attempt=$ModMindUpgradeAttempt result=$ModMindUpgradeUninstallResult root=$ModMindUpgradeRoot directory=$ModMindUpgradeDirectory executable=$ModMindUpgradeUninstaller"
  Call ModMindLogUpgrade
  ${If} $ModMindUpgradeUninstallResult == 0
    StrCpy $R0 0
    ClearErrors
    Return
  ${EndIf}
  ${If} $ModMindUpgradeAttempt < 2
    Sleep 1000
    Call ModMindActivateUninstallTemp
    Goto retry_uninstall
  ${EndIf}

  Call ModMindCheckUpgradeBackup
  ${If} $ModMindUpgradeResult != 0
    Goto unsafe_upgrade
  ${EndIf}
  ${If} $ModMindUpgradeUninstallResult == "launch-failed"
    StrCpy $0 "旧版卸载程序无法启动。"
  ${Else}
    StrCpy $0 "旧版卸载失败（退出码 $ModMindUpgradeUninstallResult）。"
  ${EndIf}
  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$0$\r$\n旧目录：$ModMindUpgradeDirectory$\r$\n安装到：$INSTDIR$\r$\n$\r$\n是否将旧目录完整保留为备份，然后继续安装？" /SD IDNO IDYES repair_upgrade
  SetErrorLevel 2
  Quit

  repair_upgrade:
  Call ModMindStageUpgradeBackup
  ${If} $ModMindUpgradeResult != 0
    unsafe_upgrade:
    StrCpy $ModMindUpgradeMessage "repair refused reason=$ModMindUpgradeResult directory=$ModMindUpgradeDirectory target=$INSTDIR"
    Call ModMindLogUpgrade
    MessageBox MB_OK|MB_ICONSTOP "安装已停止。$\r$\n原因：$ModMindUpgradeResult$\r$\n旧目录：$ModMindUpgradeDirectory$\r$\n日志：$ModMindUpgradeLog" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $R0 0
  ClearErrors
FunctionEnd

Function ModMindNormalizeUpgradePath
  Exch $0
  Push $1
  ClearErrors
  GetFullPathName $1 "$0"
  ${If} ${Errors}
    ; NSIS needs an existing path to expand its long name. The selected
    ; destination and a stale recorded directory may not exist yet.
    System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i.r0'
    ${If} $0 == 0
    ${OrIf} $0 >= ${NSIS_MAX_STRLEN}
      StrCpy $1 ""
    ${EndIf}
  ${EndIf}
  StrCpy $0 $1
  Pop $1
  Exch $0
  ClearErrors
FunctionEnd

Function ModMindCheckUpgradeRecord
  StrCpy $ModMindUpgradeRecordMatches 0
  ${If} $ModMindUpgradeDirectory == ""
  ${OrIf} $ModMindUpgradeUninstaller == ""
    Return
  ${EndIf}
  ${If} $ModMindUpgradeRoot == "HKEY_CURRENT_USER"
  ${AndIf} $installMode == "all"
    Return
  ${EndIf}
  System::Call 'shlwapi::PathIsRelativeW(w "$ModMindUpgradeDirectory") i.r0'
  Push "$ModMindUpgradeDirectory\."
  Call ModMindNormalizeUpgradePath
  Pop $1
  System::Call 'shlwapi::PathIsRootW(w r1) i.r2'
  ${If} $0 != 0
  ${OrIf} $1 == ""
  ${OrIf} $2 != 0
    Return
  ${EndIf}
  Push $ModMindUpgradeUninstaller
  Call ModMindNormalizeUpgradePath
  Pop $2
  ${If} $2 == "$1\${UNINSTALL_FILENAME}"
    StrCpy $ModMindUpgradeRecordMatches 1
  ${EndIf}
FunctionEnd

Function ModMindPrepareUninstallTemp
  StrCpy $ModMindUpgradeResult "无法准备旧版本同盘临时目录"
  Push "$ModMindUpgradeDirectory\."
  Call ModMindNormalizeUpgradePath
  Pop $0
  ${If} $0 == ""
    Return
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
  Pop $2
  ${If} $1 == -1
    ${If} $ModMindUpgradeRecordMatches == 1
      ${If} $2 == 2
      ${OrIf} $2 == 3
        StrCpy $ModMindUpgradeResult "old-directory-missing"
        Return
      ${EndIf}
    ${EndIf}
    StrCpy $ModMindUpgradeResult "无法访问旧目录（Windows 错误 $2）"
    Return
  ${EndIf}
  IntOp $1 $1 & 0x410
  ${If} $1 != 16
    StrCpy $ModMindUpgradeResult "旧路径是目录链接或指向文件"
    Return
  ${EndIf}
  Push $0
  Call GetFileParent
  Pop $1
  ClearErrors
  GetTempFileName $2 "$1"
  ${If} ${Errors}
    Return
  ${EndIf}
  Delete "$2"
  StrCpy $ModMindUninstallTemp "$2-ModMind-upgrade-temp"
  CreateDirectory "$ModMindUninstallTemp"
  ${If} ${Errors}
    Return
  ${EndIf}
  ReadEnvStr $ModMindSavedTemp "TEMP"
  ReadEnvStr $ModMindSavedTmp "TMP"
  Call ModMindActivateUninstallTemp
  StrCpy $ModMindUpgradeResult 0
  StrCpy $ModMindUpgradeMessage "uninstall temporary directory=$ModMindUninstallTemp (same volume as old installation)"
  Call ModMindLogUpgrade
FunctionEnd

Function ModMindActivateUninstallTemp
  ; --updated moves the old files into the child NSIS temporary directory.
  ; Keep it on the old installation's volume so Rename does not copy the app
  ; into a potentially full system drive. Never alter the user's environment.
  CreateDirectory "$ModMindUninstallTemp"
  System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w "$ModMindUninstallTemp") i.r0'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w "$ModMindUninstallTemp") i.r1'
  StrCpy $ModMindTempRedirected 1
FunctionEnd

Function ModMindRestoreUninstallTemp
  ${If} $ModMindTempRedirected != 1
    Return
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w "$ModMindSavedTemp")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w "$ModMindSavedTmp")'
  StrCpy $ModMindTempRedirected 0
  ; Do not recursively remove a failed uninstaller's retained files.
  RMDir "$ModMindUninstallTemp"
FunctionEnd

Function ModMindCheckUpgradeBackup
  StrCpy $ModMindUpgradeResult "旧版安装路径无效"
  ${If} $ModMindUpgradeBackup != ""
    Return
  ${EndIf}
  ; A secondary per-user uninstall during an all-users migration must not
  ; replace another installation or silently change its ownership/scope.
  ${If} $ModMindUpgradeRoot == "HKEY_CURRENT_USER"
  ${AndIf} $installMode == "all"
    StrCpy $ModMindUpgradeResult "安装范围改变，无法自动修复"
    Return
  ${EndIf}
  ${If} $ModMindUpgradeDirectory == ""
    Return
  ${EndIf}
  Push "$ModMindUpgradeDirectory\."
  Call ModMindNormalizeUpgradePath
  Pop $0
  Push "$INSTDIR\."
  Call ModMindNormalizeUpgradePath
  Pop $1
  ${If} $0 == ""
  ${OrIf} $1 == ""
    Return
  ${EndIf}
  System::Call 'shlwapi::PathIsRootW(w r0) i.r2'
  ${If} $2 != 0
    Return
  ${EndIf}
  ${If} $ModMindUpgradeRecordMatches != 1
  ${OrIf} $ModMindUpgradeUninstallResult != "launch-failed"
    ${If} $0 != $1
      StrCpy $ModMindUpgradeResult "请使用原安装目录修复旧版本"
      Return
    ${EndIf}
    StrCpy $ModMindUpgradeResult "旧版应用文件缺失，且安装记录无法用于恢复"
    IfFileExists "$0\${APP_EXECUTABLE_FILENAME}" 0 backup_checked
    IfFileExists "$0\resources\app.asar" 0 backup_checked
  ${ElseIf} $0 != $1
    System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r2'
    System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r3'
    ${If} $2 != 0
    ${OrIf} $3 != 0
      StrCpy $ModMindUpgradeResult "新旧目录互相包含，请选择独立的安装目录"
      Return
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r2 ?e'
  Pop $3
  ${If} $2 == -1
    StrCpy $ModMindUpgradeResult "无法访问旧目录（Windows 错误 $3）"
    Return
  ${EndIf}
  IntOp $2 $2 & 0x410
  ${If} $2 != 16
    StrCpy $ModMindUpgradeResult "旧路径是目录链接或指向文件"
    Return
  ${EndIf}
  StrCpy $ModMindUpgradeResult 0
  backup_checked:
FunctionEnd

Function ModMindStageUpgradeBackup
  Call ModMindCheckUpgradeBackup
  ${If} $ModMindUpgradeResult != 0
    Return
  ${EndIf}
  StrCpy $ModMindUpgradeBackupInPlace 0
  ${If} $0 == $1
    StrCpy $ModMindUpgradeBackupInPlace 1
  ${EndIf}
  ; A sibling backup keeps the directory rename on the same filesystem.
  Push $0
  Call GetFileParent
  Pop $1
  ClearErrors
  GetTempFileName $2 "$1"
  ${If} ${Errors}
    StrCpy $ModMindUpgradeResult "无法在旧目录旁创建备份"
    Return
  ${EndIf}
  Delete "$2"
  StrCpy $2 "$2-ModMind-backup"
  SetOutPath "$TEMP"
  ClearErrors
  ; MoveFileW never copies across volumes and reports the actual Win32 error.
  System::Call 'kernel32::MoveFileW(w r0, w r2) i.r1 ?e'
  Pop $3
  ${If} $1 == 0
    StrCpy $ModMindUpgradeResult "目录备份失败，Windows 错误 $3"
  ${Else}
    StrCpy $ModMindUpgradeBackup "$2"
    StrCpy $ModMindUpgradeBackupTarget "$0"
    StrCpy $ModMindUpgradeResult 0
    StrCpy $ModMindUpgradeMessage "repair backup=$ModMindUpgradeBackup original=$ModMindUpgradeBackupTarget target=$INSTDIR"
    Call ModMindLogUpgrade
  ${EndIf}
FunctionEnd

Function .onGUIEnd
  Call ModMindFinishUpgrade
FunctionEnd

Function .onInstFailed
  Call ModMindFinishUpgrade
FunctionEnd

Function ModMindFinishUpgrade
  ${If} $ModMindUpgradeBackup == ""
    Return
  ${EndIf}
  ${If} $ModMindUpgradeFinished == 1
    Return
  ${EndIf}
  StrCpy $ModMindUpgradeFinished 1
  ${If} $ModMindUpgradeCommitted == 1
    StrCpy $ModMindUpgradeMessage "repair completed; retained backup=$ModMindUpgradeBackup"
    Call ModMindLogUpgrade
    MessageBox MB_OK|MB_ICONINFORMATION "修复安装已完成。旧版目录已保留在：$\r$\n$ModMindUpgradeBackup$\r$\n$\r$\n如旧目录中存放过项目或其他个人文件，可从此处取回。" /SD IDOK
    Return
  ${EndIf}
  ; The new target only needs moving when it blocks restoration in place.
  SetOutPath "$TEMP"
  StrCpy $1 "$INSTDIR"
  ClearErrors
  ${If} $ModMindUpgradeBackupInPlace != 1
    Goto restore_backup
  ${EndIf}
  IfFileExists "$ModMindUpgradeBackupTarget\*.*" 0 restore_backup
  StrCpy $1 "$ModMindUpgradeBackup-incomplete"
  Rename "$ModMindUpgradeBackupTarget" "$1"
  IfErrors restore_failed
  restore_backup:
  ClearErrors
  Rename "$ModMindUpgradeBackup" "$ModMindUpgradeBackupTarget"
  IfErrors restore_failed
  StrCpy $ModMindUpgradeMessage "repair cancelled/failed; restored=$ModMindUpgradeBackupTarget install-files=$1"
  Call ModMindLogUpgrade
  Return
  restore_failed:
  StrCpy $ModMindUpgradeMessage "restore failed; old files retained=$ModMindUpgradeBackup target=$ModMindUpgradeBackupTarget"
  Call ModMindLogUpgrade
  MessageBox MB_OK|MB_ICONSTOP "安装未完成，旧版文件仍保留在：$\r$\n$ModMindUpgradeBackup$\r$\n自动恢复目录失败，请保留该备份。$\r$\n日志：$ModMindUpgradeLog" /SD IDOK
  SetErrorLevel 2
FunctionEnd
!macroend
!endif
