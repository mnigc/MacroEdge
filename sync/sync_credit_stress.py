#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：信用-利率交叉压力（API: /api/v1/analysis/credit-stress.json）"""
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_indicator_points,
    load_asset_points,
    write_sync_log,
    upsert_analysis_result,
)
from analysis import (
    mean,
    z_score,
    percentile_rank,
    quantile,
    rolling_corr,
    select_non_overlapping,
    forward_return,
)


ENDPOINT = "analysis/credit-stress"
HORIZON = 10 * 365
SP500_SYMBOL = "^GSPC"
FORWARD_DAYS = (20, 60, 120, 240)

# 压力打分参数（0~1）：线性映射后截断
CREDIT_STRESS_RANGE = (1.0, 3.0)   # BBB 利差 1% → 0，3% → 1
RATE_STRESS_RANGE = (-1.0, 1.0)    # 10Y-2Y 倒挂 1% → 1，陡峭 1% → 0

log = _setup_logger("sync_credit_stress")


def _r(v, digits=2):
    return round(v, digits) if v is not None else None


def _clamp01(x):
    return max(0.0, min(1.0, x))


def _calc_stats(vals):
    if not vals:
        return {"avg": None, "winRate": None, "n": 0}
    return {
        "avg": mean(vals),
        "winRate": sum(1 for v in vals if v > 0) / len(vals),
        "n": len(vals),
    }


def _bucket_returns(points, price_dates, price_map, days):
    """按非重叠抽样计算给定持有期的前瞻收益（%）。"""
    sampled = select_non_overlapping(points, days)
    vals = []
    for p in sampled:
        r = forward_return(price_dates, price_map, p["date"], days)
        if r is not None:
            vals.append(r)
    return _calc_stats(vals)


def _calculate_forward_returns(points, price_dates, price_map):
    ranges = [
        (float("-inf"), 1.2, "利差 < 1.2%"),
        (1.2, 1.8, "1.2% ~ 1.8%"),
        (1.8, float("inf"), "利差 > 1.8%"),
    ]
    baseline = {
        f"avgReturn{h}": _r(_bucket_returns(points, price_dates, price_map, h)["avg"])
        for h in (20, 60, 120, 240)
    }
    # 统一键名，方便前端/文档直接引用
    baseline = {
        "avgReturn1m": baseline["avgReturn20"],
        "avgReturn3m": baseline["avgReturn60"],
        "avgReturn6m": baseline["avgReturn120"],
        "avgReturn12m": baseline["avgReturn240"],
        "sampleSize": len(select_non_overlapping(points, 20)),
    }

    results = []
    for lo, hi, label in ranges:
        in_range = [
            p for p in points
            if (p["value"] > lo if hi == float("inf") else lo <= p["value"] < hi)
        ]
        per = {days: _bucket_returns(in_range, price_dates, price_map, days) for days in FORWARD_DAYS}
        results.append({
            "spreadRange": label,
            "avgReturn1m": _r(per[20]["avg"]),
            "avgReturn3m": _r(per[60]["avg"]),
            "avgReturn6m": _r(per[120]["avg"]),
            "avgReturn12m": _r(per[240]["avg"]),
            "winRate1m": _r(per[20]["winRate"]),
            "winRate3m": _r(per[60]["winRate"]),
            "winRate6m": _r(per[120]["winRate"]),
            "winRate12m": _r(per[240]["winRate"]),
            "sampleSize": len(select_non_overlapping(in_range, 20)),
            "samples": {
                "1m": per[20]["n"], "3m": per[60]["n"],
                "6m": per[120]["n"], "12m": per[240]["n"],
            },
        })
    return results, baseline


def _load_points(code, limit):
    return load_indicator_points(code, limit=limit)


def sync():
    bbb = _load_points("BAMLC0A4CBBB", HORIZON)
    hy = _load_points("BAMLH0A0HYM2", HORIZON)
    aaa = _load_points("BAMLC0A1CAAA", HORIZON)
    t10y = _load_points("DGS10", HORIZON)
    t2y = _load_points("DGS2", HORIZON)
    sp500 = [
        {"date": p["date"], "value": p["close"]}
        for p in load_asset_points(SP500_SYMBOL, limit=HORIZON + 365)
    ]

    bbb_map = {p["date"]: p["value"] for p in bbb}
    hy_map = {p["date"]: p["value"] for p in hy}
    aaa_map = {p["date"]: p["value"] for p in aaa}
    t10y_map = {p["date"]: p["value"] for p in t10y}
    t2y_map = {p["date"]: p["value"] for p in t2y}

    bbb_dates = {p["date"] for p in bbb}
    hy_dates = {p["date"] for p in hy}
    t10y_dates = {p["date"] for p in t10y}
    all_dates = sorted(bbb_dates & hy_dates & t10y_dates)
    if len(all_dates) < 2:
        raise RuntimeError("信用利差数据不足")

    latest_date = all_dates[-1]

    spread_series = []
    hy_series = []
    wedge_series = []
    t10y_series = []
    credit_spreads = []
    for d in all_dates:
        s = bbb_map.get(d)
        h = hy_map.get(d)
        t = t10y_map.get(d)
        spread_series.append(s)
        hy_series.append(h)
        t10y_series.append(t)
        wedge_series.append(round(h - s, 3) if s is not None and h is not None else None)
        if s is not None:
            credit_spreads.append(s)

    current_bbb = bbb_map.get(latest_date)
    current_hy = hy_map.get(latest_date)
    current_aaa = aaa_map.get(latest_date)
    wedge = round(current_hy - current_bbb, 3) if current_bbb is not None and current_hy is not None else None
    spread_z = round(z_score(credit_spreads[-252:], current_bbb), 2) if current_bbb is not None and len(credit_spreads) >= 252 else None

    # 分位窗口按实际可用历史动态标注，避免「5 年分位」实际只有 3 年数据
    hist_years = (
        round(
            (datetime.strptime(latest_date, "%Y-%m-%d")
             - datetime.strptime(all_dates[0], "%Y-%m-%d")).days / 365.25,
            1,
        )
        if len(all_dates) >= 2 else 0
    )
    pct_window = credit_spreads[-1260:]
    pct_window_label = "5 年" if len(credit_spreads) >= 1260 else f"近 {max(1, round(len(pct_window) / 252))} 年"
    percentile_5y = (
        round(percentile_rank(pct_window, current_bbb), 1)
        if current_bbb is not None and len(pct_window) >= 60 else None
    )

    sorted_spreads = sorted(credit_spreads)
    median_spread = round(quantile(sorted_spreads, 0.5), 3) if sorted_spreads else None
    p90_spread = round(quantile(sorted_spreads, 0.9), 3) if sorted_spreads else None

    c_lo, c_hi = CREDIT_STRESS_RANGE
    r_lo, r_hi = RATE_STRESS_RANGE
    credit_stress = (
        round(_clamp01((current_bbb - c_lo) / (c_hi - c_lo)), 3)
        if current_bbb is not None else None
    )
    t10y_v = t10y_map.get(latest_date)
    t2y_v = t2y_map.get(latest_date)
    spread10y2y = t10y_v - t2y_v if t10y_v is not None and t2y_v is not None else None
    rate_stress = (
        round(_clamp01((r_hi - spread10y2y) / (r_hi - r_lo)), 3)
        if spread10y2y is not None else None
    )
    combined_index = (
        round((credit_stress + rate_stress) / 2, 3)
        if credit_stress is not None and rate_stress is not None else None
    )

    if combined_index is not None:
        if combined_index > 0.7:
            status = "high_stress"
            status_desc = "信用-利率复合压力达到警戒水平"
        elif combined_index > 0.4:
            status = "elevated"
            status_desc = "复合压力偏高，需持续关注"
        else:
            status = "normal"
            status_desc = "信用与利率环境相对平稳"
    else:
        status = "unknown"
        status_desc = "数据不足，无法评估复合压力"

    bbb_points = [{"date": d, "value": bbb_map.get(d)} for d in all_dates]
    t10y_points = [{"date": d, "value": t10y_map.get(d)} for d in all_dates]

    def diff_series(pts):
        out = []
        for i, p in enumerate(pts):
            v = float("nan")
            if i > 0:
                pv = pts[i - 1]["value"]
                if (
                    p["value"] is not None and pv is not None
                    and isinstance(p["value"], (int, float))
                    and isinstance(pv, (int, float))
                ):
                    v = p["value"] - pv
            out.append({"date": p["date"], "value": v})
        return out

    bbb_diff = diff_series(bbb_points)
    t10y_diff = diff_series(t10y_points)
    rc120 = rolling_corr(bbb_diff, t10y_diff, 120)
    corr_val = rc120[-1]["value"] if rc120 else None

    def rolling_aligned(win):
        rc = rolling_corr(bbb_diff, t10y_diff, win)
        rc_map = {p["date"]: p["value"] for p in rc}
        return [rc_map.get(d) for d in all_dates]

    corr_history = {
        "dates": all_dates,
        "series": [
            {"name": f"{win}日", "data": rolling_aligned(win)}
            for win in (60, 120)
        ],
    }

    price_dates = sorted(p["date"] for p in sp500)
    price_map = {p["date"]: p["value"] for p in sp500}

    raw_points = [
        {"date": all_dates[i], "value": spread_series[i]}
        for i in range(len(all_dates)) if spread_series[i] is not None
    ]

    stress_events = []
    if p90_spread is not None:
        run_start = -1
        peak_idx = -1
        peak_val = float("-inf")

        def flush(end_idx):
            nonlocal run_start, peak_idx, peak_val
            if run_start < 0:
                return
            if peak_idx >= 0:
                ev_date = raw_points[peak_idx]["date"]
                rets = [
                    forward_return(price_dates, price_map, ev_date, days)
                    for days in (60, 120, 240)
                ]
                stress_events.append({
                    "date": ev_date,
                    "peakSpread": round(peak_val, 3),
                    "ret3m": _r(rets[0]),
                    "ret6m": _r(rets[1]),
                    "ret12m": _r(rets[2]),
                })
            run_start = -1
            peak_idx = -1
            peak_val = float("-inf")

        for i, p in enumerate(raw_points):
            if p["value"] >= p90_spread:
                if run_start < 0:
                    run_start = i
                if p["value"] > peak_val:
                    peak_val = p["value"]
                    peak_idx = i
            else:
                flush(i)
        flush(len(raw_points))

    recent_events = stress_events[-6:]

    evidence = []
    if current_bbb is not None:
        evidence.append(f"BBB信用利差当前 {current_bbb:.2f}%")
    if current_hy is not None:
        evidence.append(f"HY OAS当前 {current_hy:.2f}%")
    if wedge is not None:
        evidence.append(f"BBB-HY溢价（信用溢价）{wedge:.2f}%")
    if percentile_5y is not None:
        evidence.append(f"BBB利差处于{pct_window_label}约 {percentile_5y:.0f}% 分位")
    if corr_val is not None and corr_val < -0.3:
        evidence.append(f"信用利差与利率变化负相关 {corr_val:.2f}")
    if spread10y2y is not None and spread10y2y < 0:
        evidence.append(f"收益率曲线倒挂 {spread10y2y:.2f}%")
    if stress_events:
        last_ev = stress_events[-1]
        evidence.append(
            f"近 {hist_years:g} 年曾 {len(stress_events)} 次进入高压力区间（≥P90），"
            f"最近一次 {last_ev['date']} 峰值利差 {last_ev['peakSpread']:.2f}%"
        )

    forward_returns, baseline = _calculate_forward_returns(raw_points, price_dates, price_map)

    # 置信度：复合压力离中性中枢（0.5）越远，判断越明确；无数据时最低
    confidence = (
        round(50 + min(1.0, abs(combined_index - 0.5) / 0.5) * 40)
        if combined_index is not None else 30
    )
    if combined_index is not None and combined_index > 0.7:
        strength = "strong"
    elif combined_index is not None and combined_index > 0.5:
        strength = "moderate"
    else:
        strength = "weak"

    data = {
        "spreadHistory": {
            "dates": all_dates,
            "series": [
                {"name": "BBB信用利差", "data": spread_series},
                {"name": "HY OAS", "data": hy_series},
                {"name": "BBB-HY溢价", "data": wedge_series},
            ],
        },
        "corrHistory": corr_history,
        "combinedStress": {
            "creditStress": credit_stress,
            "rateStress": rate_stress,
            "combinedIndex": combined_index,
            "status": status,
            "statusDesc": status_desc,
        },
        "currentSpread": {
            "bbbSpread": current_bbb,
            "hyOas": current_hy,
            "aaaSpread": current_aaa,
            "wedge": wedge,
            "spreadZScore": spread_z,
            "percentile5y": percentile_5y,
            "percentileWindow": pct_window_label,
        },
        "forwardReturns": forward_returns,
        "forwardReturnsBaseline": baseline,
        "stressEvents": recent_events,
        "thresholds": {
            "median": median_spread,
            "p90": p90_spread,
        },
        "rateCreditCorr": round(corr_val, 3) if corr_val is not None else None,
        "methodology": {
            "creditStress": f"BBB 利差线性映射：{c_lo:g}%→0，{c_hi:g}%→1，截断到 [0,1]",
            "rateStress": f"10Y-2Y 利差线性映射：{r_hi:g}%→0，{r_lo:g}%→1，截断到 [0,1]",
            "combinedIndex": "creditStress 与 rateStress 等权平均",
            "forwardReturns": "按持有期做非重叠抽样（相邻样本间隔 ≥ 持有期），并给出无条件基线；空桶输出 null",
            "percentileWindow": pct_window_label,
        },
        "signal": {
            "direction": "risk_off" if combined_index is not None and combined_index > 0.5 else "neutral",
            "strength": strength,
            "confidence": confidence,
            "evidence": evidence,
        },
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    valid_from = latest_date
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_credit_stress", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 信用-利率交叉压力")
    sync()


if __name__ == "__main__":
    main()
