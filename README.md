<div align="center">
  <img src="assets/banner.svg" alt="Mihomo Collector — 常驻式 Mihomo 流量监控与运维分析面板" width="100%" />

  <br />

  <p>
    <strong>面向 Mihomo 的常驻式中文流量监控、规则诊断与多实例运维分析面板</strong>
  </p>

  <p>
    <a href="https://github.com/MMitsuha/mihomo-collector/actions/workflows/docker.yml">
      <img src="https://github.com/MMitsuha/mihomo-collector/actions/workflows/docker.yml/badge.svg" alt="CI and Docker" />
    </a>
    <a href="https://github.com/MMitsuha/mihomo-collector/pkgs/container/mihomo-collector">
      <img src="https://img.shields.io/badge/GHCR-mihomo--collector-3168fa?style=flat-square&logo=docker&logoColor=white" alt="GHCR Image" />
    </a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.13-0dbca5?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >=24.13" />
    <img src="https://img.shields.io/badge/Next.js-16-181f30?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16" />
    <img src="https://img.shields.io/badge/SQLite-WAL%20%2B%20Rollup-3168fa?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite WAL" />
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-8a5af8?style=flat-square" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#核心特性">核心特性</a> &nbsp;·&nbsp;
    <a href="#系统架构">系统架构</a> &nbsp;·&nbsp;
    <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
    <a href="#配置参考">配置参考</a> &nbsp;·&nbsp;
    <a href="#使用指南">使用指南</a> &nbsp;·&nbsp;
    <a href="#api-端点参考">API 参考</a> &nbsp;·&nbsp;
    <a href="#统计口径">统计口径</a> &nbsp;·&nbsp;
    <a href="#kubernetes-部署">K8s 部署</a>
  </p>
</div>

---

**Mihomo Collector** 使用 **TypeScript**、**Next.js App Router**、**HeroUI** 与 Node.js 内置 **SQLite (`node:sqlite`)** 构建，参考 [MetaCubeXD 的连接统计实现](https://github.com/MetaCubeX/metacubexd/blob/main/packages/ui/stores/connections.ts)。服务由常驻的 Node.js 进程通过 **WebSocket** 或 **HTTP 轮询** 实时采集 Mihomo 控制器的连接与规则状态，关闭浏览器后仍持续记录，适合家庭软路由、多地办公节点及 Homelab 长期观测。

---

## 核心特性

### 流量分析与实时监控

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>📊 流量概览与交互分析</h4>
      KPI 趋势卡片、直连/代理占比条与归属覆盖率指示；交互趋势图支持<strong>框选缩放</strong>、<strong>点击峰值下钻明细</strong>、按节点/用户/网站<strong>堆叠拆解</strong>与<strong>多主体同图对比</strong>；内置按本地时区计算的 <strong>7×24 活跃时段热力图</strong>。
    </td>
    <td width="50%" valign="top">
      <h4>⚡ 实时连接监控</h4>
      每 2 秒自动刷新的瞬时吞吐 KPI、核心内存与通道状态（WebSocket / HTTP）；支持按速率/流量/时长排序、实时搜索过滤、点击跳转历史统计，以及带二次确认的<strong>一键断开连接</strong>。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🌐 节点分流与订阅健康</h4>
      直连 vs 代理分流分析、出站节点流量排行、机场订阅（Proxy Providers）额度进度条与到期倒计时；按近 7 天代理消耗速率自动推算<strong>本周期超额预测</strong>，并支持各节点存活状态与延迟检测。
    </td>
    <td width="50%" valign="top">
      <h4>🛡️ 规则诊断与流量偷跑审计</h4>
      自动识别经由 <code>MATCH</code> 兜底规则误走代理的偷跑流量（Leak Detector）、全量规则命中排行与明细下钻，以及对比控制器规则集发现的<strong>零命中冗余规则审计</strong>。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>💻 设备别名与多 IP 合并</h4>
      支持为局域网设备命名、分组与配图标，将同一设备的多个 IP（如 IPv4 / IPv6、DHCP 变更）或认证用户名合并为同一逻辑主体统计。
    </td>
    <td width="50%" valign="top">
      <h4>🗂️ 主域名聚合与服务分类</h4>
      网站分析支持在「完整域名 / 主域名（eTLD+1）/ 服务分类」间一键切换，自动归并 CDN 子域名（如 <code>googlevideo.com</code>、<code>bilivideo.com</code>、<code>icloud-content.com</code>）并展示服务类别占比。
    </td>
  </tr>
</table>

### 多实例、告警与运维生态

| 模块 | 能力说明 |
| :--- | :--- |
| **🔀 多实例全局汇总** | 配置多个 Mihomo 实例时，顶部下拉框支持选择「全部实例汇总」，跨库合并总流量、排行与热力图，并展示各实例流量占比条。 |
| **🔔 异常告警与周期报告** | 支持 **6 类告警规则**（单用户突增、单网站突增、代理突增、异常高上传、新设备接入、控制器断线），内置 **7 种 Webhook 渠道**（通用 JSON、Telegram、Bark、飞书、企业微信、Discord、ntfy）及一键测试通知；内置周报/月报可视化摘要、Markdown 一键复制与定期自动推送。 |
| **🗄️ 长期存储与可观测生态** | 支持按天数自动将历史分钟数据**降采样为小时粒度**（透明无缝查询）、在线查看 SQLite/WAL 体积与归属覆盖率、支持一键 `VACUUM` 压缩整理、手动降采样、热备份 `.sqlite` 下载，以及内置 `/api/metrics` **Prometheus 指标端点**。 |

---

## 系统架构

```mermaid
flowchart LR
    subgraph Mihomo["Mihomo 控制器集群"]
        M1["实例 A · 家庭软路由"]
        M2["实例 B · 办公室节点"]
    end

    subgraph Collector["Mihomo Collector (单常驻 Node.js 进程)"]
        C["独立采集器 (WS / HTTP / Auto)"]
        DB1[("实例 SQLite (WAL + 小时降采样)")]
        DB2[("meta.sqlite (别名 / 告警 / 偏好)")]
        UI["Next.js App Router 面板 & REST API"]
    end

    subgraph Outputs["观测与通知生态"]
        WEB["Web 控制台 & CSV 导出"]
        WH["7 种 Webhook 告警 / 周期报告"]
        PROM["Prometheus (/api/metrics)"]
    end

    M1 -->|"WS / HTTP 采集"| C
    M2 -->|"WS / HTTP 采集"| C
    C --> DB1
    C --> DB2
    DB1 --> UI
    DB2 --> UI
    UI --> WEB
    UI --> WH
    UI --> PROM
```

---

## 快速开始

### 方式一：Docker 部署（推荐）

从 [`config.example.json`](config.example.json) 复制一份 `config.json`，填写容器可访问的 Mihomo 控制器地址与密钥，删除不需要的实例。保留默认的 `dataDir`，并确保容器内的 `node` 用户（UID `1000`）对配置文件具备读取权限。

```sh
docker run -d --name mihomo-collector \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --mount type=bind,src="$PWD/config.json",dst=/app/config.json,readonly \
  -v mihomo-data:/data \
  ghcr.io/mmitsuha/mihomo-collector:latest
```

启动后访问 <http://127.0.0.1:3000>。

> [!WARNING]
> 面板包含访问记录与控制器操作（如断开连接），**请勿直接暴露到公网**。如需远程访问，请在反向代理上配置身份验证与 HTTPS。容器内的 `127.0.0.1` 指向容器自身。

<details>
<summary><strong>CI 构建策略、镜像标签与本地构建</strong></summary>

- [GitHub Actions](https://github.com/MMitsuha/mihomo-collector/actions/workflows/docker.yml) 在 Pull Request 中执行类型检查、测试、部署清单校验与 Docker 构建。
- 推送到 `main` 且通过检查后，自动发布 `linux/amd64` 镜像至 GHCR，标签为 `latest` 和 `sha-<完整提交哈希>`。
- 推送 `v*` 标签时保留原标签（例如 `v1.0.0`），不会覆盖 `latest`。
- 本地构建镜像可在仓库根目录执行：

```sh
docker build -t mihomo-collector .
```

</details>

---

### 方式二：本机运行与开发

需要 **Node.js 24.13** 或更高版本及 npm。SQLite 使用 Node.js 内置的 `node:sqlite`，首次启动可能出现实验性 API 提示。

```sh
npm ci
# 如需真实采集，首次运行时复制示例并编辑 config.json，保留需要的实例
cp -n config.example.json config.json
chmod 600 config.json
npm run build
npm start
```

启动后访问 `http://127.0.0.1:3000`。

| 命令 | 用途 |
| :--- | :--- |
| `npm run dev` | 本地开发模式（监听 `127.0.0.1`） |
| `npm run typecheck` | 执行 TypeScript 类型检查 |
| `npm test` | 运行配置、采样计量、报表、告警、周期报告与 API 逻辑测试（使用临时或内存 SQLite 与模拟响应，无需连接控制器或集群） |
| `ruby deploy/check.rb` | 离线校验 Kubernetes 示例清单 |

---

## 配置参考

服务启动时从工作目录读取 `config.json`（完整模板见 [`config.example.json`](config.example.json)）。在 `instances` 数组中为每个控制器配置一项，修改后重启服务生效。

```json
{
  "dataDir": "./data",
  "instances": [
    {
      "id": "home",
      "name": "家庭",
      "endpoint": "http://127.0.0.1:9090",
      "transport": "auto",
      "rollupAfterDays": 30,
      "billingDay": 1
    },
    {
      "id": "office",
      "name": "办公室",
      "endpoint": "https://proxy.example.org/mihomo",
      "secret": "replace-with-your-secret",
      "intervalMs": 5000,
      "retentionDays": 30
    }
  ]
}
```

### 字段说明

| 字段 | 作用域 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `dataDir` | 顶层 | `./data` | 数据库与元数据目录（含 `meta.sqlite`），相对路径以工作目录为准 |
| `instances` | 顶层 | **必填** | 非空数组，以下字段位于数组的每一项中 |
| `id` | 实例 | **必填** | 唯一标识，1–64 位英文字母、数字、下划线或短横线，用于查询参数和导出文件名 |
| `name` | 实例 | 同 `id` | 页面显示名称 |
| `endpoint` | 实例 | **必填** | 从服务端可访问的 HTTP 或 HTTPS 控制器根地址，支持反向代理路径前缀，不能包含账号、查询参数或锚点 |
| `secret` | 实例 | 空 | 服务端向对应控制器发送的 Bearer 密钥（需可用于 HTTP 请求头）。页面和 API 仅显示是否已配置 |
| `intervalMs` | 实例 | `2000` | 采集间隔，`1000`–`60000` 毫秒 |
| `retentionDays` | 实例 | `90` | 数据保留天数，`1`–`3650` 天 |
| `transport` | 实例 | `"http"` | 采集通道模式：`"http"`（HTTP 轮询）、`"ws"`（WebSocket 推送）、`"auto"`（优先 WebSocket，断线自动回退 HTTP） |
| `rollupAfterDays` | 实例 | `0` | 自动降采样阈值（`0`–`3650` 天）。设为大于 `0` 时，超过该天数的分钟级明细自动聚合为小时级表以节省磁盘并加速长周期查询 |
| `billingDay` | 实例 | `1` | 默认账单重置日（`1`–`31` 日），也可在「采集设置」页面在线覆盖 |

<details>
<summary><strong>旧版配置迁移与多实例运行机制</strong></summary>

- **环境变量迁移**：原 `MIHOMO_URL`、`MIHOMO_SECRET`、`MIHOMO_INTERVAL_MS`、`MIHOMO_RETENTION_DAYS` 分别迁移到实例的 `endpoint`、`secret`、`intervalMs`、`retentionDays`；原 `MIHOMO_DATA_DIR` 迁移到顶层 `dataDir`。应用不再读取这些环境变量。
- **旧版 `settings.json` 兼容**：未提供 `config.json` 时，服务仍可读取旧网页保存的 `data/settings.json`，作为 ID 为 `default` 的单实例。迁移时需将旧字段 `interval` 和 `retention` 改为 `intervalMs` 和 `retentionDays`。存在 `config.json` 时只读取该文件。
- **严格启动校验**：未知字段、格式无效、ID 或规范化后的地址重复都会在打开数据库前阻止启动，避免因保留期字段拼写错误触发默认清理。
- **独立采集与历史延续**：每个控制器的采样基线、重试与清理任务相互独立，断线期间仍可查询历史。保持控制器地址与数据目录不变即可沿用旧库，修改 `id`、`name` 或排列顺序不影响历史数据。
- **进程与存储**：请使用单个常驻进程运行并保持数据目录可写。SQLite 采用 WAL 模式，设备别名、告警规则/事件与实例偏好保存在同目录的 `meta.sqlite` 中。容器内将配置文件只读挂载到 `/app/config.json`，将持久卷挂载到 `/data`（镜像默认的 `/app/data` 指向 `/data`）。

</details>

---

## 使用指南

| 主题 | 操作与行为说明 |
| :--- | :--- |
| **多实例与直达链接** | 默认查看配置中的第一个实例。存在多个实例时，可在页面标题旁切换具体实例或选择「全部实例汇总」，也支持通过 `?instance=all&view=overview` 或 `?instance=office&view=logs` 直达目标视图。 |
| **时间范围与账单周期** | 支持最近 1 小时、24 小时、7 天、30 天、本账单周期及自定义日期；可在「采集设置」按实例指定每月 1–31 日重置。汇总「本账单周期」时，各实例只计入各自账期内流量，趋势图使用统一时间间隔。日期、账期和热力图均使用浏览器本地时区。 |
| **快捷过滤与排除** | 「只看直连」包含 `DIRECT`、`直连`、`全球直连` 等直连出站，节点下拉框按名称精确筛选。「仅代理」保留其他节点的排除条件。可点击筛选标签逐项移除，或使用「清空筛选」重置。 |
| **趋势图与热力图交互** | 水平拖动趋势图可缩放时段；点击数据点或用方向键选择后按 `Enter` 可进入对应时段的访问记录。用户/网站/节点对比仅影响曲线，列表和导出仍包含筛选范围内的全部记录。热力图支持 `Tab` 进入或离开、方向键切换星期和小时、`Home` / `End` 跳至当天首尾。 |
| **CSV 数据导出** | 概览、节点、规则、用户、网站与访问记录均支持按当前筛选条件导出 CSV（单次最多 5 万行，内置表格公式注入防护）。规则搜索同步作用于兜底诊断、排行和导出；多实例的用户与网站排行先合并再排序分页。实时连接、告警报告与采集设置页不支持导出。 |
| **主题外观** | 侧栏「外观」默认跟随系统实时切换浅色与深色模式，也可手动固定一种模式，偏好保存在当前浏览器中。 |
| **实时连接操作** | 窄屏下展开单条连接可查看来源、协议、进程和出站。确认断开前请核对实例、用户、目标和开始时间；若最新快照中该连接已结束或发生变化，操作会自动停止。 |
| **周期报告与告警配置** | 切换报告周期或告警标签会保留当前实例的未保存设置；切换实例、离开页面或刷新前请先保存。手动推送全部实例的报告时，需单独选择渠道、填写临时接收地址并核对脱敏后的目标。 |
| **手动降采样** | 未启用自动降采样时，手动操作默认将 7 天前的分钟明细合并为小时数据，仍受实例保留天数限制。确认框会列出实例与具体分界时间；分钟明细合并后**无法还原**，建议操作前先下载该实例的 SQLite 备份。 |

---

## API 端点参考

> [!NOTE]
> 所有写操作（`POST` / `DELETE`）均强制校验同源请求头（`Origin` 与 `Host` 匹配）。

| 端点 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/traffic` | `GET` | 查询聚合流量报表、热力图及节点/规则/用户/网站/日志明细（支持 `instance=all`、`directOnly=true`、`excludeNode`、`excludeUser`、`search`、`group`、`breakdown`、`compare`、`tzOffset`、`export=csv`）。在 `range=billing` 下可用 `billingScope=true` 将 `from` 与 `to` 区间与各实例账期取交集 |
| `/api/live` | `GET` `DELETE` | 获取实时连接快照与瞬时速率（支持 `search`、`sort`）；`DELETE` 断开指定连接 |
| `/api/providers` | `GET` | 查询控制器机场订阅额度、节点存活延迟、7 天代理日均速率及零命中冗余规则（60 秒缓存，支持 `refresh=1`） |
| `/api/aliases` | `GET` `POST` `DELETE` | 管理设备别名与多 IP 合并规则，以及读写实例偏好（`billingDay`、定期报告推送配置） |
| `/api/alerts` | `GET` `POST` `DELETE` | 查询告警规则与事件、创建/编辑/启停规则、标为已读（单条/全部）、发送 Webhook 测试通知、删除规则 |
| `/api/digest` | `GET` `POST` | 生成本周/上周/本月/上月结构化流量摘要与 Markdown；`POST` 推送至 Webhook。汇总报告必须显式指定接收地址；单实例仅在省略地址字段时使用已保存配置，显式传空值会拒绝发送 |
| `/api/storage` | `GET` `POST` | 查看 SQLite/WAL 体积、各表行数与归属覆盖率；`GET ?action=backup` 下载 SQLite 热备份；`POST` 执行 `vacuum` 或 `rollup`（确认降采样时，随 `instance` 提交该实例的 `manualRollup` 对象作为 `plan` 以固定已确认的分界时间） |
| `/api/metrics` | `GET` | 输出 Prometheus Exposition 文本格式指标（`text/plain; version=0.0.4`） |
| `/api/health` `/api/ready` | `GET` | 运行健康检查与数据库就绪探针 |

---

## 统计口径

- **全局流量增量**：全局上传与下载采用核心累计计数器的增量计算。每个实例启动后的第一次采样建立基线；核心计数器回退时从新计数开始并保留历史；程序停止期间的流量不会补录。
- **用户与网站归属**：用户优先取 `metadata.inboundUser`，缺失时回退为 `sourceIP`；配置设备别名后按映射的逻辑设备合并展示。网站使用域名，无域名时显示目标 IP；应用**不读取**页面路径或请求正文。
- **连接去重与聚合**：连接按 ID 与开始时间辨认；核心统计清零后仍存活的连接继续按自身计数器计算增量。新连接数统计采集中首次出现的连接。访问记录按分钟、用户、来源 IP、目标、协议和出站合并，反映观测到的网络活动，不能直接等同于网页浏览次数。
- **节点与策略链路**：出站节点取连接的 `chains[0]`，策略组链路取 `chains.slice(1)`。筛选单个节点或开启「仅代理」时按连接明细汇总；缺少出站信息的连接归入「未知节点」。
- **短连接与归属覆盖率**：两次采样之间结束的连接及最后传输的字节可能缺少明细归属，导致用户/网站明细之和略小于全局总量，可在「归属覆盖率」指标中直观观测。启用 **WebSocket 通道**可显著降低短连接漏采率。

> [!CAUTION]
> **安全须知**：本机运行默认仅监听回环地址，应用没有内置用户登录。请勿直接公开到互联网，如需远程访问，应在受信网络内加上身份验证与 HTTPS。配置文件包含明文密钥，请限制文件权限（如 `chmod 600`）且勿提交至仓库；请妥善保管配置、数据库、备份文件与导出的 CSV，仅在获得授权的网络上使用。

---

## Kubernetes 部署

完整的生产集群初始化步骤与 GitLab CI/CD 流水线配置，请参阅 [**Kubernetes 部署指南 (`docs/deployment.md`)**](docs/deployment.md)。可运行 `ruby deploy/check.rb` 离线校验示例清单。

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。连接统计思路参考 [MetaCubeXD](https://github.com/MetaCubeX/metacubexd)。
