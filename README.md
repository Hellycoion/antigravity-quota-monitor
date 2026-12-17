# Antigravity 额度监控插件 (`quota-monitor`)

轻量级 Antigravity MCP App 插件，用于在 **Antigravity App（桌面端）** 的右侧辅助栏（`aux_pane`）和左侧全局导航栏（`global`）实时查看各模型分组的 5 小时 / 周剩余额度、重置倒计时与消耗趋势。

## 特性

- **官方合规数据源**：调用官方 `agy usage --json` 自动识别已登录账号（如个人 Pro 等）并读取各模型分组的真实剩余比例与重置时间。
- **不消耗模型额度**：面板定时刷新走 MCP App 的 `app-only` 工具，完全不触发模型调用、不占对话上下文，多视图共享服务端缓存去重。
- **Windows 零黑框闪烁**：内置轻量级 GUI 子系统启动器（`RunHidden.cs`），通过 Windows 原生离屏桌面（`CreateDesktopW`）+ 无头 ConPTY + Job Object 隔离，并设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`，彻底杜绝后台轮询闪出终端窗口。
- **零重型依赖**：单文件打包的 MCP Server（`dist/server.cjs`）+ 单文件前端页面（`dist/dashboard.html`），自动跟随 Antigravity 明暗主题。
- **秒级倒计时 + 消耗趋势**：前端本地每秒更新重置倒计时，并在插件数据目录中保存最近 7 天采样点绘制消耗曲线（5h / 24h / 7天）与估算消耗速率。

## 环境要求

- Node.js 20+
- 官方 [Antigravity CLI (`agy`)](https://antigravity.google) v1.5.22+（仅需一次性登录 Google 账号作为数据源）

## 快速安装（Windows）

### 1. 安装并登录一次官方 `agy` CLI

在 PowerShell 中运行：

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

然后运行一次 `agy` 按提示完成 Google 账号登录，登录完成后即可关闭终端。

### 2. 克隆并安装本插件

```powershell
git clone https://github.com/Hellycoion/antigravity-quota-monitor.git
cd antigravity-quota-monitor
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

安装脚本会自动安装依赖、构建单文件产物并部署到 `%USERPROFILE%\.gemini\config\plugins\quota-monitor`。

### 3. 在 Antigravity App 中打开

- 点击右侧辅助栏的 **`+`** 菜单选择 **额度监控**（常驻侧边栏）；
- 或从左侧导航栏直接打开 **额度监控** 完整视图；
- 也可以在任意对话里直接说：“打开实时额度监控面板”。

> 若刚安装完插件尚未出现在菜单中，刷新插件列表或重启一次 Antigravity App 即可。

## 本地开发与测试

```powershell
npm install
npm run build
npm test
```

## License

MIT
