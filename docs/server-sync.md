# 服务器同步

## 当前策略

20.3 起客户端只使用自建 HTTP JSON 服务同步，不再读取或写入浏览器 `storage.sync`。完整工作副本始终保存在本机 `storage.local`，断网时照常编辑，联网后由同步引擎拉取、合并并重试推送。

仓库已有服务器组件：[scripts/sync-server.mjs](../scripts/sync-server.mjs)。它提供：

- `GET /health`
- `GET /v1/sync/state`
- `PUT /v1/sync/state`
- ETag / `If-Match` 并发保护
- PUT 串行提交，落盘成功后才发布新内存状态
- 严格校验 `SyncDocument` 结构与 `contentHash`
- 原子写入 JSON 状态文件，启动时拒绝损坏或不一致的状态
- 可选 Bearer Token 鉴权

仓库提供一键创建脚本：[scripts/setup-sync-server.sh](../scripts/setup-sync-server.sh)。它只适用于 Ubuntu/systemd 服务器，不会把服务器 Token、数据文件或客户端 `dist/` 产物写入仓库。

## 本机启动

```bash
HOST=127.0.0.1 PORT=8787 TOKEN="$SYNC_TOKEN" npm run sync-server
```

从 27.6.1 起，`HOST` 缺省时监听 `127.0.0.1`。本机开发可省略 `TOKEN`。显式指定非回环地址时，必须设置非空 `TOKEN`，否则服务启动失败。默认数据文件为 `data/homepage-sync-state.json`，也可按下面的例子指定。

```bash
PORT=8787 TOKEN="$SYNC_TOKEN" DATA_FILE=/var/lib/homepage-sync/state.json npm run sync-server
```

扩展设置中填写服务器 URL 和同一个 Token，然后启用同步。

## 远程部署

在服务器上从仓库执行：

```bash
sudo scripts/setup-sync-server.sh
```

脚本会创建：

- `/opt/homepage-sync/sync-server.mjs`：服务代码
- `/var/lib/homepage-sync/homepage-sync-state.json`：同步数据
- `/etc/homepage-sync/homepage-sync.env`：权限 `600` 的 Token 和运行参数
- `/etc/systemd/system/homepage-sync.service`：自动重启和开机启动

27.6.4 起，首次安装没有传入 Token（访问令牌）时，脚本通过 Node.js（JavaScript 运行时）标准库生成 32 字节随机令牌。可通过 `--token` 或 `SYNC_TOKEN` 显式传入令牌，已有配置会优先读取。令牌写入 `/etc/homepage-sync/homepage-sync.env`，文件权限为 `600`，终端输出提供配置路径。公网部署使用 HTTPS（加密超文本传输协议）、反向代理和访问控制，配置内容应在服务器上妥善保管。

不希望安装时启动服务可加 `--no-start`；只查看计划可用 `--dry-run`。更新服务代码时重新执行同一脚本即可，数据目录会保留。

27.6.3 起已按用户要求移除同步服务自动部署工作流。需要更新服务器时，在服务器代码目录取得目标版本，重新执行上面的安装脚本，再检查 `/health` 和 `systemctl status homepage-sync.service`。具体移除记录见[当前开发进度](20261212-2202-当前开发进度-GPT-6.md)。

客户端支持 HTTP（超文本传输协议）和 HTTPS（加密超文本传输协议）。有证书时可用 Nginx/Caddy 反向代理；暂时没有证书的测试服务器仍可使用 HTTP，不会被客户端强制拦截。HTTP 本身不加密传输，可在受信任局域网、加密私网或 SSH（安全外壳）隧道内使用。Token（访问令牌）只通过 `Authorization: Bearer` 请求头发送，部署日志仅显示配置文件位置。

## Caddy 独立端口部署

如果服务器的 `80/443` 已被其他代理程序占用，可以让 Caddy 单独监听 `58443`，不影响现有服务。Caddy 使用 ACME 证书副本，反向代理到 Homepage：

```caddyfile
{
    auto_https off
}

:58443 {
    tls /etc/caddy/certs/sbbz.tech.fullchain.cer /etc/caddy/certs/sbbz.tech.key
    reverse_proxy 127.0.0.1:8787
}
```

证书目录和 Caddy 配置由服务器部署脚本之外的运维步骤管理。DNS 应将 `sf.sbbz.tech` 的 A 记录指向服务器公网 IP；扩展中的服务器 URL 使用 `https://sf.sbbz.tech:58443`。现有 `bz/xbz` 继续保留在 `80/443`。

服务器数据文件必须纳入独立备份。恢复备份前应停止 Node 进程，避免并发覆盖。

恢复脚本会先把归档解压到临时目录，并校验 `revision`、`doc.revision`、schema
和 `contentHash`；正式数据目录在校验完成前不会改变。切换时采用同级目录改名，
恢复前目录会保留为 `.homepage-sync-state.pre-restore-*`。服务启动或 `/health`
检查失败时会自动停止服务、恢复该目录并重新启动，成功后的旧目录也不会立即删除，
便于人工核查和二次回滚。建议在正式恢复前先执行：

```bash
sudo scripts/restore-sync-state.sh --archive /var/backups/homepage-sync/<file>.tar.gz --dry-run
```

## 运行语义

- 服务器保存单个 `SyncDocument`，不保存每台设备的 Token。
- 并发 PUT 在服务端按到达后的处理顺序串行执行，ETag 判断与落盘属于同一个提交区间；磁盘写入失败不会推进内存 revision。
- 服务端会拒绝哈希错误、集合类型错误、重复 ID、无效引用和非法时间字段，避免损坏文档进入其他客户端。
- 客户端先拉取再合并；HTTP `412 Precondition Failed` 会触发重新拉取、合并和重试。
- 服务器不可用时，变更进入本地 outbox（待发队列）。可见页面按队列退避时间自动重试，恢复联网和恢复可见时重新检查队列。同步间隔设为关闭时仍处理到期队列，关闭同步与设备退役会取消重试。所有页面关闭期间，队列会在下次打开首页时恢复。
- E2EE（端到端加密）口令轮换在提交云端前，把新旧口令和目标服务器写入本机独立恢复记录。若响应丢失、本机保存失败或页面中断，后续同步先核对云端密文，再完成对应口令的本地保存。成功后清空恢复记录，记录仅存在本机扩展存储，主页导出与云端投影只包含主页数据。
- 浏览器账号同步中的旧数据不会再自动读取，避免旧整包按 `lastUpdated` 覆盖本机状态。

## 删除与墓碑

删除快捷项、文件夹或分组时，客户端会把原对象移到本机不可见的同步墓碑层，而不是立刻遗忘其 ID。墓碑会跟随同步投影上传；另一台设备即使仍保存较早的存活对象，合并时也会由删除时间戳裁决，已删除对象不会重新出现在页面上。

- 墓碑不会按时间自动清理；服务端已有设备登记、逐设备确认、退役和 epoch 回收机制。只有在人工核对候选设备、完成备份并通过 `confirm: "RECLAIM"` 与 `maxCandidates` 门禁后，才会显式回收墓碑。
- 墓碑可能仍包含标题、网址等原始字段，删除界面项目不等于立即擦除同步数据；累计删除也会增加同步包体积。
- 较晚的编辑可以显式复活对象；撤销删除也会写入新的更新时间，以避免旧墓碑再次删除它。
- 删除所有分组和卡片同样会生成墓碑。若要让服务器立即以当前本机数据为准，可在设置中使用“本机覆盖云端”。
- 22.2 之前已物理删除、且未留下墓碑的历史删除无法凭空恢复其删除记录。升级后若旧项目已经复活，在任一最新版客户端重新删除并同步一次即可建立稳定的删除记录。

回收协议的操作方式见本文“墓碑回收操作”；设备退役和迁移边界见[下一步待实现](20261006-1023-下一步待实现-GPT-6.md)。当前没有自动定时回收，但可人工执行受保护的回收端点。

## 验证

```bash
npm run check
npm test
SKIP_BUMP=1 npm run build
npm run test:browser-smoke
```

HTTP 集成测试使用独立数据目录、`PORT=0` 动态端口与 IPC（进程间通信）就绪握手；端口占用或子进程提前退出会直接失败，不会把正在运行的同步服务当成测试实例。网络故障用例先持有临时端口再主动断连，重启后继续验证同一地址的重试。
## 恢复演练

提交前可在本机执行隔离演练。脚本只在临时目录创建状态、归档和模拟服务，不会连接生产服务：

```bash
bash scripts/run-sync-recovery-drill.sh
```

演练覆盖：

- 有效归档的 JSON、schema、revision 和 `contentHash` 校验；
- 恢复后的健康检查；
- 模拟服务启动失败时的目录级自动回滚。

生产恢复前先执行 dry-run：

```bash
sudo scripts/restore-sync-state.sh \
  --archive /var/backups/homepage-sync/homepage-sync-YYYYMMDDTHHMMSSZ.tar.gz \
  --dry-run
```

确认输出的 revision 后再去掉 `--dry-run`。恢复脚本会保留恢复前目录为同级
`.homepage-sync.pre-restore-*`，健康检查失败会自动切回该目录。演练和生产操作都应保存
输出日志以及恢复前后的 revision、epoch 和 contentHash。

## 墓碑回收操作

`POST /v1/sync/reclaim` 默认是 dry-run，不会修改状态。先保存候选设备、revision 和 epoch：

```bash
curl -sS -X POST "$SYNC_URL/v1/sync/reclaim" \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dryRun":true}'
```

确认候选设备确实已退役并完成备份后，真实回收必须同时提供明确确认词和候选上限：

```bash
curl -sS -X POST "$SYNC_URL/v1/sync/reclaim" \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dryRun":false,"confirm":"RECLAIM","maxCandidates":10}'
```

> **E2EE 端到端加密模式边界**：服务端无法解析密文信封（`homepage.sync.e2ee.v1`）内的节点与删除状态。当云端当前为 E2EE 密文时，`GET /health` 会返回 `"encrypted": true` 与 `"reclaimCandidatesCount": 0`（以及 `.snapshots/` 快照数 `"snapshotCount"`）；`POST /v1/sync/reclaim` 执行实操（`dryRun: false`）将返回 HTTP `409 reclaim_unsupported_for_e2ee` 以保护密文信封结构完整，E2EE 模式下墓碑过期清理由客户端 `pruneSyncTombstones` 承担。


缺少 `confirm: "RECLAIM"` 会被拒绝；候选数超过 `maxCandidates` 也会被拒绝。回收成功后
epoch 递增，所有设备必须重新确认新基线。未完成人工核对前不要自动化调用真实回收。

---

## 历史滚动快照查询与原子回滚（27.3.9+）

服务端每次写入新状态前都会向数据目录下的 `.snapshots/` 转存滚动历史快照（仅 Master 管理 Token 可访问，不支持 `Device` 凭据）：

- 查询历史快照列表：

```bash
curl -sS -H "Authorization: Bearer $SYNC_TOKEN" "$SYNC_URL/v1/sync/snapshots"
```

返回 `{ "snapshots": [{ "id", "createdAt", "bytes", "revision", "epoch", "encrypted" }] }`（按时间倒序）。

- 原子回滚到指定快照（必须携带 `"confirm": "RESTORE"`，服务端会先转存当前状态再覆盖恢复并递增 `revision` 与 `epoch`）：

```bash
curl -sS -X POST "$SYNC_URL/v1/sync/snapshots/restore" \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id":"<snapshot-id>","confirm":"RESTORE"}'
```

## E2EE 口令安全轮换

客户端提供 `rotateE2eePassphrase({ oldPassphrase, newPassphrase })`（并在设置面板接入「更换口令」按钮）：
1. 先使用旧口令从云端拉取最新状态并解密合并，旧口令校验失败或解密失败会立即中止，不改动云端与本机配置；
2. 构造最新同步文档并用新口令加密推送至服务端（遇并发 `412` 自动按旧口令重拉并重试）；
3. 云端密文写入成功后才原子落盘本机 `syncE2eeEnabled` 与新 `syncE2eePassphrase`。

