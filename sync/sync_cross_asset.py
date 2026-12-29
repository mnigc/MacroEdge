#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：跨资产相关性矩阵（API: /api/v1/analysis/cross-asset-correlation.json）

输出 payload 与原 endpoint data 字段字节级一致。
"""
from math import isfinite
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_indicator_points,
    write_sync_log,
    upsert_analysis_result,
    SyncError,
)
from analysis import corr, align_by_date, rolling_corr


ENDPOINT = "analysis/cross-asset-correlation"
HORIZON = 365
WINDOW_SIZE = 63

INDICATORS = ["DGS10", "T10YIE", "DFII10", "BAMLC0A4CBBB", "BAMLH0A0HYM2", "VIXCLS"]
SERIES_NAMES = ["10Y国债", "通胀预期", "实际利率", "BBB利差", "HY利差", "VIX"]

PAIRS = [
    (0, 3, "国债-BBB利差"),
    (0, 4, "国债-HY利差"),
    (0, 5, "国债-VIX"),
    (3, 4, "BBB-HY利差"),
    (2, 5, "实际利率-VIX"),
    (1, 3, "通胀预期-BBB利差"),
]

# 同质资产对（同为信用利差）不计入分散化评分，避免同一信用因子的重复计权
SAME_FAMILY_PAIRS = {"BBB-HY利差"}

log = _setup_logger("sync_cross_asset")


def _load_series(codes, horizon):
    out_map = {}
    for code in codes:
        series = load_indicator_points(code, limit=horizon)
        out_map[code] = series
        log.info("  %s: %d 条", code, len(series))
    return out_map


def _diff_series(points):
    out = []
    for i, p in enumerate(points):
        v = float("nan")
        if i > 0:
            prev_v = points[i - 1]["value"]
            if (
                p["value"] is not None
                and prev_v is not None
                and isfinite(p["value"])
                and isfinite(prev_v)
            ):
                v = p["value"] - prev_v
        out.append({"date": p["date"], "value": v})
    return out


def _rolling_series(a, b, all_dates):
    rc = rolling_corr(a, b, WINDOW_SIZE)
    rc_map = {p["date"]: p["value"] for p in rc}
    out = []
    for d in all_dates:
        v = rc_map.get(d)
        out.append(round(v, 3) if v is not None else None)
    return out


def sync():
    series_map = _load_series(INDICATORS, HORIZON)

    dgs10_dates = {p["date"] for p in series_map["DGS10"]}
    bbb_dates = {p["date"] for p in series_map["BAMLC0A4CBBB"]}
    all_dates = sorted(dgs10_dates & bbb_dates)
    # 上游取数失败时直接报错，而不是写一份"空数组 + 退化分数"的成功结果
    # （空数据会算出 diversificationScore=100 的假象）
    if len(all_dates) < 60:
        raise SyncError(
            "cross_asset 共同交易日仅 %d 天（需 >= 60），上游数据疑似缺失" % len(all_dates)
        )

    series_maps = [{p["date"]: p["value"] for p in series_map[c]} for c in INDICATORS]
    series_data = [
        [m.get(d) for d in all_dates] for m in series_maps
    ]
    series_points = [
        [{"date": d, "value": m.get(d)} for d in all_dates] for m in series_maps
    ]
    diff_points = [_diff_series(pts) for pts in series_points]

    current_correlations = []
    for i, j, name in PAIRS:
        aligned = align_by_date(diff_points[i], diff_points[j])[-WINDOW_SIZE:]
        if len(aligned) > 21:
            c = corr([pt["a"] for pt in aligned], [pt["b"] for pt in aligned])
        else:
            c = None
        if c is None:
            status = "insufficient_data"
        elif c > 0.3:
            status = "positive"
        elif c < -0.3:
            status = "negative"
        else:
            status = "neutral"
        current_correlations.append({
            "pair": name,
            "correlation": round(c, 3) if c is not None else None,
            "status": status,
        })

    correlation_history = {
        "dates": all_dates,
        "series": [
            {
                "name": name,
                "data": _rolling_series(diff_points[i], diff_points[j], all_dates),
            }
            for i, j, name in PAIRS
        ],
    }

    # 分散化评分只看跨资产对（剔除 BBB-HY 同质对）与有效相关系数
    score_pairs = [
        c for c in current_correlations
        if c["pair"] not in SAME_FAMILY_PAIRS and c["correlation"] is not None
    ]
    avg_abs = (
        sum(abs(c["correlation"]) for c in score_pairs) / len(score_pairs)
        if score_pairs else None
    )
    diversification_score = round((1 - avg_abs) * 100) if avg_abs is not None else None

    vix_corr = next((c for c in current_correlations if "VIX" in c["pair"]), None)
    vix_c = vix_corr["correlation"] if vix_corr else None
    if vix_c is not None and vix_c < -0.3:
        regime = "flight_to_quality"
        regime_desc = "利率与VIX负相关增强，避险需求上升"
        confidence = round(55 + min(0.35, abs(vix_c) - 0.3) / 0.35 * 35)
    elif vix_c is not None and vix_c > 0.3:
        regime = "contagion"
        regime_desc = "利率与VIX同向波动，市场压力传导"
        confidence = round(55 + min(0.35, abs(vix_c) - 0.3) / 0.35 * 35)
    else:
        regime = "normal_correlation"
        regime_desc = "跨资产相关性处于正常水平"
        confidence = round(50 + (0.3 - min(abs(vix_c), 0.3)) / 0.3 * 20) if vix_c is not None else 30

    evidence = []
    for c in current_correlations:
        if c["correlation"] is not None and abs(c["correlation"]) > 0.3:
            evidence.append(f"{c['pair']} 相关系数 {c['correlation']:.3f}")
    if diversification_score is not None and diversification_score > 60:
        evidence.append(f"分散化评分 {diversification_score}，资产配置效果较好")

    if vix_c is not None and abs(vix_c) > 0.6:
        strength = "strong"
    elif vix_c is not None and abs(vix_c) > 0.3:
        strength = "moderate"
    else:
        strength = "weak"

    data = {
        "correlationMatrix": {
            "dates": all_dates,
            "series": [
                {"name": SERIES_NAMES[i], "data": series_data[i]}
                for i in range(len(INDICATORS))
            ],
        },
        "correlationHistory": correlation_history,
        "currentCorrelations": current_correlations,
        "regimeDetection": {
            "regime": regime,
            "regimeDesc": regime_desc,
            "confidence": confidence,
        },
        "diversificationScore": diversification_score,
        "methodology": {
            "window": f"{WINDOW_SIZE} 个交易日滚动相关（日变动序列）",
            "diversificationScore": "1 - 跨资产对平均 |ρ|（剔除 BBB-HY 同质对与缺失值）× 100",
            "confidence": "由利率-VIX 相关系数超出 ±0.3 阈值的幅度推导（55~90）；常态区间 50~70",
        },
        "signal": {
            "direction": "risk_off" if regime in ("flight_to_quality", "contagion") else "neutral",
            "strength": strength,
            "confidence": confidence,
            "evidence": evidence,
        },
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    valid_from = all_dates[-1] if all_dates else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_cross_asset", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 跨资产相关性矩阵")
    sync()


if __name__ == "__main__":
    main()
