# 手机与电脑联动 v1

账号登录窗口提供「允许同账号设备远程连接」开关，默认开启，关闭后重启仍保持关闭。每台设备首次用 /auth/link 完成同账号授权。开关开启时，电脑启动后自动上线并发布工作台能力，自动签名确认发给本机的同账号手机工作台配对。工作台任务直接后台运行，桌面保持当前视图。开关旁的齿轮展开设备管理。联动默认站点为 https://ether-studio.top，开发和发行配置可指定环境。联动凭证由系统安全存储单独保存。

## 工作台结果

手机用 GET /workbench/jobs/{jobId}/events?after=… 读取原任务。以服务端 sequence 去重，保存最后处理的序号。以下是脱敏示例，事件外层的分页字段以服务端响应为准。

| 操作 | succeeded.data |
| --- | --- |
| list_projects | {projects:[{id,name,namespace,kind,loader,minecraftVersion,projectVersion,revision,operations}],nextCursor} |
| create_project | {project:{id,name,namespace,kind,loader,minecraftVersion,projectVersion,revision,operations}} |
| list_conversations | {conversations:[{id,title,surface,createdAt,updatedAt,generation,archived}],nextCursor} |
| get_history | {conversation:{id,title,…},messages:[{role,content,id?,time?,truncated}],nextCursor} |
| create_conversation | {conversation:{id,title,surface,createdAt,updatedAt,generation,archived}} |
| edit / continue_conversation | {conversation:{id,title,…},answer,revision,changedFiles} |
| build / test | {projectId,revision} |

    {
      "sequence": 2,
      "type": "succeeded",
      "message": "任务完成",
      "data": {
        "projects": [{
          "id": "ec8554e6-4c8e-44a6-91b2-4dc3b6e2d4db",
          "name": "示例工程",
          "namespace": "demo_project",
          "kind": "mod",
          "loader": "fabric",
          "minecraftVersion": "1.21.1",
          "projectVersion": "1.4.27",
          "revision": "sha256-4bda3e8af10c448f25e02d3eb9f06aa8c3aefdb3f98a5ee6a0ba82bbcd400591",
          "operations": ["list_conversations","get_history","create_conversation","edit","continue_conversation","build","test"]
        }],
        "nextCursor": null
      }
    }

    {
      "sequence": 3,
      "type": "succeeded",
      "data": {
        "conversation": {"id":"ws-link-demo","title":"修改配方","surface":"workspace","generation":0},
        "messages": [{"role":"user","content":"修改工作台配方","truncated":false}],
        "nextCursor":null
      }
    }

    {
      "sequence": 4,
      "type": "artifact",
      "message": "构建产物已保存在电脑",
      "actualRevision": "sha256-4bda3e8af10c448f25e02d3eb9f06aa8c3aefdb3f98a5ee6a0ba82bbcd400591",
      "data": {
        "artifactId":"0d1ee9b03bfa4438a94ae3d4fb228510",
        "name":"demo.jar",
        "sizeBytes":19872,
        "sha256":"d5e6c4c8fd601e4eff640d3be05b2085f56d7eb76129257b3eb743df8dd568c7",
        "transport":"pending"
      }
    }

artifactId 是电脑上的稳定产物引用。transport 为 pending 时还没有下载授权。暂存可用时，电脑按发起构建的手机自动建立或复用交接配对，并发起本次产物交接。同一个 artifactId 的两条 artifact 事件代表同一个文件。

    {"type":"artifact","data":{"artifactId":"job-123","name":"demo.jar","sizeBytes":19872,"sha256":"…","transport":"ros","status":"awaiting_acceptance","sessionId":"session-123","format":"modmind.artifact.v1"}}
    {"type":"artifact","data":{"artifactId":"job-123","name":"demo.jar","sizeBytes":19872,"sha256":"…","transport":"ros","status":"ready","sessionId":"session-123","transferId":"transfer-123","format":"modmind.artifact.v1"}}

手机必须先接受该 handoff 会话，capabilities.formats 包含 modmind.artifact.v1，transports 包含 ros。电脑等待 ready 后，使用相同的 P-256 / HKDF 和 MML1 块格式上传。解密并拼接后是原始构建文件字节，无 ZIP 包装。手机核对事件中的 sizeBytes 和十六进制 SHA-256 后保存为用户选定位置，再发送 verified 和 applied 回执。配对、接受与上传合计最多等待 180 秒。客户端测试在本机测试服务产生工程产物时也可交接。GameTest 只回传测试结果。若暂存不可用，构建结果可独立完成，产物仍保留在电脑。

- create_project 用 title 传工程名，instruction 可选，值为序列化的 {"kind":"mod","namespace":"desktop_new","loader":"fabric","minecraftVersion":"1.21.1"}。namespace 可选，显式值原样用作项目标识，须为 2 至 48 位小写字母、数字或下划线，以字母开头，并避开 Java 关键字。省略时沿用电脑的自动生成规则。其他字段的缺省值为 mod、fabric、1.21.1。
- test 用 instruction 选择 client 或 gametest，缺省 client。当前测试支持已安装测试功能的 Java 模组或整合包，整合包支持 client。
- 编辑、接续、构建和测试必须使用项目列表返回的 revision。actualRevision 表示电脑核对的输入版本。编辑成功后的 revision 和 diff.data.resultRevision 是改动后的版本。
- diff.data 为 {items:[{path,before?,after?}],offset,total,resultRevision}。before、after 是文件哈希，缺失表示该侧无文件。
- nextCursor 原样回传。历史从较新页向较早页查询，每页按原顺序显示。列表每页最多 10 条，历史每页最多 4 个可见行。文本有预览上限，truncated 提示有省略。
- 开关开启时，已确认工作台配对的手机可直接查询、新建工程、创建或接续对话、编辑、构建和测试。工程目录来自电脑当前工程及已有的最近工程记录。后台任务按手机提交的工程及对话标识执行，使用工作台现有的工程范围和自动安全检查。版本不一致为 REVISION_MISMATCH，电脑重启时已启动的任务为 EXECUTION_INTERRUPTED，需查看原任务与工程。关闭开关会停止接收并取消正在运行的任务。

## 工程与加密块格式

modmind.project-zip.v1 是 UTF-8 ZIP。第一个条目为 handoff.json，后续条目为 project/<相对路径> 的普通文件。路径使用 /，无绝对路径、链接、平台保留名或大小写冲突。manifest 的 files 是包内文件的完整索引。

    {
      "format":"modmind.project-zip.v1",
      "projectId":"ec8554e6-4c8e-44a6-91b2-4dc3b6e2d4db",
      "baseRevision":null,
      "revision":"sha256-…",
      "sizeBytes":294,
      "files":[{"path":"modmind.project.json","sizeBytes":294,"sha256":"…"}],
      "conversations":[{"id":"ws-link-demo","title":"修改配方","surface":"workspace","messages":[{"role":"user","text":"修改工作台配方"}]}]
    }

- files 按路径 UTF-8 字节升序。revision 是 ASCII 前缀 sha256- 加 SHA-256 十六进制。哈希输入先是 UTF-8 字符串 modmind-project-revision-v1 后接 NUL，再对每项拼接 path、sizeBytes 的十进制、sha256，每个字段后接 NUL。
- modmind.project.json 使用 UTF-8 紧凑 JSON，递归按键的 UTF-16 顺序排列，去掉顶层本机 path 字段。逻辑 ID 为项目清单的 projectId，不从目录名推断。所选对话合计最多 1900 条可见消息，不带模型 Key、本机 CLI 令牌或会话句柄。
- .git、.gradle、.modmind、.modtool、.idea、node_modules、build、out、target、dist、run、run-client、run-server、logs、crash-reports、headlessmc、__pycache__ 目录排除。常见秘密文件、日志、exports/mobile.project.json、modmind-transfer.json 和 .DS_Store 也排除。目录名称不区分大小写。
- baseRevision 是发送方知道的共同基准。双方内容不同且电脑现存版本不等于基准时，接收后保留副本。当前 ZIP 定义传完整内容，增量包需另行协商。

云暂存在设备端使用配对登记的 P-256 公钥 SPKI 与本机私钥做 ECDH。使用 HKDF-SHA256，salt 为 UTF-8 sessionId，info 为 UTF-8 紧凑 JSON 数组 ["modmind-link-handoff-v1",sourceDeviceId,targetDeviceId,projectId]，派生 32 字节。仅对同账号已确认 handoff 配对和 ready 会话使用。私钥和派生密钥留在设备。这个静态 ECDH 格式供短期对象交接，前向保密需要另行协商。

单块从前到后为 ASCII MML1、0 起的块号（4 字节无符号大端）、块总数（4 字节无符号大端）、随机 12 字节 nonce、AES-256-GCM 密文、16 字节 tag。AAD 为完整的前 24 字节头。每次打包生成新 nonce，重试复用原密文。按块号验证和拼接，拒绝缺块、重复块和总数不一致。服务端申报哈希为完整密文块的带填充标准 Base64 SHA-256。每个云暂存对象 8 MiB 上限含块头和 tag。

私有空间和托管备份用独立的 32 字节随机恢复密钥，界面使用无填充 Base64URL。每个版本用 HKDF-SHA256 派生块密钥。salt 是 UTF-8 modmind-link-storage-v1，info 是紧凑 JSON 数组 ["modmind-link-storage-v1",projectId,revision]。对象授权、密钥和用户账号相互独立，下载额度按服务端签发的整块授权计量。

## 选型和联调状态

- 复用 Electron 的系统密钥存储、Node 的 P-256 和 AES-GCM 及仓库内置的 MIT ZIP 读写库 yazl 3.3.1 / yauzl 2.10.0。ZIP 可分段读写，使用现有依赖，无新增下载。平台托管服务的对象短期授权与 restic 自管理仓库不同。自带桶可单独评估 BSD-2-Clause 的 restic，需要安装二进制和保存用户仓库密钥。
- 本轮文件路径使用双方主动接受的 ROS。LAN、WebRTC、信令与中继、离线配对、增量交接和自带存储桶留待后续。若会话列表没有 transferId，由发送方提供界面显示的领取编号。接收端已校验的工程可以从本机暂存重新打开。现有工程应用前须关闭工程。双方都改过时安装为独立可编辑副本，文件级差异用于核对，自动合并和恢复点的一键回退留待后续。
- 生产的公开 /policy 已查询到联动开关和工作台操作列表。本机用例覆盖签名登记、同账号手机自动配对、领取重试、真实对话读取、后台接续指定对话、双向工程交接、独立产物、加密块续传、暂存重开、工程差异和恢复点。Windows Electron 在 1080×680 窗口连到本机模拟服务，验证开关默认开启、关闭后跨重启保留且停止新配对与任务、重新开启后自动连接和执行，以及桌面未打开任何工程或打开另一工程时后台创建指定工程的对话。此前的窗口验证还覆盖工程包预览，并用 Fabric 1.21.1 创建任务核对了工程清单的 namespace 与 Gradle 模板的 mod_id。真实 Android 与 Windows、正式账号、远程触发真实 AI 编辑和 Gradle / Minecraft 运行，以及生产对象上传下载尚待隔离联调。
