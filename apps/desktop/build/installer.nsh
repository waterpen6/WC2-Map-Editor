!include LogicLib.nsh

Var Wc2ExistingUserPath
Var Wc2ExistingMachinePath
!ifndef BUILD_UNINSTALLER
  Var Wc2ExistingInstallPath
  Var Wc2UpdateUserDataPath
!endif

!ifndef BUILD_UNINSTALLER
  Function Wc2SelectExistingInstallPath
    StrCpy $Wc2ExistingInstallPath ""


    ${If} $Wc2ExistingMachinePath != ""
      StrCpy $Wc2ExistingInstallPath $Wc2ExistingMachinePath
    ${ElseIf} $Wc2ExistingUserPath != ""
      StrCpy $Wc2ExistingInstallPath $Wc2ExistingUserPath
    ${EndIf}
  FunctionEnd
!endif

!macro customInstallMode
  ReadRegStr $Wc2ExistingUserPath HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $Wc2ExistingMachinePath HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation


  ${If} $Wc2ExistingMachinePath != ""
    StrCpy $isForceMachineInstall "1"
  ${ElseIf} $Wc2ExistingUserPath != ""
    StrCpy $isForceCurrentInstall "1"
  ${EndIf}
!macroend

!macro customInit
  StrCpy $Wc2UpdateUserDataPath ""

  ${StdUtils.GetParameter} $Wc2UpdateUserDataPath "wc2-user-data-dir" ""
  ReadRegStr $Wc2ExistingUserPath HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $Wc2ExistingMachinePath HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  Call Wc2SelectExistingInstallPath
  ${If} $Wc2ExistingInstallPath != ""

    StrCpy $INSTDIR $Wc2ExistingInstallPath
  ${EndIf}
  ${If} $Wc2UpdateUserDataPath == ""
  ${AndIf} ${FileExists} "$INSTDIR\.wc2-user-data-path"
    ClearErrors
    FileOpen $0 "$INSTDIR\.wc2-user-data-path" r
    ${IfNot} ${Errors}
      FileReadUTF16LE $0 $Wc2UpdateUserDataPath
      FileClose $0
    ${EndIf}
    ${If} ${Errors}
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ${If} $Wc2UpdateUserDataPath != ""
    ClearErrors
    FileOpen $0 "$INSTDIR\.wc2-user-data-path.next" w
    ${IfNot} ${Errors}
      FileWriteUTF16LE $0 "$Wc2UpdateUserDataPath"
      FileClose $0
    ${EndIf}
    ${If} ${Errors}
      SetErrorLevel 2
      Quit
    ${EndIf}
    System::Call 'kernel32::MoveFileExW(w "$INSTDIR\.wc2-user-data-path.next", w "$INSTDIR\.wc2-user-data-path", i 9) i .r0'
    ${If} $0 = 0
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  PageEx custom
    PageCallbacks Wc2UpgradePathGuardPre Wc2UpgradePathGuardLeave
  PageExEnd
!macroend

!ifndef BUILD_UNINSTALLER
  Function Wc2UpgradePathGuardPre
    Call Wc2SelectExistingInstallPath
    ${If} $Wc2ExistingInstallPath == ""
      Abort
    ${EndIf}



    ${If} $INSTDIR != $Wc2ExistingInstallPath
      StrCpy $INSTDIR $Wc2ExistingInstallPath
      MessageBox MB_OK|MB_ICONINFORMATION "$(reinstallUpgrade)$\r$\n$Wc2ExistingInstallPath"
    ${EndIf}
    Abort
  FunctionEnd

  Function Wc2UpgradePathGuardLeave
    Call Wc2SelectExistingInstallPath
    ${If} $Wc2ExistingInstallPath != ""
      ${If} $INSTDIR != $Wc2ExistingInstallPath
        StrCpy $INSTDIR $Wc2ExistingInstallPath
      ${EndIf}
    ${EndIf}
  FunctionEnd
!endif
