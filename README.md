# DSH daily quota meter

A small [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that shows how much of
your API relay's **daily spending budget** is already used, as one compact bar under the message
composer, plus a `quota_status` tool so the agent can answer "how much quota is left?".

It reads the per-key budget that a [LiteLLM](https://docs.litellm.ai/) proxy maintains for the virtual key
DSH already uses. Nothing is measured locally and no token counting is duplicated.

## 它做什么

DSH 自带的面板显示的是 DeepSeek 官方账户的钱包余额。如果你的 DSH 走的是 LiteLLM 这类 OpenAI 兼容中转站，
那个面板读不到你的真实额度。这个插件补上这一块：

- **输入框下方一小条**：`0.8% · $0.08` —— 已用百分比 · 已用金额，进度条填充即已用比例
- 超过 80% 转黄，超过 95% 转红；悬停显示每日上限和重置时间
- 固定 44px 宽度，与输入框下方同行的其他状态字样并排，不挤占它们的空间
- **每 5 秒刷新一次**；页面切到后台时暂停，切回立即补一次
- **`quota_status` 工具**：智能体可直接报告已用、上限、剩余和重置时间
- 中转站不可达时显示「额度不可用」，密钥缺失时显示「未配置额度密钥」，不会报错或崩掉

## 前提

- DSH Desktop / Web，profile 里能安装本地插件（开发时验证于 DSH `0.2.2-rc.5`）
- 一个 **LiteLLM Proxy**（开发时验证于 `1.85.0`）或任何实现了 `GET /key/info` 的兼容中转站
- 该 key 在代理端设置了 `max_budget` + `budget_duration`（否则插件只显示已用金额，没有百分比）

## 安装

1. 克隆本仓库到本地任意目录。
2. 编辑 `cordis.patch.yml`，填上你的中转站：

   ```yaml
   baseURL: 'http://127.0.0.1:4000/'   # 你的 LiteLLM 代理根地址
   credentialRef: RELAY_API_KEY         # DSH 凭据里持有虚拟 key 的名字
   ```

   凭据名要跟 DSH 里已有的凭据引用一致（通常就是模型 provider 配置里 `apiKeyEnv` 用的那个名字）。
   插件通过 DSH 的 credentials 服务按名字解析，**key 本身不写进配置**。

3. 把这个目录装进当前 profile：**设置 > 插件 > 添加插件**（选择本地目录），
   或让 agent 用 `plugin_manager` 的 `install_bundle` 指向该目录。
4. 刷新页面。

## 配置

| 键 | 默认值 | 说明 |
|---|---|---|
| `baseURL` | `http://localhost:4000/` | 中转站根地址 |
| `credentialRef` | `RELAY_API_KEY` | 保存 API key 的凭据名 |
| `refreshMs` | `5000` | 界面刷新间隔；服务端把这个值发给界面，改一处两边同步 |
| `cacheMs` | `4000` | 服务端取数缓存，避免多个窗口重复打中转站 |
| `timeoutMs` | `8000` | 单次请求超时 |
| `routePath` | `/dsh-quota/status` | 供界面读取的同源路由 |

## 数据从哪来

一次 `GET {baseURL}key/info`，取 `info` 里的 `spend`、`max_budget`、`budget_duration`、
`budget_reset_at`。插件据此算出已用百分比、已用金额与重置时间。

## 隐私与安全

- API key **只在 Host 侧使用**。浏览器只拿到 `/dsh-quota/status` 这条同源 JSON 里的派生金额，
  页面代码和 DOM 里都没有 key。
- 不做任何上报、不写日志、不收集使用数据。
- 请求发往你自己配置的 `baseURL`。如果你的中转站是纯 HTTP，key 会以明文经过网络——这与 DSH
  本身的推理请求同一风险等级；有条件请用 HTTPS。

## 已知边界

- **不是毫秒级实时**：代理是在一次请求结束后才记账，所以一轮长输出结束前数字不会动。
- 重置时间按代理的预算窗口（通常是 UTC 零点）切分，界面按本机时区显示。例如 UTC 零点即北京时间 08:00。
- 只读：不会修改或购买额度。
- 没有按次消费明细：LiteLLM 的 `/spend/logs` 需要管理员权限，本插件只用总额。
- `max_budget` 为 null 的 key 只显示已用金额，不显示百分比。

## License

MIT
