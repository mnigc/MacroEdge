#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：收益率曲线×宏观体制（API: /api/v1/analysis/yield-curve-regime.json）"""
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_indicator_points,
    load_asset_points,
    load_regime_points,
    write_sync_log,
    upsert_analysis_result,
)
from analysis import (
    mean,
    z_score,
    percentile_rank,
    select_non_overlapping,
    forward_return,
    price_on_or_before,
)


ENDPOINT = "analysis/yield-curve-regime"
HORIZON = 6 * 365   # 覆盖 5 年交易日的分位窗口（约 1260 个交易日）
SP500_SYMBOL = "^GSPC"
FORWARD_DAYS = (20, 60, 120, 240)

# 前瞻收益回测的指数池：(symbol, 中文名)。与 sync_indexes.py / regime 回测对齐。
INDEXES = [
    ("^GSPC", "标普500指数"),
    ("^IXIC", "纳斯达克综合指数"),
    ("^DJI", "道琼斯工业平均"),
    ("^RUT", "罗素2000"),
]

# 曲线形态 → (direction, strength)。confidence 由 _signal_confidence 依据条件推导。
SIGNAL_MAP = {
    "strong_warning": ("bearish", "strong"),
    "warning": ("bearish", "moderate"),
    "strong_buy": ("bullish", "strong"),
    "buy": ("bullish", "moderate"),
    "neutral": ("neutral", "weak"),
}

log = _setup_logger("sync_yield_curve")


def _load_indicator(code, horizon):
    return load_indicator_points(code, limit=horizon)


def _load_index(symbol, horizon):
    return [
        {"date": p["date"], "value": p["close"]}
        for p in load_asset_points(symbol, limit=horizon + 365)
    ]


def _load_regime(horizon):
    return load_regime_points(limit=horizon)


def _shape_of(spread):
    if spread > 0.5:
        return "steep"
    if spread > 0.1:
        return "normal"
    if spread > -0.1:
        return "flat"
    return "inverted"


def _detect_transitions(dates, regimes):
    out = []
    for i in range(1, len(dates)):
        if regimes[i] != regimes[i - 1]:
            out.append({
                "fromRegime": regimes[i - 1],
                "toRegime": regimes[i],
                "date": dates[i],
            })
    return out


def _inversion_periods(spread_history):
    """spread10y2y < 0 的连续区间。遇到 None 或值 >=0 即结束一段。
    返回 [{"start": "YYYY-MM-DD", "end": "YYYY-MM-DD"}]。"""
    periods = []
    start = None
    end = None
    for p in spread_history:
        v = p["spread10y2y"]
        if v is not None and v < 0:
            if start is None:
                start = p["date"]
            end = p["date"]
        else:
            if start is not None:
                periods.append({"start": start, "end": end})
                start = None
    if start is not None:
        periods.append({"start": start, "end": end})
    return periods


def _bucket_stats(points, price_dates, price_map, days):
    sampled = select_non_overlapping(points, days)
    vals = []
    for p in sampled:
        r = forward_return(price_dates, price_map, p["date"], days)
        if r is not None:
            vals.append(r)
    return vals


def _calc_forward(spread_history, price_history):
    """返回 (buckets, baseline)。按持有期非重叠抽样，空桶统计量为 null。"""
    ranges = [
        (float("-inf"), -0.2, "倒挂 (< -0.2%)"),
        (-0.2, 0.2, "平坦 (-0.2% ~ 0.2%)"),
        (0.2, 0.5, "正常 (0.2% ~ 0.5%)"),
        (0.5, float("inf"), "陡峭 (> 0.5%)"),
    ]
    price_dates = sorted(p["date"] for p in price_history)
    price_map = {p["date"]: p["value"] for p in price_history}
    all_points = [p for p in spread_history if p["spread10y2y"] is not None]

    def pack(points, label=None):
        vals = {d: _bucket_stats(points, price_dates, price_map, d) for d in FORWARD_DAYS}

        def avg(d):
            return round(mean(vals[d]), 2) if vals[d] else None

        def win(d):
            return round(sum(1 for v in vals[d] if v > 0) / len(vals[d]), 2) if vals[d] else None

        row = {
            "avgReturn1m": avg(20),
            "avgReturn3m": avg(60),
            "avgReturn6m": avg(120),
            "avgReturn12m": avg(240),
            "winRate1m": win(20),
            "winRate3m": win(60),
            "winRate6m": win(120),
            "winRate12m": win(240),
            "sampleSize": len(select_non_overlapping(points, 20)),
            "samples": {
                "1m": len(vals[20]), "3m": len(vals[60]),
                "6m": len(vals[120]), "12m": len(vals[240]),
            },
        }
        if label is not None:
            row = {"spreadRange": label, **row}
        return row

    baseline = pack(all_points)
    out = []
    for lo, hi, label in ranges:
        points = [
            p for p in all_points
            if (p["spread10y2y"] > lo if hi == float("inf") else lo <= p["spread10y2y"] < hi)
        ]
        out.append(pack(points, label))
    return out, baseline


def _signal_confidence(signal, inversion_months, latest_spread, percentile_1y):
    """置信度由信号触发条件的强度推导（不再写死常量）。"""
    base = {
        "strong_warning": 70, "warning": 55,
        "strong_buy": 65, "buy": 55, "neutral": 40,
    }.get(signal, 40)
    if signal == "strong_warning":
        base += min(15, max(0.0, inversion_months - 6) * 1.5)
    elif signal == "warning":
        base += min(10, max(0.0, inversion_months - 3) * 2)
    elif signal == "strong_buy" and percentile_1y is not None:
        base += min(15, max(0.0, percentile_1y - 80) * 0.75)
    elif signal == "buy" and latest_spread is not None:
        base += min(10, max(0.0, latest_spread - 0.5) * 10)
    return round(max(35, min(90, base)))


def _build_signal(signal, signal_desc, latest_spread, inversion_months,
                  percentile_1y, percentile_5y, forward_returns):
    """构造供信号板聚合的顶层 signal。"""
    direction, strength = SIGNAL_MAP.get(signal, ("neutral", "weak"))
    confidence = _signal_confidence(signal, inversion_months, latest_spread, percentile_1y)

    evidence = [signal_desc]
    if latest_spread is not None:
        evidence.append(f"10Y-2Y 利差 {latest_spread:.2f}%")
    if inversion_months:
        evidence.append(f"倒挂已持续约 {inversion_months:g} 个月")
    if percentile_1y is not None:
        evidence.append(f"利差处于 1 年 {percentile_1y:.0f}% 分位")
    if percentile_5y is not None:
        evidence.append(f"利差处于 5 年 {percentile_5y:.0f}% 分位")

    for prefix in ("倒挂", "陡峭"):
        bucket = next(
            (b for b in forward_returns
             if b["spreadRange"].startswith(prefix) and b["sampleSize"] > 0 and b["avgReturn3m"] is not None),
            None,
        )
        if bucket:
            evidence.append(
                f"曲线{prefix}时 S&P500 未来 3M 均值 {bucket['avgReturn3m']:.2f}%"
                f"（{bucket['samples']['3m']} 个非重叠样本）"
            )

    return {
        "id": "yield-curve-regime",
        "module": "yield-curve",
        "title": "收益率曲线 × 宏观体制",
        "direction": direction,
        "strength": strength,
        "confidence": confidence,
        "evidence": evidence,
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }


def sync():
    spread_series = _load_indicator("T10Y2Y", HORIZON)
    dgs2 = _load_indicator("DGS2", HORIZON)
    dgs10 = _load_indicator("DGS10", HORIZON)
    dgs3m = _load_indicator("DGS3MO", HORIZON)
    dgs30 = _load_indicator("DGS30", HORIZON)
    regime_snaps = _load_regime(HORIZON)

    dgs2_map = {p["date"]: p["value"] for p in dgs2}
    dgs10_map = {p["date"]: p["value"] for p in dgs10}
    dgs3m_map = {p["date"]: p["value"] for p in dgs3m}
    dgs30_map = {p["date"]: p["value"] for p in dgs30}

    spread_history = []
    for p in spread_series:
        d = p["date"]
        s10 = dgs10_map.get(d)
        s3 = dgs3m_map.get(d)
        spread_history.append({
            "date": d,
            "spread10y2y": p["value"],
            "spread10y3m": round(s10 - s3, 3) if s10 is not None and s3 is not None else None,
            "shape": _shape_of(p["value"]),
        })

    dates = sorted({
        *[p["date"] for p in spread_series],
        *[p["date"] for p in dgs2],
        *[p["date"] for p in dgs10],
        *[p["date"] for p in dgs3m],
        *[p["date"] for p in dgs30],
    })

    curve_history = {
        "dates": dates,
        "tenors": [
            {"name": "3M", "data": [dgs3m_map.get(d) for d in dates]},
            {"name": "2Y", "data": [dgs2_map.get(d) for d in dates]},
            {"name": "10Y", "data": [dgs10_map.get(d) for d in dates]},
            {"name": "30Y", "data": [dgs30_map.get(d) for d in dates]},
        ],
    }

    spread_dates = sorted(s["date"] for s in spread_history)
    spread_time_map = {
        s["date"]: s["spread10y2y"] for s in spread_history if s["spread10y2y"] is not None
    }

    regime_transitions = _detect_transitions(
        [r["date"] for r in regime_snaps],
        [r["regime"] for r in regime_snaps],
    )
    for t in regime_transitions:
        t["spreadAtTransition"] = price_on_or_before(spread_dates, spread_time_map, t["date"])

    spread_values = [s["spread10y2y"] for s in spread_history if s["spread10y2y"] is not None]
    latest_spread = spread_values[-1] if spread_values else None
    latest_spread_date = spread_series[-1]["date"] if spread_series else None
    spread_1y = spread_values[-252:]
    spread_5y = spread_values[-1260:]

    percentile_1y = round(percentile_rank(spread_1y, latest_spread), 1) if latest_spread is not None and len(spread_1y) >= 60 else None
    percentile_5y = round(percentile_rank(spread_5y, latest_spread), 1) if latest_spread is not None and len(spread_5y) >= 60 else None
    z_score_val = round(z_score(spread_values[-252:], latest_spread), 2) if latest_spread is not None and len(spread_values) > 60 else None

    # 10Y-3M 利差：取最新交易日（无则退到 10Y/3M 共同最新日）
    common_10y3m = sorted({p["date"] for p in dgs10} & {p["date"] for p in dgs3m})
    spread10y3m = None
    for d in ([latest_spread_date] if latest_spread_date else []) + list(reversed(common_10y3m)):
        if d in dgs10_map and d in dgs3m_map:
            spread10y3m = round(dgs10_map[d] - dgs3m_map[d], 3)
            break

    # 倒挂持续月数：按日历月差计算，不再用交易日/21 近似
    inversion_months = 0.0
    if spread_history and latest_spread is not None and latest_spread < 0:
        start_date = None
        for s in reversed(spread_history):
            if s["spread10y2y"] is not None and s["spread10y2y"] < 0:
                start_date = s["date"]
            else:
                break
        if start_date:
            d1 = datetime.strptime(start_date, "%Y-%m-%d")
            d2 = datetime.strptime(latest_spread_date, "%Y-%m-%d")
            inversion_months = round(max(0.0, (d2 - d1).days / 30.44), 1)

    if inversion_months >= 6 and latest_spread is not None and latest_spread < -0.3:
        signal = "strong_warning"
        signal_desc = "深度倒挂超过6个月，历史上高度预示衰退"
    elif inversion_months >= 3:
        signal = "warning"
        signal_desc = "倒挂持续3个月以上，需要关注衰退风险"
    elif latest_spread is not None and latest_spread > 1.0 and percentile_1y is not None and percentile_1y > 80:
        signal = "strong_buy"
        signal_desc = "曲线陡峭且处于高位，经济复苏信号强劲"
    elif latest_spread is not None and latest_spread > 0.5:
        signal = "buy"
        signal_desc = "曲线正常陡峭，经济扩张环境"
    else:
        signal = "neutral"
        signal_desc = "曲线形态中性"

    forward_returns_by_index = []
    sp_baseline = None
    sp_buckets = None
    for sym, name in INDEXES:
        buckets, baseline = _calc_forward(spread_history, _load_index(sym, HORIZON))
        forward_returns_by_index.append({
            "symbol": sym,
            "nameZh": name,
            "buckets": buckets,
            "baseline": baseline,
        })
        if sym == SP500_SYMBOL:
            sp_buckets = buckets
            sp_baseline = baseline

    forward_returns = sp_buckets if sp_buckets is not None else forward_returns_by_index[0]["buckets"]
    if sp_baseline is None:
        sp_baseline = forward_returns_by_index[0].get("baseline")
    inversion_periods = _inversion_periods(spread_history)

    data = {
        "curveHistory": curve_history,
        "spreadHistory": spread_history,
        "regimeTransitions": regime_transitions,
        "forwardReturns": forward_returns,
        "forwardReturnsBaseline": sp_baseline,
        "forwardReturnsByIndex": forward_returns_by_index,
        "inversionPeriods": inversion_periods,
        "signal": _build_signal(
            signal, signal_desc, latest_spread, inversion_months,
            percentile_1y, percentile_5y, forward_returns,
        ),
        "currentSpread": {
            "spread10y2y": latest_spread,
            "spread10y3m": spread10y3m,
            "percentile1y": percentile_1y,
            "percentile5y": percentile_5y,
            "zScore": z_score_val,
            "inversionMonths": inversion_months,
            "signal": signal,
            "signalDesc": signal_desc,
        },
        "methodology": {
            "inversionMonths": "按当前连续倒挂区间的首日与最新交易日的日历月差计算",
            "forwardReturns": "按持有期非重叠抽样并给出无条件基线；空桶输出 null",
            "confidence": "由信号触发条件强度推导（倒挂月数 / 陡峭度 / 1Y 分位），35~90",
        },
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    valid_from = spread_series[-1]["date"] if spread_series else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_yield_curve", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 收益率曲线×宏观体制")
    sync()


if __name__ == "__main__":
    main()
