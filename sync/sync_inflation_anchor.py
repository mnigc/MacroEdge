#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：通胀预期锚定分析（API: /api/v1/analysis/inflation-anchor.json）"""
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_indicator_points,
    load_asset_points,
    load_gold_daily,
    write_sync_log,
    upsert_analysis_result,
)
from analysis import (
    mean,
    z_score,
    percentile_rank,
    select_non_overlapping,
    forward_return,
)


ENDPOINT = "analysis/inflation-anchor"
FED_TARGET = 2.0
HORIZON = 10 * 365
SP500_SYMBOL = "^GSPC"

log = _setup_logger("sync_inflation_anchor")


def _load_indicator(code, horizon=None):
    return load_indicator_points(code, limit=horizon)


def _load_sp500(horizon):
    return [
        {"date": p["date"], "value": p["close"]}
        for p in load_asset_points(SP500_SYMBOL, limit=horizon + 365)
    ]


def _load_gold():
    return load_gold_daily()


def _cpi_release_date(mk):
    """CPI 数据月 mk 的近似发布日：次月 15 日（BLS 通常在次月 10~15 日发布）。"""
    y, m = int(mk[:4]), int(mk[5:7])
    if m == 12:
        y, m = y + 1, 1
    else:
        m += 1
    return f"{y:04d}-{m:02d}-15"


def _fr(price_dates, price_map, base_date, days):
    r = forward_return(price_dates, price_map, base_date, days)
    return round(r, 2) if r is not None else None


def _calc_fwd(points, price_dates, price_map):
    ranges = [
        (float("-inf"), -0.5, "低于目标 0.5% 以上"),
        (-0.5, 0.5, "锚定区间 (±0.5%)"),
        (0.5, float("inf"), "高于目标 0.5% 以上"),
    ]
    horizon_days = (20, 60, 120, 240)

    def bucket_stats(pts, days):
        sampled = select_non_overlapping(pts, days)
        vals = [r for r in (_fr(price_dates, price_map, p["date"], days) for p in sampled) if r is not None]
        return vals

    baseline_vals = {d: bucket_stats(points, d) for d in horizon_days}
    baseline = {
        "avgReturn1m": round(mean(baseline_vals[20]), 2) if baseline_vals[20] else None,
        "avgReturn3m": round(mean(baseline_vals[60]), 2) if baseline_vals[60] else None,
        "avgReturn6m": round(mean(baseline_vals[120]), 2) if baseline_vals[120] else None,
        "avgReturn12m": round(mean(baseline_vals[240]), 2) if baseline_vals[240] else None,
        "winRate1m": round(sum(1 for v in baseline_vals[20] if v > 0) / len(baseline_vals[20]), 2) if baseline_vals[20] else None,
        "winRate3m": round(sum(1 for v in baseline_vals[60] if v > 0) / len(baseline_vals[60]), 2) if baseline_vals[60] else None,
        "winRate6m": round(sum(1 for v in baseline_vals[120] if v > 0) / len(baseline_vals[120]), 2) if baseline_vals[120] else None,
        "winRate12m": round(sum(1 for v in baseline_vals[240] if v > 0) / len(baseline_vals[240]), 2) if baseline_vals[240] else None,
        "sampleSize": len(select_non_overlapping(points, 20)),
    }

    results = []
    for lo, hi, label in ranges:
        in_range = [
            p for p in points
            if (p["value"] > lo if hi == float("inf") else lo <= p["value"] < hi)
        ]
        vals = {d: bucket_stats(in_range, d) for d in horizon_days}

        def avg(d):
            return round(mean(vals[d]), 2) if vals[d] else None

        def win(d):
            return round(sum(1 for v in vals[d] if v > 0) / len(vals[d]), 2) if vals[d] else None

        results.append({
            "devRange": label,
            "avgReturn1m": avg(20),
            "avgReturn3m": avg(60),
            "avgReturn6m": avg(120),
            "avgReturn12m": avg(240),
            "winRate1m": win(20),
            "winRate3m": win(60),
            "winRate6m": win(120),
            "winRate12m": win(240),
            "sampleSize": len(select_non_overlapping(in_range, 20)),
            "samples": {f"{h}m": len(vals[d]) for h, d in ((1, 20), (3, 60), (6, 120), (12, 240))},
        })
    return results, baseline


def sync():
    t5yie = _load_indicator("T5YIE", HORIZON)
    t10yie = _load_indicator("T10YIE", HORIZON)
    dfii5 = _load_indicator("DFII5", HORIZON)
    dfii10 = _load_indicator("DFII10", HORIZON)
    dfii20 = _load_indicator("DFII20", HORIZON)
    dfii30 = _load_indicator("DFII30", HORIZON)
    cpi_rows = _load_indicator("CPI")
    sp500 = _load_sp500(HORIZON)
    gold = _load_gold()

    t5y_map = {p["date"]: p["value"] for p in t5yie}
    t10y_map = {p["date"]: p["value"] for p in t10yie}
    dfii5_map = {p["date"]: p["value"] for p in dfii5}
    dfii10_map = {p["date"]: p["value"] for p in dfii10}
    dfii20_map = {p["date"]: p["value"] for p in dfii20}
    dfii30_map = {p["date"]: p["value"] for p in dfii30}

    t5y_dates = {p["date"] for p in t5yie}
    t10y_dates = {p["date"] for p in t10yie}
    dates = sorted(t5y_dates & t10y_dates)
    latest_date = dates[-1] if dates else None

    dev_points = []
    dev_arr = []
    for d in dates:
        be = t10y_map.get(d)
        if be is not None:
            dev = be - FED_TARGET
            dev_points.append({"date": d, "value": dev})
            dev_arr.append(dev)
    last_dev = dev_arr[-1] if dev_arr else None

    z_arr = [None] * len(dates)
    z_map = {}
    for i in range(252, len(dev_points)):
        z = z_score(dev_arr[i - 252:i], dev_arr[i])
        z_arr[i] = round(z, 2)
        z_map[dev_points[i]["date"]] = z

    z_score_val = round(z_score(dev_arr[-252:], last_dev), 2) if last_dev is not None and len(dev_arr) > 252 else None
    percentile_1y = (
        round(percentile_rank(dev_arr[-252:], last_dev), 1)
        if last_dev is not None and len(dev_arr) > 252 else None
    )
    percentile_5y = (
        round(percentile_rank(dev_arr[-1260:], last_dev), 1)
        if last_dev is not None and len(dev_arr) > 1260 else None
    )

    if last_dev is not None:
        abs_dev = abs(last_dev)
        if abs_dev < 0.3:
            anchor_status = "anchored"
            anchor_desc = "通胀预期锚定在联储2%目标附近"
        elif abs_dev < 0.8:
            anchor_status = "drifting"
            anchor_desc = "通胀预期偏离目标，但仍可控"
        else:
            anchor_status = "deanchored"
            anchor_desc = "通胀预期显著偏离目标"
    else:
        anchor_status = "unknown"
        anchor_desc = "数据不足，无法评估通胀预期锚定状态"

    def pair_diff(a_map, b_map):
        return [
            round(a_map[d] - b_map[d], 3) if a_map.get(d) is not None and b_map.get(d) is not None else None
            for d in dates
        ]

    slope_arr = pair_diff(t10y_map, t5y_map)
    fwd_arr = [
        round(2 * t10y_map[d] - t5y_map[d], 3) if t10y_map.get(d) is not None and t5y_map.get(d) is not None else None
        for d in dates
    ]
    cur_5y = t5y_map.get(latest_date)
    cur_10y = t10y_map.get(latest_date)
    slope_5y10y = round(cur_10y - cur_5y, 3) if cur_5y is not None and cur_10y is not None else None
    fwd_5y5y = round(2 * cur_10y - cur_5y, 3) if cur_5y is not None and cur_10y is not None else None

    ry_tenors = ["5Y", "10Y", "20Y", "30Y"]
    ry_rows = [dfii5, dfii10, dfii20, dfii30]
    ry_date_sets = [{p["date"] for p in r} for r in ry_rows]
    ry_dates = sorted(ry_date_sets[0] & ry_date_sets[1] & ry_date_sets[2] & ry_date_sets[3])
    ry_series_data = []
    for r in ry_rows:
        m = {p["date"]: p["value"] for p in r}
        ry_series_data.append([m.get(d) for d in ry_dates])
    ry_values = [s[-1] if s else None for s in ry_series_data] if ry_dates else [None] * 4
    ry_latest_date = ry_dates[-1] if ry_dates else None

    cpi_monthly = {}
    for r in cpi_rows:
        mk = r["date"][:7]
        cpi_monthly[mk] = float(r["value"])
    cpi_month_list = sorted(cpi_monthly)

    cpi_yoy_by_month = {}
    for mk in cpi_month_list:
        year = int(mk[:4]) - 1
        pmk = f"{year}{mk[4:]}"
        prev = cpi_monthly.get(pmk)
        now = cpi_monthly.get(mk)
        if prev is not None and now is not None and prev != 0:
            cpi_yoy_by_month[mk] = round((now / prev - 1) * 100, 2)

    # 按发布日而非数据月填充：t 月 CPI 只能从 t+1 月中旬起影响日频通胀缺口
    cpi_series = sorted(
        (_cpi_release_date(mk), yoy)
        for mk, yoy in cpi_yoy_by_month.items()
    )
    cpi_yoy_daily = {}
    last_yoy = None
    j = 0
    for d in dates:
        while j < len(cpi_series) and cpi_series[j][0] <= d:
            last_yoy = cpi_series[j][1]
            j += 1
        if last_yoy is not None:
            cpi_yoy_daily[d] = last_yoy

    cpi_yoy_arr = [cpi_yoy_daily.get(d) for d in dates]
    gap_arr = [
        round(t10y_map[d] - cpi_yoy_arr[i], 3)
        if t10y_map.get(d) is not None and cpi_yoy_arr[i] is not None else None
        for i, d in enumerate(dates)
    ]
    current_gap = gap_arr[-1] if gap_arr else None

    be10_arr = [t10y_map.get(d) for d in dates]

    def chg(lookback):
        i = len(be10_arr) - 1 - lookback
        if i < 0 or be10_arr[-1] is None or be10_arr[i] is None:
            return None
        return round(be10_arr[-1] - be10_arr[i], 3)

    momentum = {"chg1m": chg(21), "chg3m": chg(63), "chg1y": chg(252)}

    sp_dates = sorted(p["date"] for p in sp500)
    sp_map = {p["date"]: p["value"] for p in sp500}
    forward_returns, baseline = _calc_fwd(dev_points, sp_dates, sp_map)

    gold_dates = sorted(p["date"] for p in gold)
    gold_map = {p["date"]: p["value"] for p in gold}

    events = []
    run_start = -1
    peak_idx = -1
    peak_abs = float("-inf")

    def flush(end_idx):
        nonlocal run_start, peak_idx, peak_abs
        if run_start < 0:
            return
        if peak_idx >= 0:
            ev = dev_points[peak_idx]
            events.append({
                "date": ev["date"],
                "peakDeviation": round(ev["value"], 2),
                "z": round(z_map[ev["date"]], 2) if ev["date"] in z_map else None,
                "ret3m": _fr(sp_dates, sp_map, ev["date"], 60),
                "ret6m": _fr(sp_dates, sp_map, ev["date"], 120),
                "ret12m": _fr(sp_dates, sp_map, ev["date"], 240),
                "goldRet3m": _fr(gold_dates, gold_map, ev["date"], 60),
                "goldRet6m": _fr(gold_dates, gold_map, ev["date"], 120),
                "goldRet12m": _fr(gold_dates, gold_map, ev["date"], 240),
            })
        run_start = -1
        peak_idx = -1
        peak_abs = float("-inf")

    for i, p in enumerate(dev_points):
        av = abs(p["value"])
        if av >= 0.8:
            if run_start < 0:
                run_start = i
            if av > peak_abs:
                peak_abs = av
                peak_idx = i
        else:
            flush(i)
    flush(len(dev_points))
    recent_events = events[-6:]

    direction = "neutral"
    strength = "weak"
    evidence = []

    if last_dev is not None:
        if last_dev > 0.5:
            direction = "hawkish"
            evidence.append(f"10Y通胀预期高于联储目标 {last_dev:.2f}%")
        elif last_dev < -0.5:
            direction = "dovish"
            evidence.append(f"10Y通胀预期低于联储目标 {abs(last_dev):.2f}%")
        else:
            evidence.append(f"10Y通胀预期接近联储目标（{cur_10y:.2f}%）" if cur_10y is not None else "10Y通胀预期接近联储目标")

    abs_dev = abs(last_dev) if last_dev is not None else 0.0
    if abs_dev >= 0.8:
        strength = "strong"
    elif abs_dev >= 0.5:
        strength = "moderate"
    else:
        strength = "weak"
    # 置信度由偏离幅度与 z-score 共同推导，不再按状态写死
    confidence = round(max(
        35, min(85, 40 + min(1.0, abs_dev / 0.8) * 35 + (10 if z_score_val is not None and abs(z_score_val) >= 1 else 0))
    )) if last_dev is not None else 30

    if z_score_val is not None:
        p1y = f"{percentile_1y:.0f}%" if percentile_1y is not None else "--"
        evidence.append(f"10Y 偏差滚动 Z-Score {z_score_val:.2f}（1 年分位 {p1y}）")
        if abs(z_score_val) >= 2:
            evidence.append("Z-Score 偏离超过 2σ，偏差脱离常态分布区间")
        elif abs(z_score_val) >= 1:
            evidence.append("Z-Score 偏离超过 1σ，偏差接近常态区间边缘")

    if fwd_5y5y is not None:
        evidence.append(f"5Y5Y 远期通胀预期近似 {fwd_5y5y:.2f}%（2×10Y−5Y 换算）")
    if slope_5y10y is not None:
        sign = "+" if slope_5y10y >= 0 else ""
        direction_desc = "更高" if slope_5y10y >= 0 else "更低"
        evidence.append(f"5Y-10Y 期限斜率 {sign}{slope_5y10y:.2f}%（长端预期{direction_desc}）")
    if current_gap is not None:
        if current_gap >= 0:
            evidence.append(f"10Y 预期高于已实现 CPI YoY {current_gap:.2f}%（通胀预期溢价）")
        else:
            evidence.append(f"10Y 预期低于已实现 CPI YoY {abs(current_gap):.2f}%（已实现通胀高于市场定价）")
    if momentum["chg1m"] is not None:
        sign = "+" if momentum["chg1m"] >= 0 else ""
        evidence.append(f"10Y 盈亏平衡近 1 月变动 {sign}{momentum['chg1m']:.2f}%")
    if recent_events:
        evidence.append(
            f"近 10 年出现 {len(events)} 次脱锚事件（|偏差|≥0.8%，最近峰值 {recent_events[-1]['peakDeviation']:.2f}%）"
        )

    data = {
        "breakevenHistory": {
            "dates": dates,
            "series": [
                {"name": "5Y", "tenor": "5Y", "data": [t5y_map.get(d) for d in dates]},
                {"name": "10Y", "tenor": "10Y", "data": [t10y_map.get(d) for d in dates]},
            ],
        },
        "anchorDeviation": {
            "currentDeviation10y": round(last_dev, 3) if last_dev is not None else None,
            "zScore": round(z_score_val, 2) if z_score_val is not None else None,
            "percentile1y": round(percentile_1y, 1) if percentile_1y is not None else None,
            "percentile5y": round(percentile_5y, 1) if percentile_5y is not None else None,
            "anchorStatus": anchor_status,
            "anchorDesc": anchor_desc,
        },
        "termStructure": {"slope5y10y": slope_5y10y, "fwd5y5y": fwd_5y5y},
        "termHistory": {
            "dates": dates,
            "series": [
                {"name": "5Y-10Y 斜率", "data": slope_arr},
                {"name": "5Y5Y 远期", "data": fwd_arr},
            ],
        },
        "realYieldCurve": {"tenors": ry_tenors, "values": ry_values},
        "realYieldHistory": {
            "dates": ry_dates,
            "series": [
                {"name": f"{tn} 实际利率", "data": ry_series_data[i]}
                for i, tn in enumerate(ry_tenors)
            ],
        },
        "zScoreHistory": {"dates": dates, "data": z_arr},
        "inflationGap": {
            "dates": dates,
            "breakeven10y": be10_arr,
            "cpiYoy": cpi_yoy_arr,
            "gap": gap_arr,
            "currentGap": current_gap,
        },
        "momentum": momentum,
        "forwardReturns": forward_returns,
        "forwardReturnsBaseline": baseline,
        "deAnchoringEvents": recent_events,
        "currentSnapshot": {
            "breakeven5y": cur_5y,
            "breakeven10y": cur_10y,
            "realYield5y": dfii5_map.get(ry_latest_date) if ry_latest_date else None,
            "realYield10y": dfii10_map.get(ry_latest_date) if ry_latest_date else None,
            "realYield20y": dfii20_map.get(ry_latest_date) if ry_latest_date else None,
            "realYield30y": dfii30_map.get(ry_latest_date) if ry_latest_date else None,
            "fedTargetPct": FED_TARGET,
        },
        "methodology": {
            "cpiLag": "CPI 同比按次月 15 日发布日填充，t 月数据只影响 t+1 月中旬之后的通胀缺口",
            "fwd5y5y": "2×10Y−5Y 为 5Y5Y 远期通胀预期的近似换算，非精确拆分",
            "forwardReturns": "按持有期非重叠抽样并给出无条件基线；空桶输出 null",
        },
        "signal": {"direction": direction, "strength": strength, "confidence": confidence, "evidence": evidence},
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    valid_from = latest_date or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_inflation_anchor", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 通胀预期锚定分析")
    sync()


if __name__ == "__main__":
    main()
