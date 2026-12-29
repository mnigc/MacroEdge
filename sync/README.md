# 数据同步脚本

按**展示模块**组织：一个脚本对应一个页面（或一组同源信号）的完整数据供给。
指标定义与取数逻辑集中在 `indicators.py`（注册表 + 增量引擎），脚本只声明「我要哪些指标」。

```
sync/
├── indicators.py            # 指标注册表 + 同步引擎（FRED）
├── sync_base.py             # 静态 JSON 存储层（原子写入、按日期增量合并、manifest 生成）
│                            #   + 直接读取函数（load_indicator_points / load_asset_points / load_regime_points）
│                            #   + upsert_analysis_result()
├── analysis.py              # 统计/相关性/事件研究纯函数（预计算脚本共用）
├── run_sync.py              # 统一调度入口（任务清单/顺序的单一事实来源：TASKS / TASK_ORDER）
├── # ── 取数层 ──
├── sync_indexes.py          # 美股四大指数
├── sync_gold_decision.py    # 黄金决策
├── sync_global_liquidity.py # 全球流动性
├── sync_commodities.py      # 大宗商品
├── sync_cpi.py              # CPI 通胀
├── sync_leading.py          # 领先指标
├── sync_regime.py           # 宏观体制与风险异常
├── sync_macro_analysis.py   # 宏观分析交叉数据（FRED）
├── sync_nowcast.py          # Nowcast（GDPNow / ENI）
├── sync_regime_backtest.py  # 预计算：体制快照 + 多指数×体制回测矩阵
├── # ── 预计算层（写 public/data/analysis/）──
├── sync_cross_asset.py      # 跨资产相关性矩阵
├── sync_macro_consensus.py  # 宏观信号一致性评分
├── sync_credit_stress.py    # 信用-利率交叉压力
├── sync_analysis_liquidity.py # 全球流动性分析（净流动性/分位/z-score/前瞻收益）
├── sync_inflation_anchor.py # 通胀预期锚定分析
├── sync_yield_curve.py      # 收益率曲线 × 宏观体制
└── sync_gold_correlation.py # 黄金定价残差 + 美元关联信号
```

---

## 1. 任务与展示模块对应

**取数层**（写 `series/` / `assets/` / `gold_price_history.json` / `tables/regime_snapshots.json`）：

| 任务 key | 展示模块（页面） | 同步内容 | 数据源 |
|---|---|---|---|
| `indices` | 宏观体制回测 / 指数对比 | 美股四大指数日线 | stooq → Yahoo（降级） |
| `gold_decision` | 黄金决策 | 金价历史（GC=F）+ 今日金价、美元指数 DXY、DFII10、T10YIE | gold-api + Yahoo + FRED |
| `global_liquidity` | 全球流动性 | 美联储/欧央行/日央行总资产、RRP、TGA、SOFR | FRED |
| `commodities` | 大宗商品 | WTI/布伦特/铜/铁矿石/天然气 | Yahoo / FRED |
| `cpi` | CPI 通胀 | CPI/核心CPI/PCE/核心PCE/PPI | FRED |
| `leading` | 领先指标 | 金融状况/就业/生产/地产/需求/信心 | FRED |
| `regime` | 宏观体制 / 风险异常 | CPI、DGS10、DGS2、CFNAI、FEDFUNDS、DFII10、T10YIE、BBB 信用利差、VIXCLS | FRED |
| `macro_analysis` | 宏观分析交叉数据 | 收益率曲线 / 通胀预期 / 信用利差等 22 个指标 | FRED |
| `nowcast` | Nowcast | 亚特兰大 GDPNow / 圣路易斯联储 ENI | FRED |
| `regime_backtest` | 宏观体制回测 | 体制快照 + 多指数×体制回测矩阵 | 读静态 JSON 计算 |

**预计算层**（读上面的静态 JSON，算完写 `analysis/<ENDPOINT_SAFE>.json`）：

| 任务 key | 展示模块（页面） | 端点 |
|---|---|---|
| `analysis_cross_asset` | 跨资产相关性 | `analysis/cross-asset-correlation` |
| `analysis_macro_consensus` | 宏观共识 | `analysis/macro-consensus` |
| `analysis_credit_stress` | 信用压力监测 | `analysis/credit-stress` |
| `analysis_liquidity` | 全球流动性 | `analysis/liquidity` |
| `analysis_inflation_anchor` | 通胀预期锚定 | `analysis/inflation-anchor` |
| `analysis_yield_curve` | 收益率曲线体制 | `analysis/yield-curve-regime` |
| `analysis_gold_correlation` | 黄金定价残差 | `gold/correlation` |

> 组合信号板 `/signal-board` 不单独同步数据，它直接聚合上面各模块的 API。

### 1.1 执行顺序：预计算必须在取数之后

`analysis_*` 任务读的是取数层写好的静态 JSON（`series/` / `assets/` / `tables/regime_snapshots.json`），**顺序颠倒会用到上一轮数据（恒定滞后一天），
空数据首次运行则必然全部失败**。`run_sync.py` 用 `TASK_ORDER` 显式定义顺序，
`--group` / `--all` 均按此执行（早期版本用 `sorted()` 按 key 字母序，恰好把 7 个
`analysis_*` 排到最前，是个已修复的 bug）。

新增任务时**务必**把 key 加进 `TASK_ORDER`，未登记的会排在末尾并可能破坏依赖。

---

## 2. 快速开始

```bash
cd /opt/macro
python3 -m venv .venv
/opt/macro/.venv/bin/python3 -m pip install -r requirements.txt
```

### 运行

```bash
cd /opt/macro

# 查看所有任务
/opt/macro/.venv/bin/python3 run_sync.py --list

# 单个任务
/opt/macro/.venv/bin/python3 run_sync.py gold_decision

# 任务组
/opt/macro/.venv/bin/python3 run_sync.py --group daily    # 每交易日盘后

# 全部
/opt/macro/.venv/bin/python3 run_sync.py --all
```

### 任务分组

| 组 | 任务数 | 包含 |
| --- | --- | --- |
| **daily** | 17 | 10 个取数任务 + 7 个预计算任务，见上一节（以 `run_sync.py --list` 为准） |

> 任务失败会让 `run_sync.py` 以**退出码 1** 结束（此前恒为 0，失败被 CI 静默吞掉）。
> CI / 定时任务据此判定成功与否。

### 全量回补

指标类脚本支持 `--full`（忽略已有最新日期，从 2000 年起全量拉取）：

```bash
/opt/macro/.venv/bin/python3 sync_regime.py --full
```

---

## 3. 1Panel 定时任务

只需配置 **1 个任务**：

```
任务名称: 数据同步-每日
执行周期: 自定义 cron  30 7 * * 2-6
命令: cd /opt/macro && /opt/macro/.venv/bin/python3 run_sync.py --group daily
```

> 时间以服务器时区为准。示例按北京时间（UTC+8）：UTC 23:30（美东冬令时 18:30 / 夏令时 19:30，美国收盘且 FRED 当日数据发布后）= 北京次日 07:30，即周二至周六早上 `2-6`。不要早于美国收盘与 FRED 发布跑，否则会把盘中价写成当日收盘。

### 3.1 GitHub Actions（补充，非主用）

项目内置 `.github/workflows/sync.yml`，可用 GitHub 托管 runner 定时同步：

- **定时**：每个交易日 UTC 23:30 执行（`30 23 * * 1-5`，美东冬令时 18:30 / 夏令时 19:30，收盘且 FRED 发布后）
- **执行内容**：`run_sync.py --group daily` 全量任务（取数层 + 预计算层），
  清单与顺序由 run_sync.py 的 TASKS / TASK_ORDER 单一维护
- **失败提醒**：同步失败时自动开 GitHub issue（避免定时任务静默失败）
- **手动触发**：Actions 页面 → run workflow → 可随时补跑

需要在仓库 **Settings → Secrets and variables → Actions** 配置一个 secret：

| Secret 名称 | 值 |
| --- | --- |
| `FRED_API_KEY` | FRED API Key |

同步完成后 workflow 会把 `public/data/` 提交回 `main`，触发 `deploy.yml` 自动构建并发布。
无需数据库、无需任何连接串。

---

## 4. 指标注册表（indicators.py）

新增一个展示指标只需在 `INDICATORS` 里加一行，`ensure_defs()` 会自动把
中文名/单位/频率/数据源 UPSERT 进 `indicators` 表：

```python
("DGS10", "US"): dict(zh="美债收益率 10Y", en="US Treasury 10Y", cat="利率",
                      sub="美债收益率", unit="%", freq="daily",
                      source="fred", series="DGS10"),
```

- `source="fred"` → `series` 为 FRED series id
- 跨模块共用的指标（如 DGS10 同时被 regime / gold_decision 使用）在同一次 `run_sync`
  进程内只会真正拉取一次，日志里显示「本轮已同步过，跳过」

```bash
/opt/macro/.venv/bin/python3 indicators.py   # 打印注册表清单
```

---

## 5. 故障排查

```bash
# 最近同步状态与产物清单
python -c "import json; m=json.load(open('../public/data/manifest.json')); print(m['generatedAt'], m['latestSyncAt'], m['latestSyncStatus'], m['fileCount'], 'files', m['totalBytes'], 'bytes')"

# 同步日志（最近 20 条）
python -c "import json; [print(r['syncType'], r['status'], r['finishedAt'], r['errorMessage']) for r in json.load(open('../public/data/tables/data_sync_logs.json'))[-20:][::-1]]"

# 脚本日志
tail -100 /opt/macro/sync/logs/run_sync_*.log
tail -100 /opt/macro/sync/logs/sync_gold_decision_*.log
```

---

## 6. 静态数据目录（无数据库）

同步产物默认写入 `<项目根>/public/data/`，可用 `MACROEDGE_DATA_DIR` 覆盖：

```
public/data/
├── indicators.json                  指标元信息 {"CODE/REGION": {...}}
├── series/<CODE>.json               指标序列 [{date, value}, ...]
├── assets/<SAFE_SYMBOL>.json        资产收盘价 [{date, close}, ...]（^GSPC -> _GSPC）
├── gold_price_history.json          多源金价 [{date, source, currency, unit, close}, ...]
├── tables/<name>.json               regime_snapshots / *_summaries / nowcast_snapshots / data_sync_logs
├── analysis/<ENDPOINT_SAFE>.json    预计算结果 {endpoint, payload, computedAt, validFrom, version}
└── manifest.json                    生成时间、文件清单、最近同步状态
```

只需配置数据源凭据：

```bash
export FRED_API_KEY='<your fred api key>'
```

所有写入通过 `sync_base.py` 的 `write_json()` 原子替换（先写 `.tmp` 再 `os.replace`），
按主键字段增量合并去重；`run_sync.py --group daily` 结束后自动生成 `manifest.json`。

---

## 7. 本地文件依赖

`sync_gold_decision.py` 已移除本地 Excel 依赖，金价历史改为从 Yahoo Finance 拉取（GC=F），
不再需要 `gold_price.xlsx` / `gold_changes.xlsx`，也不依赖本地文件。
