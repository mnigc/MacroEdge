#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算宏观体制回测数据，解决 backtest API 性能问题。

流程:
1. 从 indicator_data 批量加载 9 个指标全量数据（9 次查询）
2. 从 asset_prices 加载 S&P500 全量价格
3. 在内存中按月末计算体制 + 前向收益
4. 批量写入 regime_snapshots + regime_backtest_summaries

用法:
    python sync_regime_backtest.py [--years N]
"""
import sys
from bisect import bisect_right
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from collections import defaultdict

from sync_base import (
    _setup_logger, write_sync_log, SyncError,
    load_series, load_asset_prices, save_table,
)

log = _setup_logger("sync_regime_backtest")

INDICATOR_CODES = [
    "CFNAI", "CPI", "FEDFUNDS", "DGS10", "DGS2",
    "T10YIE", "VIXCLS", "BAMLC0A4CBBB", "DFII10",
]
SP500_SYMBOL = "^GSPC"

# 指数对比列表：符号 → 中文名
INDEX_LIST = [
    ("^GSPC", "标普500指数"),
    ("^IXIC", "纳斯达克综合指数"),
    ("^DJI", "道琼斯工业平均"),
    ("^RUT", "罗素2000"),
]

LABELS = {
    "GOLDILOCKS": "金发女孩", "RISK_ON": "风险偏好", "OVERHEAT": "过热",
    "STAGFLATION": "滞胀", "RISK_OFF": "风险规避", "RECOVERY": "复苏", "UNKNOWN": "不确定",
}


def load_indicator_data(start_date: str):
    """批量加载所有指标数据，返回 {code: [(date, value), ...]}"""
    data = {}
    for code in INDICATOR_CODES:
        rows = load_series(code, since=start_date)
        data[code] = [(r["date"], float(r["value"])) for r in rows]
        log.info(f"  加载 {code}: {len(data[code])} 条")
    return data


def load_sp500_prices(start_date: str):
    """加载 S&P500 价格，返回 {date_str: price}"""
    return load_index_prices(SP500_SYMBOL, start_date)


def load_index_prices(symbol: str, start_date: str):
    """加载指定指数价格，返回 {date_str: price}"""
    rows = load_asset_prices(symbol, since=start_date)
    log.info(f"  加载 {symbol}: {len(rows)} 条")
    return {r["date"]: float(r["close"]) for r in rows}


def get_latest_value(arr: list, date: str) -> float | None:
    """获取 <= date 的最新值"""
    if not arr:
        return None
    for d, v in reversed(arr):
        if d <= date:
            return v
    return None


def compute_yoy(data: dict, date: str) -> float | None:
    """计算 YoY 同比。

    CPI 于次月中旬发布：月末 t 只能使用 t-1 月及更早的 CPI，避免把当月
    尚未公布的 CPI 计入当月体制快照。
    """
    arr = data.get("CPI", [])
    if not arr:
        return None
    cutoff = add_months(date, -1)
    current = None
    for d, v in reversed(arr):
        if d <= cutoff:
            current = (d, v)
            break
    if current is None:
        return None
    curr_date, curr_val = current
    year_ago = datetime.strptime(curr_date, "%Y-%m-%d") - timedelta(days=365)
    year_ago_str = year_ago.strftime("%Y-%m-%d")
    for d, v in reversed(arr):
        if d <= year_ago_str:
            if v == 0:
                return None
            return round((curr_val - v) / v * 100, 2)
    return None


def score_indicator(code: str, value: float) -> int:
    """评分单个指标"""
    if code == "CFNAI":
        return 1 if value > 0 else (-1 if value < -0.5 else 0)
    elif code == "CPI":
        return 1 if value < 3 else (0 if value < 5 else -1)
    elif code == "FEDFUNDS":
        return 0 if value > 5 else (1 if value > 2 else (0 if value > 0 else -1))
    elif code == "T10YIE":
        return 1 if value < 2.5 else (0 if value < 3.5 else -1)
    elif code == "VIXCLS":
        return 1 if value < 20 else (0 if value < 30 else -1)
    elif code == "BAMLC0A4CBBB":
        return 1 if value < 1.5 else (0 if value < 2.5 else -1)
    elif code == "DFII10":
        return 1 if value < 2 else (0 if value < 3 else -1)
    return 0


def decide_regime(scores: dict) -> tuple[str, int]:
    """根据指标评分决定体制（与 src/pages/api/v1/regime.json.ts 的 decideRegime 保持一致）。

    规则：
      - 增长 OK + 通胀不高 + 无压力：金发女孩（斜率不健康时降分）
      - 增长 OK + 通胀不高 + 有压力：风险规避（压力环境不可能是 RISK_ON）
      - 增长 OK + 通胀高：无压力=过热，有压力=滞胀
      - 增长弱 + 通胀高：滞胀（有压力 3 分，无压力 2 分）
      - 增长弱 + 通胀不高 + 有压力：风险规避
      - 增长弱 + 通胀不高 + 无压力：复苏（政策利率偏低 5 分，否则 3 分）
      - 核心信号全为中性：UNKNOWN（数据不足以判断）
    """
    growth_ok = scores.get("CFNAI", 0) == 1
    inflation_high = scores.get("CPI", 0) == -1
    stress = scores.get("VIXCLS", 0) == -1 or scores.get("BAMLC0A4CBBB", 0) == -1
    slope_ok = scores.get("slope", 0) == 1

    core = [scores.get(k, 0) for k in ("CFNAI", "CPI", "FEDFUNDS", "VIXCLS", "BAMLC0A4CBBB")]
    if all(v == 0 for v in core):
        return "UNKNOWN", 0

    if growth_ok and not inflation_high and not stress:
        return ("GOLDILOCKS", 10) if slope_ok else ("GOLDILOCKS", 8)
    if growth_ok and not inflation_high and stress:
        return "RISK_OFF", 4
    if growth_ok and inflation_high and not stress:
        return "OVERHEAT", 6
    if growth_ok and inflation_high and stress:
        return "STAGFLATION", 4
    if not growth_ok and inflation_high:
        return ("STAGFLATION", 3) if stress else ("STAGFLATION", 2)
    if not growth_ok and not inflation_high and stress:
        return "RISK_OFF", 2
    if scores.get("FEDFUNDS", 0) == 1:
        return "RECOVERY", 5
    return "RECOVERY", 3


def compute_confidence(scores: dict, score_val: int, completeness: float = 1.0) -> int:
    """计算置信度 0-100：体制得分强度（0-10 尺度）× 输入数据完整度。

    旧实现分母按 0~1 量纲设 count*0.15，任何非零得分都会 clamp 到 100，
    置信度实际只有 0/100 两态，失去区分度。
    """
    if score_val <= 0:
        return 0
    return max(0, min(100, round(abs(score_val) / 10 * 100 * max(0.0, min(1.0, completeness)))))


def get_month_ends(start: str, end: str) -> list[str]:
    """生成月末日期列表"""
    dates = []
    d = datetime.strptime(start, "%Y-%m-%d")
    end_d = datetime.strptime(end, "%Y-%m-%d")
    while d <= end_d:
        # 月末
        import calendar
        last_day = calendar.monthrange(d.year, d.month)[1]
        me = datetime(d.year, d.month, last_day)
        if me > end_d:
            me = end_d
        dates.append(me.strftime("%Y-%m-%d"))
        # 下月1日
        if d.month == 12:
            d = datetime(d.year + 1, 1, 1)
        else:
            d = datetime(d.year, d.month + 1, 1)
    return dates


class PriceSeries:
    """价格序列：按日期二分查找，并限制最大滞后天数。"""

    def __init__(self, prices: dict):
        self.dates = sorted(prices.keys())
        self.map = prices

    def on_or_before(self, date: str, max_lag_days: int = 7) -> float | None:
        i = bisect_right(self.dates, date) - 1
        if i < 0:
            return None
        d = self.dates[i]
        lag = (datetime.strptime(date, "%Y-%m-%d") - datetime.strptime(d, "%Y-%m-%d")).days
        if max_lag_days is not None and lag > max_lag_days:
            return None
        return self.map[d]


def price_at(prices: dict, date: str, max_lag_days: int = 7) -> float | None:
    """获取 <= date 且滞后不超过 max_lag_days 的最近价格。

    旧实现只返回 <= date 的最后一条，前瞻日期超出数据末尾时会拿到最后价格，
    把「尚未到期」算成 0 收益；现在超窗直接返回 None。
    """
    return PriceSeries(prices).on_or_before(date, max_lag_days)


def add_months(date_str: str, months: int) -> str:
    """日期加N个月"""
    d = datetime.strptime(date_str, "%Y-%m-%d")
    import calendar
    new_month = d.month + months
    new_year = d.year + (new_month - 1) // 12
    new_month = ((new_month - 1) % 12) + 1
    last_day = calendar.monthrange(new_year, new_month)[1]
    new_day = min(d.day, last_day)
    return datetime(new_year, new_month, new_day).strftime("%Y-%m-%d")


def sync_backtest(years: int = 10):
    """执行回测同步"""
    end_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    start_date = (datetime.now(timezone.utc) - timedelta(days=years * 365)).strftime("%Y-%m-%d")
    log.info(f"开始回测同步: {start_date} ~ {end_date}")

    # 1. 批量加载数据
    log.info("加载指标数据...")
    indicator_data = load_indicator_data(start_date)
    log.info("加载 S&P500 价格...")
    sp500 = load_sp500_prices(start_date)

    if not sp500:
        log.error("无 S&P500 数据，无法回测")
        write_sync_log("regime_backtest", "failed", 0, "无 S&P500 数据", "regime_snapshots")
        raise SyncError("regime_backtest: 无 S&P500 数据")

    # 2. 获取所有月末日期
    month_ends = get_month_ends(start_date, end_date)
    log.info(f"待计算月末: {len(month_ends)} 个")
    sp_series = PriceSeries(sp500)

    # 3. 逐月计算体制
    snapshots = []
    for me in month_ends:
        sp_price = sp_series.on_or_before(me, 7)
        if sp_price is None:
            continue

        # 获取各指标值
        cfnai = get_latest_value(indicator_data.get("CFNAI", []), me)
        cpi_yoy = compute_yoy(indicator_data, me)
        fedfunds = get_latest_value(indicator_data.get("FEDFUNDS", []), me)
        dgs10 = get_latest_value(indicator_data.get("DGS10", []), me)
        dgs2 = get_latest_value(indicator_data.get("DGS2", []), me)
        t10yie = get_latest_value(indicator_data.get("T10YIE", []), me)
        vix = get_latest_value(indicator_data.get("VIXCLS", []), me)
        bbb = get_latest_value(indicator_data.get("BAMLC0A4CBBB", []), me)
        dfii10 = get_latest_value(indicator_data.get("DFII10", []), me)

        # 缺失指标不再用硬编码默认值伪造当月真实值（上游失败日的快照
        # 会变成合成数据）：缺失项中性评分 0 分、快照列写 NULL
        vals = {
            "cfnai": cfnai, "cpi_yoy": cpi_yoy, "fedfunds": fedfunds,
            "dgs10": dgs10, "dgs2": dgs2, "t10yie": t10yie,
            "vix": vix, "bbb_spread": bbb, "dfii10": dfii10,
        }
        present = sum(1 for v in vals.values() if v is not None)
        # 超过一半指标缺失（上游大面积失败）时整月跳过，不产垃圾快照
        if present * 2 < len(vals):
            log.warning("%s 指标缺失过多（%d/9），跳过该月", me, present)
            continue

        slope = round(dgs10 - dgs2, 4) if (dgs10 is not None and dgs2 is not None) else None

        def _score(code, v):
            return score_indicator(code, v) if v is not None else 0

        scores = {
            "CFNAI": _score("CFNAI", cfnai),
            "CPI": _score("CPI", cpi_yoy),
            "FEDFUNDS": _score("FEDFUNDS", fedfunds),
            "T10YIE": _score("T10YIE", t10yie),
            "VIXCLS": _score("VIXCLS", vix),
            "BAMLC0A4CBBB": _score("BAMLC0A4CBBB", bbb),
            "DFII10": _score("DFII10", dfii10),
            "slope": (1 if slope > 0 else (0 if slope > -0.5 else -1)) if slope is not None else 0,
        }
        regime, score = decide_regime(scores)
        confidence = compute_confidence(scores, score, present / len(vals))

        # 前向收益（未到期或数据不足记 None，不用最后价格硬凑 0 收益）
        fwd = {}
        for m in [1, 3, 6, 12]:
            fwd_date = add_months(me, m)
            fwd_price = sp_series.on_or_before(fwd_date, 7)
            if fwd_price and fwd_price > 0:
                fwd[m] = round(fwd_price / sp_price - 1, 6)
            else:
                fwd[m] = None

        snapshots.append({
            "date": me, "regime": regime, "label": LABELS.get(regime, regime),
            "confidence": confidence, "sp500_price": sp_price,
            "cfnai": cfnai, "cpi_yoy": cpi_yoy, "fedfunds": fedfunds,
            "dgs10": dgs10, "dgs2": dgs2, "t10yie": t10yie,
            "vix": vix, "bbb_spread": bbb, "dfii10": dfii10,
            "fwd_return_1m": fwd[1], "fwd_return_3m": fwd[3],
            "fwd_return_6m": fwd[6], "fwd_return_12m": fwd[12],
        })

    log.info(f"计算完成: {len(snapshots)} 个月度快照")
    if not snapshots:
        raise SyncError("regime_backtest: 未产出任何快照（价格/指标数据不足）")

    # 4. 写入 regime_snapshots
    _upsert_snapshots(snapshots)

    # 5. 汇总统计写入 regime_backtest_summaries
    _compute_and_upsert_summaries(snapshots, start_date, end_date)

    # 6. 按指数 × 体制写入 regime_index_summaries（多指数对比）
    _compute_and_upsert_index_summaries(snapshots, start_date, end_date)

    write_sync_log("regime_backtest", "success", len(snapshots), "", "regime_snapshots")


def _upsert_snapshots(snapshots: list):
    """写入体制快照"""
    if not snapshots:
        return
    save_table("regime_snapshots", snapshots, ["date"])
    log.info(f"写入 regime_snapshots: {len(snapshots)} 条")


def _compute_and_upsert_summaries(snapshots: list, start_date: str, end_date: str):
    """按体制汇总统计"""
    by_regime = defaultdict(list)
    for s in snapshots:
        by_regime[s["regime"]].append(s)

    summaries = []
    for regime, snaps in by_regime.items():
        n = len(snaps)
        if n == 0:
            continue

        def avg(field):
            vals = [s[field] for s in snaps if s[field] is not None]
            return round(sum(vals) / len(vals), 6) if vals else None

        def win_rate(field):
            vals = [s[field] for s in snaps if s[field] is not None]
            return round(sum(1 for v in vals if v > 0) / len(vals), 3) if vals else None

        summaries.append({
            "period_start": start_date, "period_end": end_date,
            "regime": regime, "label": LABELS.get(regime, regime),
            "count": n,
            "avg_confidence": round(avg("confidence") / 100, 3),
            "avg_return_1m": avg("fwd_return_1m"),
            "avg_return_3m": avg("fwd_return_3m"),
            "avg_return_6m": avg("fwd_return_6m"),
            "avg_return_12m": avg("fwd_return_12m"),
            "win_rate_1m": win_rate("fwd_return_1m"),
            "win_rate_3m": win_rate("fwd_return_3m"),
            "win_rate_6m": win_rate("fwd_return_6m"),
            "win_rate_12m": win_rate("fwd_return_12m"),
        })

    if not summaries:
        return
    save_table("regime_backtest_summaries", summaries, ["period_start", "period_end", "regime"])
    log.info(f"写入 regime_backtest_summaries: {len(summaries)} 条")


def _compute_and_upsert_index_summaries(snapshots: list, start_date: str, end_date: str):
    """按指数 × 体制累计前瞻收益（指数间可对比）"""
    for symbol, name_zh in INDEX_LIST:
        prices = load_index_prices(symbol, start_date)
        if not prices:
            log.warning(f"  指数 {symbol} 无价格数据，跳过指数回测")
            continue

        pseries = PriceSeries(prices)
        by_regime = defaultdict(list)
        for s in snapshots:
            me = s["date"]
            px = pseries.on_or_before(me, 7)
            if not px or px <= 0:
                continue
            fwd = {}
            for m in [1, 3, 6, 12]:
                fd = add_months(me, m)
                fp = pseries.on_or_before(fd, 7)
                fwd[m] = round(fp / px - 1, 6) if fp and fp > 0 else None
            item = {**s, "fwd": fwd}
            by_regime[s["regime"]].append(item)

        rows = []
        for regime, snaps in by_regime.items():
            n = len(snaps)
            if n == 0:
                continue

            def avg(key):
                vals = [x["fwd"][key] for x in snaps if x["fwd"][key] is not None]
                return round(sum(vals) / len(vals), 6) if vals else None

            def win_rate(key):
                vals = [x["fwd"][key] for x in snaps if x["fwd"][key] is not None]
                return round(sum(1 for v in vals if v > 0) / len(vals), 3) if vals else None

            rows.append({
                "period_start": start_date, "period_end": end_date,
                "index_symbol": symbol, "index_name_zh": name_zh,
                "regime": regime, "label": LABELS.get(regime, regime),
                "count": n,
                "avg_confidence": round(sum(x["confidence"] for x in snaps) / n / 100, 3),
                "avg_return_1m": avg(1), "avg_return_3m": avg(3),
                "avg_return_6m": avg(6), "avg_return_12m": avg(12),
                "win_rate_1m": win_rate(1), "win_rate_3m": win_rate(3),
                "win_rate_6m": win_rate(6), "win_rate_12m": win_rate(12),
            })

        if not rows:
            continue
        save_table("regime_index_summaries", rows, ["index_symbol", "period_start", "period_end", "regime"])
        log.info(f"  写入 regime_index_summaries [{symbol}]: {len(rows)} 条")


def main():
    sync_backtest()


if __name__ == "__main__":
    main()
