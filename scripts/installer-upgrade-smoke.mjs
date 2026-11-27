import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const { getMakeNsisPath, getNsisPluginsPath } = require('app-builder-lib/out/toolsets/windows')
const compiler = process.env.MODMIND_MAKENSIS
  ? { path: process.env.MODMIND_MAKENSIS }
  : await getMakeNsisPath('0.0.0')
const nsis = compiler.path
const plugins = process.env.MODMIND_MAKENSIS
  ? path.resolve(path.dirname(nsis), '../../nsis-resources-3.4.1/plugins')
  : await getNsisPluginsPath('0.0.0')
const templates = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis')
const evidenceRoot = path.join(root, 'test-results/installer-upgrade')
await fs.mkdir(evidenceRoot, { recursive: true })
const work = await fs.mkdtemp(path.join(evidenceRoot, 'nsis-'))
const quote = value => value.replaceAll('$', '$$')

function run(file, args, input) {
  const env = file === nsis ? { ...process.env, ...compiler.env } : process.env
  const result = spawnSync(file, args, { cwd: work, input, env, encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `${file}: ${result.stdout}\n${result.stderr}`)
  return result
}

// Exercise the actual NSIS recovery functions in isolated directories, without
// touching the application's registry keys, shortcuts, or installed version.
async function recoveryCase(name, {
  differentTarget = false, missingApp = false, committed = false, partial = false, differentScope = false,
  junction = false, lockExtra = false, emptyPartial = false, secondary = false, interrupted = false,
  targetInsideOld = false, recordMismatch = false, expectedError,
} = {}) {
  const old = path.join(work, name, 'ModMind')
  const target = targetInsideOld ? path.join(old, 'Nested') : differentTarget ? path.join(work, name, 'ModMind-New') : old
  await fs.mkdir(old, { recursive: true })
  await fs.writeFile(path.join(old, 'personal-project.txt'), 'user project')
  if (!missingApp) {
    await fs.mkdir(path.join(old, 'resources'))
    await fs.writeFile(path.join(old, 'ModMind.exe'), 'old executable')
    await fs.writeFile(path.join(old, 'resources/app.asar'), 'old application')
  }
  if (junction) {
    await fs.rename(old, `${old}-real`)
    await fs.symlink(`${old}-real`, old, 'junction')
  }
  let holder
  if (lockExtra) {
    const ps = `$f = [IO.File]::Open('${path.join(old, 'personal-project.txt').replaceAll("'", "''")}', 'Open', 'Read', 'None'); [Console]::WriteLine('LOCKED'); [Console]::ReadLine() | Out-Null; $f.Dispose()`
    holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
    await new Promise((resolve, reject) => {
      holder.once('error', reject)
      holder.once('exit', code => reject(new Error(`lock holder exited: ${code}`)))
      holder.stdout.once('data', data => data.toString().includes('LOCKED') ? resolve() : reject(new Error(data.toString())))
    })
  }
  const source = `
Unicode true
!include LogicLib.nsh
!addincludedir "${quote(path.join(templates, 'include'))}"
!include "${quote(path.join(root, 'resources/installer-upgrade.nsh'))}"
!define VERSION "smoke-test"
!define APP_EXECUTABLE_FILENAME "ModMind.exe"
!define UNINSTALL_FILENAME "Uninstall ModMind.exe"
!define UNINSTALL_REGISTRY_KEY "Software\\ModMindInstallerSmokeTest"
!define INSTALL_REGISTRY_KEY "Software\\ModMindInstallerSmokeTest"
!define isUpdated '1 == 1'
!define isDeleteAppData '0 == 1'
!include StdUtils.nsh
!addplugindir /x86-unicode "${quote(path.join(plugins, 'x86-unicode'))}"
Var installMode
Var appExe
!include installUtil.nsh
!insertmacro ModMindUpgradeFunctions
Name "ModMind recovery test"
OutFile "${name}.exe"
RequestExecutionLevel user
SilentInstall silent
Section
  StrCpy $INSTDIR "${quote(target)}"
  StrCpy $ModMindUpgradeDirectory "${quote(old)}"
  StrCpy $ModMindUpgradeRoot "${differentScope ? 'HKEY_CURRENT_USER' : 'SHELL_CONTEXT'}"
  StrCpy $installMode "${differentScope ? 'all' : 'CurrentUser'}"
  ${interrupted ? `StrCpy $ModMindUpgradeUninstaller "${quote(path.join(recordMismatch ? target : old, 'Uninstall ModMind.exe'))}"
  Call ModMindCheckUpgradeRecord
  StrCpy $ModMindUpgradeUninstallResult "launch-failed"` : ''}
  Call ModMindStageUpgradeBackup
  FileOpen $0 "$EXEDIR\\${name}.result" w
  FileWriteUTF16LE $0 "$ModMindUpgradeResult$\\r$\\n$ModMindUpgradeBackup"
  FileClose $0
  ${partial ? 'CreateDirectory "$INSTDIR"\nFileOpen $0 "$INSTDIR\\partial.txt" w\nFileWrite $0 "partial new installation"\nFileClose $0' : ''}
  ${emptyPartial ? 'CreateDirectory "$INSTDIR"' : ''}
  ${committed ? 'StrCpy $ModMindUpgradeCommitted 1' : ''}
  ${secondary ? 'StrCpy $ModMindUpgradeDirectory "$EXEDIR\\unrelated-directory"' : ''}
  Call ModMindFinishUpgrade
  StrCpy $ModMindUpgradeBackup ""
SectionEnd
`
  await fs.writeFile(path.join(work, `${name}.nsi`), source)
  try {
    run(nsis, ['-INPUTCHARSET', 'UTF8', '-V2', '-'], source)
    run(path.join(work, `${name}.exe`), ['/S'])
  } finally {
    if (holder) {
      const stopped = new Promise(resolve => holder.once('exit', resolve))
      holder.stdin.end('\n')
      await stopped
    }
  }
  const [result, backup] = (await fs.readFile(path.join(work, `${name}.result`), 'utf16le')).split('\r\n')
  if (expectedError) {
    assert.match(result, expectedError)
    assert.equal(backup, '')
    assert.equal(await fs.readFile(path.join(old, 'personal-project.txt'), 'utf8'), 'user project')
  } else {
    assert.equal(result, '0')
    const kept = committed ? backup : old
    assert.equal(await fs.readFile(path.join(kept, 'personal-project.txt'), 'utf8'), 'user project')
    if (!missingApp) assert.equal(await fs.readFile(path.join(kept, 'ModMind.exe'), 'utf8'), 'old executable')
    const partialTarget = differentTarget ? target : `${backup}-incomplete`
    if (partial) assert.equal(await fs.readFile(path.join(partialTarget, 'partial.txt'), 'utf8'), 'partial new installation')
    if (!committed) await assert.rejects(fs.stat(backup), { code: 'ENOENT' })
  }
  console.log(`PASS ${name}`)
}

await recoveryCase('rollback')
await recoveryCase('partial-rollback', { partial: true })
await recoveryCase('committed', { committed: true })
await recoveryCase('different-target', { differentTarget: true, expectedError: /原安装目录/ })
await recoveryCase('missing-app', { missingApp: true, expectedError: /旧版应用文件缺失/ })
await recoveryCase('different-scope', { differentScope: true, interrupted: true, expectedError: /安装范围改变/ })
await recoveryCase('junction', { junction: true, interrupted: true, expectedError: /目录链接/ })
await recoveryCase('empty-partial-rollback', { emptyPartial: true })
await recoveryCase('locked-extra-file', { lockExtra: true, expectedError: /Windows 错误 [1-9][0-9]*/ })
await recoveryCase('secondary-uninstall-rollback', { partial: true, secondary: true })
await recoveryCase('interrupted-same-target', { interrupted: true, missingApp: true, committed: true })
await recoveryCase('interrupted-different-target', { interrupted: true, missingApp: true, differentTarget: true, committed: true })
await recoveryCase('interrupted-different-target-rollback', { interrupted: true, missingApp: true, differentTarget: true, partial: true })
await recoveryCase('interrupted-mismatched-record', { interrupted: true, missingApp: true, differentTarget: true, recordMismatch: true, expectedError: /原安装目录/ })
await recoveryCase('interrupted-nested-target', { interrupted: true, targetInsideOld: true, expectedError: /互相包含/ })

// Invoke the hooked uninstall macro against real child executables and a
// test-only registry key. /S must fail closed (no automatic repair consent).
async function uninstallCase(name, { exitCode = 0, missing = false, fresh = false, directoryMissing = false, recordMismatch = false } = {}) {
  const old = path.join(work, name, 'ModMind')
  const registryKey = `Software\\ModMindInstallerSmokeTest\\${path.basename(work)}-${name}`
  if (!directoryMissing) {
    await fs.mkdir(path.join(old, 'resources'), { recursive: true })
    await fs.writeFile(path.join(old, 'ModMind.exe'), 'old executable')
    await fs.writeFile(path.join(old, 'resources/app.asar'), 'old application')
    await fs.writeFile(path.join(old, 'personal-project.txt'), 'user project')
  }
  const child = path.join(old, recordMismatch ? 'Unexpected.exe' : 'Uninstall ModMind.exe')
  const trace = path.join(work, `${name}.child-args`)
  if (!missing && !fresh) run(nsis, ['-INPUTCHARSET', 'UTF8', '-V2', '-'], `
Unicode true
Name "Old uninstaller fixture"
OutFile "${quote(child)}"
RequestExecutionLevel user
SilentInstall silent
Section
  FileOpen $0 "${quote(trace)}" a
  FileSeek $0 0 END
  FileWriteUTF16LE $0 "$CMDLINE$\\r$\\n"
  FileClose $0
  SetErrorLevel ${exitCode}
SectionEnd
`)
  const source = `
Unicode true
!include LogicLib.nsh
!addincludedir "${quote(path.join(templates, 'include'))}"
!include "${quote(path.join(root, 'resources/installer-upgrade.nsh'))}"
!define VERSION "smoke-${name}"
!define APP_EXECUTABLE_FILENAME "ModMind.exe"
!define UNINSTALL_FILENAME "Uninstall ModMind.exe"
!define UNINSTALL_REGISTRY_KEY "${registryKey}"
!define INSTALL_REGISTRY_KEY "${registryKey}"
!define isUpdated '1 == 1'
!define isDeleteAppData '0 == 1'
!include StdUtils.nsh
!addplugindir /x86-unicode "${quote(path.join(plugins, 'x86-unicode'))}"
Var installMode
Var appExe
!insertmacro ModMindUpgradeFunctions
!include installUtil.nsh
!include "${quote(path.join(root, 'resources/installer-upgrade-hook.nsh'))}"
Name "ModMind uninstall test"
OutFile "${name}.exe"
RequestExecutionLevel user
SilentInstall silent
Section
  InitPluginsDir
  SetShellVarContext current
  StrCpy $installMode "CurrentUser"
  StrCpy $INSTDIR "${quote(directoryMissing ? path.join(work, name, 'New') : old)}"
  StrCpy $appExe "$INSTDIR\\ModMind.exe"
  ${fresh ? '' : `WriteRegStr HKCU "${registryKey}" UninstallString '$\\"${quote(child)}$\\" /currentuser'
  WriteRegStr HKCU "${registryKey}" InstallLocation "${quote(old)}"
  WriteRegStr HKCU "${registryKey}" KeepShortcuts "true"`}
  !insertmacro uninstallOldVersion SHELL_CONTEXT
  FileOpen $0 "$EXEDIR\\${name}.continued" w
  FileWrite $0 "$R0"
  FileClose $0
SectionEnd
`
  run(nsis, ['-INPUTCHARSET', 'UTF8', '-V2', '-'], source)
  let result
  try {
    result = spawnSync(path.join(work, `${name}.exe`), ['/S'], { cwd: work, windowsHide: true, timeout: 20_000 })
    assert.ifError(result.error)
  } finally {
    if (!fresh) run('reg.exe', ['delete', `HKCU\\${registryKey}`, '/f'])
  }
  const fails = directoryMissing ? recordMismatch : missing || exitCode !== 0
  assert.equal(result.status, fails ? 2 : 0)
  if (!fresh) {
    const log = await fs.readFile(path.join(os.tmpdir(), `ModMind-install-smoke-${name}-${result.pid}.log`), 'utf16le')
    const expectedLog = directoryMissing
      ? recordMismatch ? /repair refused/ : /stale installation record; old directory absent=/
      : new RegExp(`attempt=${fails ? 2 : 1} result=${missing ? 'launch-failed' : exitCode}`)
    assert.match(log, expectedLog)
    assert.ok(log.includes(old))
  }
  if (fails) await assert.rejects(fs.stat(path.join(work, `${name}.continued`)), { code: 'ENOENT' })
  else assert.equal(await fs.readFile(path.join(work, `${name}.continued`), 'utf8'), '0')
  if (!directoryMissing) assert.equal(await fs.readFile(path.join(old, 'personal-project.txt'), 'utf8'), 'user project')
  if (!missing && !fresh) {
    const args = await fs.readFile(trace, 'utf16le')
    assert.equal(args.trim().split('\r\n').length, fails ? 2 : 1)
    assert.match(args, /\/currentuser --updated \/KEEP_APP_DATA --keep-shortcuts/)
    assert.doesNotMatch(args, /--delete-app-data/)
  }
  console.log(`PASS ${name}`)
}
await uninstallCase('fresh', { fresh: true })
await uninstallCase('uninstall-success')
await uninstallCase('uninstall-failed', { exitCode: 7 })
await uninstallCase('uninstaller-missing', { missing: true })
await uninstallCase('registered-directory-missing', { missing: true, directoryMissing: true })
await uninstallCase('unverified-directory-missing', { missing: true, directoryMissing: true, recordMismatch: true })

// Reproduce the upstream --updated file staging with the real uninstaller
// functions and a large sparse file. Only disposable files and a test key are used.
async function legacyTemporaryDirectoryCase() {
  const old = path.join(work, 'legacy-large-app', 'ModMind')
  await fs.mkdir(path.join(old, 'resources'), { recursive: true })
  await fs.writeFile(path.join(old, 'ModMind.exe'), 'fixture executable')
  await fs.writeFile(path.join(old, 'resources/app.asar'), 'fixture app')
  const largeFile = await fs.open(path.join(old, 'large-runtime.bin'), 'w')
  await largeFile.truncate(512 * 1024 * 1024); await largeFile.close()
  const template = await fs.readFile(path.join(templates, 'uninstaller.nsh'), 'utf8')
  const functions = template.match(/Function un\.atomicRMDir\b[\s\S]+?Function un\.restoreFiles\b[\s\S]+?\r?\nFunctionEnd/)?.[0]
  assert.ok(functions, 'Missing upstream uninstaller staging functions')
  const child = path.join(old, 'Uninstall ModMind.exe'), generator = path.join(work, 'legacy-uninstaller-generator.exe')
  const trace = path.join(work, 'legacy-uninstaller.trace')
  run(nsis, ['-INPUTCHARSET', 'UTF8', '-V2', '-'], `
Unicode true
!include LogicLib.nsh
!define UNINSTALL_FILENAME "Uninstall ModMind.exe"
Name "Legacy temporary staging fixture"
OutFile "${quote(generator)}"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
${functions}
Section
  WriteUninstaller "${quote(child)}"
SectionEnd
Section "un.install"
  InitPluginsDir
  SetOutPath "$EXEDIR"
  FileOpen $0 "${quote(trace)}" a
  FileSeek $0 0 END
  FileWriteUTF16LE $0 "$PLUGINSDIR$\\r$\\n"
  FileClose $0
  CreateDirectory "$PLUGINSDIR\\old-install"
  Push ""
  Call un.atomicRMDir
  Pop $R0
  ${'${If}'} $R0 != 0
    Push ""
    Call un.restoreFiles
    Pop $R0
    Abort "Legacy staging failed"
  ${'${EndIf}'}
  RMDir "$INSTDIR"
SectionEnd
`)
  run(generator, ['/S'])
  const registryKey = `Software\\ModMindInstallerSmokeTest\\${path.basename(work)}-legacy-large`
  const savedTemp = process.env.TEMP ?? '', savedTmp = process.env.TMP ?? ''
  const source = `
Unicode true
!include LogicLib.nsh
!addincludedir "${quote(path.join(templates, 'include'))}"
!include "${quote(path.join(root, 'resources/installer-upgrade.nsh'))}"
!define VERSION "smoke-legacy-large"
!define APP_EXECUTABLE_FILENAME "ModMind.exe"
!define UNINSTALL_FILENAME "Uninstall ModMind.exe"
!define UNINSTALL_REGISTRY_KEY "${registryKey}"
!define INSTALL_REGISTRY_KEY "${registryKey}"
!define isUpdated '1 == 1'
!define isDeleteAppData '0 == 1'
!include StdUtils.nsh
!addplugindir /x86-unicode "${quote(path.join(plugins, 'x86-unicode'))}"
Var installMode
Var appExe
!insertmacro ModMindUpgradeFunctions
!include installUtil.nsh
!include "${quote(path.join(root, 'resources/installer-upgrade-hook.nsh'))}"
Name "Legacy uninstall staging regression"
OutFile "legacy-large-upgrade.exe"
RequestExecutionLevel user
SilentInstall silent
Section
  InitPluginsDir
  SetShellVarContext current
  StrCpy $installMode "CurrentUser"
  StrCpy $INSTDIR "${quote(old)}"
  StrCpy $appExe "$INSTDIR\\ModMind.exe"
  WriteRegStr HKCU "${registryKey}" UninstallString '$\\"${quote(child)}$\\" /currentuser'
  WriteRegStr HKCU "${registryKey}" InstallLocation "$INSTDIR"
  !insertmacro uninstallOldVersion SHELL_CONTEXT
  ReadEnvStr $0 "TEMP"
  ReadEnvStr $1 "TMP"
  FileOpen $2 "$EXEDIR\\legacy-large-upgrade.result" w
  FileWriteUTF16LE $2 "$R0$\\r$\\n$0$\\r$\\n$1"
  FileClose $2
SectionEnd
`
  run(nsis, ['-INPUTCHARSET', 'UTF8', '-V2', '-'], source)
  try { run(path.join(work, 'legacy-large-upgrade.exe'), ['/S']) }
  finally { run('reg.exe', ['delete', `HKCU\\${registryKey}`, '/f']) }
  const result = (await fs.readFile(path.join(work, 'legacy-large-upgrade.result'), 'utf16le')).split('\r\n')
  assert.deepEqual(result, ['0', savedTemp, savedTmp], 'Installer process environment must be restored')
  const childTemp = (await fs.readFile(trace, 'utf16le')).trim()
  assert.equal(path.dirname(path.dirname(childTemp)), path.dirname(old), 'Legacy staging must use a sibling on the install volume')
  assert.notEqual(path.parse(childTemp).root.toLowerCase(), path.parse(os.tmpdir()).root.toLowerCase(), 'Regression must cover distinct system and install volumes')
  assert.equal(await fs.stat(path.dirname(childTemp)).then(() => true, () => false), false, 'Temporary staging must be cleaned after a successful uninstall')
  console.log('PASS legacy-large-app-same-volume-temp-and-environment-restore')
}
await legacyTemporaryDirectoryCase()
console.log(`Isolated evidence: ${work}`)
