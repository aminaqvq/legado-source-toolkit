# Windows 桌面版（预发布）

## 用途

桌面版将现有 React 界面和本地 Fastify 服务装入 Electron。它用于离线导入、名称清洗、重复组决策、评分和导出 Legado 书源 JSON；不会执行书源提供的 JavaScript。

## 安装版与便携版

- `Legado-Source-Toolkit-Setup-<version>-x64.exe`：NSIS 安装器，可选择安装目录并提供卸载程序。
- `Legado-Source-Toolkit-Portable-<version>-x64.exe`：不写安装注册信息；若 EXE 目录可写，设置 `LST_PORTABLE=1` 后使用旁边的 `LegadoSourceToolkitData/`。不可写时回退到用户数据目录，不会导致启动失败。

当前构建未签名。Windows 可能显示“未知发布者”提示；请核对 `SHA256SUMS.txt`，不要关闭 Windows 安全防护。未配置自动更新或发布渠道。

## 数据位置

常规模式：

- 状态：`<userData>/lst-app/{config,profiles,decisions,logs,state}`
- 工作区：`<Documents>/Legado Source Toolkit/{uploads,runs,results,exports,backups}`
- 临时文件：`<temp>/legado-source-toolkit/`

桌面程序通过系统文件选择器复制 JSON 到受控 `uploads/`；Renderer 不获得任意文件系统权限。结果目录按钮只会打开受控 `results/`。

## 使用流程

1. 启动 EXE，确认侧栏显示 API 在线和桌面模式。
2. 在“上传书源”选择本地 JSON，或拖拽不超过 50MB 的 JSON。
3. 在“处理运行”选择 `审慎`、`标准` 或 `纯净` 名称清洗。默认是 `标准`。
4. 在“名称清洗”查看原名、建议、Unicode 事件和规则；接受建议、保留原名或手工编辑后保存。
5. 在“去重风险”选择保留成员、全部保留或标记不是重复；被硬过滤的成员不会恢复。
6. 如需要，在处理页开启质量星级。星级仅写入显示/导出名称，最高 `★★★`，不会改变去重、校验或评分。
7. 运行离线处理，在“结果查看”找到结果；使用“打开结果目录”访问受控目录。

## 安全与限制

- 本地 API 生产模式仅绑定 `127.0.0.1` 的随机端口，并要求每次启动生成的内存令牌。
- `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`；导航、新窗口和权限请求均受限。
- 浏览器版仍运行在 Vite `5173` + API `5178`；桌面生产版由同一 Fastify origin 提供前端和 API。
- 在线验证可能涉及目标站点，默认建议离线；工具不会执行不可信书源 JavaScript。
- 当前不能完全复刻 Legado Android/WebView 的网络、Cookie 和 JS 行为。

## 开发、测试与打包

```powershell
pnpm desktop:typecheck
pnpm desktop:build
pnpm desktop:dev
pnpm test:e2e
pnpm desktop:package
pnpm desktop:dist:portable
pnpm desktop:dist:installer
pnpm desktop:dist:win
```

`desktop:dist:win` 生成 `release/` 中的 EXE、`SHA256SUMS.txt` 和 `build-report.json`。可选地通过 `CSC_LINK` / `CSC_KEY_PASSWORD` 提供签名材料；不要将证书或密码提交到仓库。

## 手工安装验证清单

1. 安装 NSIS 产物，启动、关闭、卸载，确认用户工作区未被删除。
2. 运行 portable 产物，验证可写目录与只读目录回退。
3. 断开网络后导入 `samples/` JSON，完成名称清洗、重复决策、离线处理和结果打开。
4. 确认关闭后没有遗留 Fastify/Electron 进程。
