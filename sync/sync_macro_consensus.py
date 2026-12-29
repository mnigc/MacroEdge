#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：宏观信号一致性评分（API: /api/v1/analysis/macro-consensus.json）"""
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_indicator_points,
    write_sync_log,
    upsert_analysis_result,
    SyncError,
)
from analysis import mean, z_score


ENDPOINT = "analysis/macro-consensus"
HORIZON = 365

INDICATORS = [
    ("FED_BALANCE_SHEET", "GLOBAL"),
    ("VIXCLS", "US"),
    ("DGS10", "US"),
    ("DGS2", "US"),
    ("T10YIE", "US"),
    ("BAMLC0A4CBBB", "US"),
    ("BAMLH0A0HYM2", "US"),
]

# 各信号 z 对综合分的作用方向：VIX / 信用利差 / 通胀预期走高均为负向
# （通胀预期上行 → 联储更可能偏紧，与联储反应函数一致）
SIGNAL_SIGNS = {"liquidity": 1, "vix": -1, "spread": 1, "inflation": -1, "credit": -1}

log = _setup_logger("sync_macro_consensus")


def _load_series(codes_regions, horizon):
    out_map = {}
    for code, region in codes_regions:
        series = load_indicator_points(code, limit=horizon)
        out_map[(code, region)] = series
        log.info("  %s/%s: %d 条", code, region, len(series))
    return out_map


def _ffill(arr):
    last = None
    out = []
    for v in arr:
        if v is not None and isinstance(v, (int, float)):
            last = v
        out.append(last)
    return out


def _get_z(arr):
    valid = [v for v in arr if v is not None]
    if len(valid) < 63:
        return None
    last = valid[-1]
    window = valid[-252:]
    return round(z_score(window, last), 2)


def _rolling_z(arr):
    out = []
    window = []
    for v in arr:
        if v is not None and isinstance(v, (int, float)):
            window.append(v)
            if len(window) > 252:
                window.pop(0)
        if v is not None and isinstance(v, (int, float)) and len(window) >= 63:
            out.append(round(z_score(window, v), 2))
        else:
            out.append(None)
    return out


def _score_of(z, sign):
    if z is None:
        return None
    return round(max(0, min(100, 50 + sign * z * 15)))


def _combine_z(z1, z2):
    vals = [z for z in (z1, z2) if z is not None]
    return round(mean(vals), 2) if vals else None


def sync():
    series_map = _load_series(INDICATORS, HORIZON)

    vix_dates = {p["date"] for p in series_map[("VIXCLS", "US")]}
    t10y_dates = {p["date"] for p in series_map[("DGS10", "US")]}
    all_dates = sorted(vix_dates & t10y_dates)
    # 上游取数失败时直接报错，否则会写一份全中性/50 分的"成功"结果
    if len(all_dates) < 60:
        raise SyncError(
            "macro_consensus 共同交易日仅 %d 天（需 >= 60），上游数据疑似缺失" % len(all_dates)
        )

    maps = {k: {p["date"]: p["value"] for p in v} for k, v in series_map.items()}

    def get_arr(key):
        return [maps[key].get(d) for d in all_dates]

    liquidity_arr = _ffill(get_arr(("FED_BALANCE_SHEET", "GLOBAL")))
    vix_arr = _ffill(get_arr(("VIXCLS", "US")))
    t10y_arr = _ffill(get_arr(("DGS10", "US")))
    t2_arr = _ffill(get_arr(("DGS2", "US")))
    t10yie_arr = _ffill(get_arr(("T10YIE", "US")))
    bbb_arr = _ffill(get_arr(("BAMLC0A4CBBB", "US")))
    hy_arr = _ffill(get_arr(("BAMLH0A0HYM2", "US")))

    spread10y2y = [
        round(v - t2_arr[i], 2) if v is not None and t2_arr[i] is not None else None
        for i, v in enumerate(t10y_arr)
    ]

    def last(arr):
        return arr[-1] if arr else None

    def direction(arr, threshold, above, below):
        v = last(arr)
        if v is None:
            return "unknown"
        if v > threshold:
            return above
        if v < threshold:
            return below
        return "normal"

    liq_z = _get_z(liquidity_arr)
    vix_z = _get_z(vix_arr)
    spread_z = _get_z(spread10y2y)
    inf_z = _get_z(t10yie_arr)
    bbb_z = _get_z(bbb_arr)
    hy_z = _get_z(hy_arr)
    credit_z = _combine_z(bbb_z, hy_z)

    signals = [
        {
            "id": "liquidity", "name": "美联储资产负债表", "category": "liquidity",
            "current": last(liquidity_arr),
            "zScore": liq_z,
            "direction": "expansion" if (liq_z is not None and liq_z > 0.5) else (
                "contraction" if (liq_z is not None and liq_z < -0.5) else "neutral"
            ),
            "weight": 0.2,
        },
        {
            "id": "vix", "name": "VIX恐慌指数", "category": "risk",
            "current": last(vix_arr),
            "zScore": vix_z,
            "direction": direction(vix_arr, 20, "elevated", "calm"),
            "weight": 0.2,
        },
        {
            "id": "spread", "name": "10Y-2Y利差", "category": "growth",
            "current": last(spread10y2y),
            "zScore": spread_z,
            "direction": direction(spread10y2y, 0, "normal", "inverted"),
            "weight": 0.25,
        },
        {
            "id": "inflation", "name": "10Y通胀预期", "category": "inflation",
            "current": last(t10yie_arr),
            "zScore": inf_z,
            "direction": direction(t10yie_arr, 2.5, "above_target", "anchored"),
            "weight": 0.2,
        },
        {
            "id": "credit", "name": "BBB/HY信用利差", "category": "risk",
            "current": last(bbb_arr),
            "zScore": credit_z,
            "direction": direction(bbb_arr, 1.5, "stress", "normal"),
            "weight": 0.15,
        },
    ]

    # 当前分与历史分统一口径：缺失项剔除后按剩余权重重新归一化
    parts = [
        (s["zScore"], s["weight"], SIGNAL_SIGNS[s["id"]])
        for s in signals if s["zScore"] is not None
    ]
    if parts:
        sum_w = sum(w for _, w, _ in parts)
        overall_raw = sum(z * w * g for z, w, g in parts) / sum_w
        overall_pct = round(max(0, min(100, 50 + overall_raw * 15)))
    else:
        overall_pct = None

    by_id = {s["id"]: s for s in signals}

    def cat_score(sig_id):
        z = by_id[sig_id]["zScore"]
        if z is None:
            return None
        return round(max(0, min(100, 50 + SIGNAL_SIGNS[sig_id] * z * 15)))

    if overall_pct is None:
        direction_str = "neutral"
        strength = "weak"
    elif overall_pct > 70:
        direction_str = "bullish"
        strength = "strong" if overall_pct > 85 else "moderate"
    elif overall_pct < 30:
        direction_str = "bearish"
        strength = "strong" if overall_pct < 15 else "moderate"
    else:
        direction_str = "neutral"
        strength = "weak"

    # 置信度：信号方向一致性 × 数据完整度
    if parts:
        weighted_abs = sum(w * abs(z) for z, w, _ in parts)
        net = sum(z * w * g for z, w, g in parts)
        agreement = abs(net) / weighted_abs if weighted_abs > 0 else 0.0
        completeness = len(parts) / len(signals)
        confidence = round(max(30, min(90, 30 + 40 * agreement + 20 * completeness)))
    else:
        confidence = 30

    evidence = []
    sp_last = last(spread10y2y)
    if sp_last is not None and sp_last < 0:
        evidence.append("收益率曲线倒挂，衰退信号")
    v_last = last(vix_arr)
    if v_last is not None and v_last > 25:
        evidence.append("VIX偏高，市场恐慌情绪上升")
    ie_last = last(t10yie_arr)
    if ie_last is not None and ie_last > 2.5:
        evidence.append("通胀预期高于联储目标，按政策偏紧的负向贡献处理")
    bbb_last = last(bbb_arr)
    if bbb_last is not None and bbb_last > 2.5:
        evidence.append("信用利差走阔，风险偏好受压")

    liq_z_hist = _rolling_z(liquidity_arr)
    risk_z_hist = _rolling_z(vix_arr)
    growth_z_hist = _rolling_z(spread10y2y)
    inf_z_hist = _rolling_z(t10yie_arr)
    credit_z_hist = [
        _combine_z(bbb_z_hist, hy_z_hist)
        for bbb_z_hist, hy_z_hist in zip(_rolling_z(bbb_arr), _rolling_z(hy_arr))
    ]

    overall_history = []
    for i in range(len(all_dates)):
        row_parts = [
            (liq_z_hist[i], 0.2, SIGNAL_SIGNS["liquidity"]),
            (risk_z_hist[i], 0.2, SIGNAL_SIGNS["vix"]),
            (growth_z_hist[i], 0.25, SIGNAL_SIGNS["spread"]),
            (inf_z_hist[i], 0.2, SIGNAL_SIGNS["inflation"]),
            (credit_z_hist[i], 0.15, SIGNAL_SIGNS["credit"]),
        ]
        row_parts = [(z, w, g) for z, w, g in row_parts if z is not None]
        if not row_parts:
            overall_history.append(None)
            continue
        sum_w = sum(w for _, w, _ in row_parts)
        raw = sum(z * w * g for z, w, g in row_parts) / sum_w
        overall_history.append(round(max(0, min(100, 50 + raw * 15))))

    data = {
        "signals": signals,
        "consensusScore": {
            "overall": overall_pct,
            "growth": cat_score("spread"),
            "inflation": cat_score("inflation"),
            "risk": cat_score("vix"),
            "liquidity": cat_score("liquidity"),
            "direction": direction_str,
            "strength": strength,
            "confidence": confidence,
        },
        "historicalConsensus": {
            "dates": all_dates,
            "overall": overall_history,
            "liquidity": [_score_of(z, 1) for z in liq_z_hist],
            "inflation": [_score_of(z, -1) for z in inf_z_hist],
            "risk": [_score_of(z, -1) for z in risk_z_hist],
        },
        "methodology": {
            "weights": {s["id"]: s["weight"] for s in signals},
            "signs": SIGNAL_SIGNS,
            "missing": "缺失信号剔除后按剩余权重重新归一化（当前分与历史分一致）",
            "creditZ": "BBB 与 HY 利差 z-score 的均值",
            "confidence": "30 + 40×方向一致性 + 20×数据完整度（30~90）",
        },
        "signal": {
            "direction": direction_str,
            "strength": strength,
            "confidence": confidence,
            "evidence": evidence,
        },
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    valid_from = all_dates[-1] if all_dates else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_macro_consensus", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 宏观信号一致性评分")
    sync()


if __name__ == "__main__":
    main()
