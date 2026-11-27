# Windows 升级卸载失败补丁

`installer.nsh` 引入 `installer-upgrade.nsh`。当前适配 electron-builder 26.15.3，并保留 25.1.8 的宏兼容。

26.x 的默认进程检查会先展开 `IS_POWERSHELL_AVAILABLE`，再展开
`_CHECK_APP_RUNNING`；使用 `customCheckAppRunning` 时需要在自定义宏中
补上这一步。补丁按宏是否存在调用该初始化，确保安装器和卸载器均声明、
设置 `$IsPowerShellAvailable`，旧模板没有该宏时继续使用原检查流程。

上游 `uninstallOldVersion` 连续失败后会反复显示“ModMind 无法关闭”，且
`customUnInstallCheck` 扩展点在这个弹窗之后才执行。因此在
`customCheckAppRunning` **编译展开时**，通过 `installer-upgrade-hook.nsh`
替换随后的 `uninstallOldVersion` 宏调用。仍运行原来的进程检查，且保留
electron-builder 的卸载器生成和签名流程；不修改 `node_modules`。

行为：

- 正常执行旧版卸载器，保留 `--updated`、`/KEEP_APP_DATA` 和快捷方式参数。
- 至多自动尝试卸载两次。失败后检查修复条件，弹窗列出旧目录和所选安装目录。
- 同一安装范围内，注册表中的安装位置和预期卸载器路径一致时，卸载器启动失败
  可以修复残缺的旧目录，也可以改装到独立的新目录。用户确认后，旧目录改名为
  同盘的 `*-ModMind-backup`，随后安装新文件。旧目录确实不存在时，直接继续安装。
- 卸载器已启动但退出失败时，修复仍要求使用原目录且旧应用文件完整。目录链接、
  安装范围迁移、新旧目录嵌套、目录锁定或权限不足时停止。静默安装遇到需要移动
  旧目录的修复时返回非零退出码。
- 安装失败时尝试恢复旧目录。同目录安装产生的未完成文件保留为
  `*-ModMind-backup-incomplete`，换目录安装产生的文件留在新目录。安装成功后
  保留备份，并在弹窗中显示其位置。
- 日志为 UTF-16LE，位于 `%TEMP%\ModMind-install-<version>-<pid>.log`。

修复不删除任何备份或个人文件，也不修改 AppData。断电、强杀安装器，或旧
卸载器自己已损坏文件的情况不能保证自动恢复；备份目录需保留以便人工处理。
此补丁不能绕过安全软件、文件独占锁或目录权限，也未确认反馈用户的实际根因。

验证（Windows，使用 electron-builder 缓存中的 NSIS；可用
`MODMIND_MAKENSIS` 指定编译器）：

```powershell
node scripts/installer-upgrade-smoke.mjs
node scripts/installer-full-upgrade-smoke.mjs
npx electron-builder --win --prepackaged release/win-unpacked --config.directories.output=test-results/installer-upgrade-build --config.forceCodeSigning=false --publish never
```

隔离测试运行实际 NSIS 程序，覆盖新装、成功卸载、失败/缺失卸载器、有限重试、
参数和日志、同目录与换目录恢复、残缺目录和失效记录、未完成文件保留、安装范围
变化、目录链接和独占文件锁。完整安装器测试使用独立应用标识验证新装、正常升级
和旧目录消失后的换目录重装。测试结束时清除隔离的注册表键。完整安装包编译使用
默认 warnings-as-errors 验证宏插入位置。升级 electron-builder 后重跑测试。

2026-10-14 补齐 PowerShell 初始化后，14 个隔离场景全部通过；实际运行
`build-unsigned.bat` 并输入 `1.4.20`，BAT 完成并退出 0。安装器与卸载器
使用默认 warnings-as-errors 编译成功，随后包内更新配置、三份 Gradle Wrapper
及更新文件准备均通过。产物为 `release/ModMind Setup 1.4.20.exe`，
更新文件位于 `release/update`。

上述命令产生的是未签名的本地验证包。正式发布仍走项目现有签名发布流程。
