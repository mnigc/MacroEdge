#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：全球流动性分析（API: /api/v1/analysis/liquidity.json）

核心指标：净流动性 = 美联储总资产 - RRP - TGA（前向填充，避免缺数据当 0）。
输出一份统一的分析包给前端：
  - current:  最新净流动性数值 / 周变化 / z-score / 5 年分位 / 趋势
  - signal:  体制（扩张/收缩/中性）+ 强度 + 置信度 + 证据链
  - thresholds:  5 年中位 + 10% / 90% 分位线（用于在净流动性图上叠加参考线）
  - forwardReturns:  按「近 8 周净流动性变化方向」分组，标普未来 1/3/6/12 月收益与胜率
  - liquidityEvents:  历史关键事件（2019 repo、2020 QE、2022 QT、2023 SVB、2024 RRP 归零 等）
  - history:  净流动性时序 + 滚动 z-score
  - status / statusDesc:  人类可读的当前状态
"""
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
    percentile_rank,
    quantile,
    select_non_overlapping,
    forward_return,
)


ENDPOINT = "analysis/liquidity"
HORIZON = 10 * 365
SP500_SYMBOL = "^GSPC"
HORIZONS = [(20, 60), (60, 120), (120, 180), (240, 365)]
TREND_WINDOW = 8  # 净流动性趋势判断窗口（周）
Z_WINDOW = 260    # 5 年 × 52 周（此前 252 周≈4.8 年，与 5Y 标签不一致）

# 关键历史事件（流动性视角）。label 短、desc 详细
LIQUIDITY_EVENTS = [
    {"date": "2019-09-17", "label": "回购危机", "desc": "2019-09 美元货币市场流动性紧张，SOFR 异常跳升"},
    {"date": "2020-03-15", "label": "无限 QE", "desc": "美联储宣布无限量 QE + 多个紧急工具"},
    {"date": "2020-06-11", "label": "PEPP 续作", "desc": "美联储资产负债表从 4.2T 加速扩至 7.1T"},
    {"date": "2022-06-01", "label": "QT 启动", "desc": "美联储开始缩表，每月最多 950 亿美元"},
    {"date": "2023-03-12", "label": "BTFP 设立", "desc": "SVB 事件后设立银行定期融资计划"},
    {"date": "2024-01-01", "label": "BTFP 到期", "desc": "银行定期融资计划到期，TGA 重新抽水"},
    {"date": "2024-09-30", "label": "RRP 归零", "desc": "隔夜逆回购规模降至 0，流动性缓冲耗尽"},
    {"date": "2025-04-01", "label": "关税冲击", "desc": "新一轮关税引发 RRP 短暂回升"},
]

log = _setup_logger("sync_analysis_liquidity")


def _load_indicator(code, horizon):
    return load_indicator_points(code, limit=horizon)


def _load_sp500(horizon):
    return [
        {"date": p["date"], "value": p["close"]}
        for p in load_asset_points(SP500_SYMBOL, limit=horizon + 365)
    ]


def _ffill(points):
    """对缺数据的日期做前向填充。返回 [(date, value)] 列表，已剔除前向填充仍为空的早期点。"""
    out = []
    last = None
    for p in sorted(points, key=lambda x: x["date"]):
        if p["value"] is not None:
            last = p["value"]
        if last is not None:
            out.append({"date": p["date"], "value": last})
    return out


def _build_net_liquidity(fed, rrp, tga):
    """净流动性 = Fed 总资产 - RRP - TGA（统一换算为百万美元再相减）。

    FED_RRP 存的是十亿美元（FRED RRPONTSYD 口径），WALCL/WTREGEN 是百万美元，
    不换算直接相减会把 RRP 少减 1000 倍。

    RRP / TGA 与 Fed 频率不一致，标准做法：
      1) 各自前向填充到完整日期轴
      2) 取 Fed 的实际日期作为主轴（weekly 节奏代表官方口径）
      3) 缺一项则跳过该日
    """
    rrp_filled = {p["date"]: p["value"] for p in _ffill(rrp)}
    tga_filled = {p["date"]: p["value"] for p in _ffill(tga)}
    out = []
    for p in fed:
        r = rrp_filled.get(p["date"])
        t = tga_filled.get(p["date"])
        if r is None or t is None:
            continue
        out.append({
            "date": p["date"],
            "value": round(p["value"] - r * 1000 - t, 2),
        })
    return out


def _rolling_z(values, window):
    """对每个点计算过去 window 期的 z-score（不包含当前点更早的窗口）。"""
    out = [None] * len(values)
    for i in range(window, len(values)):
        seg = values[i - window:i]
        if len(seg) < 2:
            continue
        m = mean(seg)
        s2 = sum((v - m) ** 2 for v in seg) / len(seg)
        if s2 == 0:
            continue
        sd = s2 ** 0.5
        out[i] = round((values[i] - m) / sd, 3)
    return out


def _calc_forward_returns(net_points, price_points):
    """按近 TREND_WINDOW 周净流动性变化方向分组，统计标普未来 1/3/6/12 月收益。

    按持有期做非重叠抽样（相邻样本间隔 ≥ 持有期），并额外输出全样本无条件基线。
    """
    price_dates = sorted(p["date"] for p in price_points)
    price_map = {p["date"]: p["value"] for p in price_points}
    sorted_net = sorted(net_points, key=lambda p: p["date"])

    groups = {r: [] for r in ("expansion", "contraction", "neutral")}
    all_points = []
    for i in range(TREND_WINDOW, len(sorted_net)):
        cur = sorted_net[i]["value"]
        prev = sorted_net[i - TREND_WINDOW]["value"]
        delta = cur - prev
        if delta > 0:
            regime = "expansion"
        elif delta < 0:
            regime = "contraction"
        else:
            regime = "neutral"
        pt = {"date": sorted_net[i]["date"]}
        groups[regime].append(pt)
        all_points.append(pt)

    def horizon_stats(points):
        per = {}
        for hi, (days, _) in enumerate(HORIZONS):
            sampled = select_non_overlapping(points, days)
            vals = []
            for p in sampled:
                r = forward_return(price_dates, price_map, p["date"], days)
                if r is not None:
                    vals.append(r)
            per[hi] = vals
        return per

    def stat(vals, fn):
        return round(fn(vals), 2) if vals else None

    def pack(regime, per, base_points):
        labels = {20: "1m", 60: "3m", 120: "6m", 240: "12m"}
        return {
            "regime": regime,
            "n": len(select_non_overlapping(base_points, 20)),
            "samples": {labels[days]: len(per[hi]) for hi, (days, _) in enumerate(HORIZONS)},
            "avgReturn1m": stat(per[0], mean),
            "avgReturn3m": stat(per[1], mean),
            "avgReturn6m": stat(per[2], mean),
            "avgReturn12m": stat(per[3], mean),
            "winRate1m": round(sum(1 for v in per[0] if v > 0) / len(per[0]), 3) if per[0] else None,
            "winRate3m": round(sum(1 for v in per[1] if v > 0) / len(per[1]), 3) if per[1] else None,
            "winRate6m": round(sum(1 for v in per[2] if v > 0) / len(per[2]), 3) if per[2] else None,
            "winRate12m": round(sum(1 for v in per[3] if v > 0) / len(per[3]), 3) if per[3] else None,
        }

    out = [pack(regime, horizon_stats(groups[regime]), groups[regime])
           for regime in ("expansion", "contraction", "neutral")]
    baseline = pack("all", horizon_stats(all_points), all_points)
    return out, baseline


def sync():
    fed = _load_indicator("FED_BALANCE_SHEET", HORIZON)
    rrp = _load_indicator("FED_RRP", HORIZON)
    tga = _load_indicator("FED_TGA", HORIZON)
    sp500 = _load_sp500(HORIZON)

    if len(fed) < TREND_WINDOW * 2:
        raise RuntimeError("美联储总资产数据不足，无法计算净流动性")

    net = _build_net_liquidity(fed, rrp, tga)
    if len(net) < TREND_WINDOW * 2:
        raise RuntimeError("净流动性数据不足")

    net_values_t = [p["value"] / 1e6 for p in net]  # 百万美元 → 万亿美元

    latest = net[-1]
    prev = net[-2] if len(net) >= 2 else None
    prev_w = net[-(1 + TREND_WINDOW)] if len(net) > TREND_WINDOW else None

    # z-score / 分位：滚动 260 周 = 5 年，与字段名 5Y 一致
    rolling_zs = _rolling_z(net_values_t, Z_WINDOW)
    cur_z = rolling_zs[-1] if rolling_zs else None

    last5y = net_values_t[-Z_WINDOW:]
    cur = net_values_t[-1]
    cur_pct = (
        round(percentile_rank(last5y, cur), 1)
        if len(last5y) >= Z_WINDOW else None
    )

    # 趋势
    if prev_w:
        delta_t = net_values_t[-1] - net_values_t[-(1 + TREND_WINDOW)]
    else:
        delta_t = None

    # 阈值（近 5 年窗口，与分位口径一致）
    sorted_v = sorted(last5y)
    median_v = round(quantile(sorted_v, 0.5), 4) if sorted_v else None
    p10_v = round(quantile(sorted_v, 0.1), 4) if sorted_v else None
    p90_v = round(quantile(sorted_v, 0.9), 4) if sorted_v else None

    # 体制分类
    if cur_z is None:
        regime = "neutral"
        strength = "moderate"
    elif cur_z >= 1.0:
        regime = "expansion"
        strength = "strong" if cur_z >= 1.5 else "moderate"
    elif cur_z <= -1.0:
        regime = "contraction"
        strength = "strong" if cur_z <= -1.5 else "moderate"
    else:
        regime = "neutral"
        strength = "moderate"

    # 置信度：基于 z-score 极端程度 + 趋势一致性
    evidence_z = abs(cur_z) if cur_z is not None else 0
    trend_dir = 0 if delta_t is None else (1 if delta_t > 0 else -1)
    z_dir = 0 if cur_z is None else (1 if cur_z > 0 else -1)
    align = 1 if trend_dir == z_dir else -1
    base = 50 + min(evidence_z * 8, 30) + (10 if align > 0 else -5)
    confidence = max(35, min(85, round(base)))

    # 事件命中（仅保留落在数据区间内的事件；事件日期不必是 Fed 周频发布日）
    net_first, net_last = net[0]["date"], net[-1]["date"]
    events = [e for e in LIQUIDITY_EVENTS if net_first <= e["date"] <= net_last]

    # 状态描述
    if regime == "expansion":
        status = "abundant"
        status_desc = "净流动性处于历史高位区间，风险资产偏多"
    elif regime == "contraction":
        status = "tight"
        status_desc = "净流动性处于历史低位区间，需警惕流动性收紧"
    else:
        status = "neutral"
        status_desc = "净流动性处于中性区间，结构未现极端"

    # 证据链
    evidence = []
    evidence.append(f"净流动性 {round(cur, 2)} 万亿美元")
    if prev:
        wk = round(net_values_t[-1] - net_values_t[-2], 4)
        evidence.append(f"周变化 {'+' if wk >= 0 else ''}{wk} 万亿")
    if delta_t is not None:
        tag = f"{TREND_WINDOW} 周趋势 {'+' if delta_t >= 0 else ''}{round(delta_t, 2)}T"
        evidence.append(tag)
    if cur_z is not None:
        evidence.append(f"5Y z-score {cur_z:.2f}（{'扩张' if cur_z > 0 else '收缩'}）")
    if cur_pct is not None:
        evidence.append(f"5Y 分位 {cur_pct:.0f}%")
    if status_desc:
        evidence.append(status_desc)

    # 前瞻收益（非重叠抽样 + 无条件基线）
    forward_returns, baseline = _calc_forward_returns(net, sp500)

    # 历史时序（保持 weekly 颗粒度，与前端图表一致）
    history_dates = [p["date"] for p in net]
    history_values = net_values_t
    history_z = rolling_zs

    data = {
        "current": {
            "netLiquidityTrn": round(cur, 4) if cur is not None else None,
            "weeklyChangeTrn": round(net_values_t[-1] - net_values_t[-2], 4) if len(net_values_t) >= 2 else None,
            "trendChangeTrn": round(delta_t, 4) if delta_t is not None else None,
            "zScore5y": cur_z,
            "percentile5y": cur_pct,
            "asOf": latest["date"],
        },
        "thresholds": {
            "median": median_v,
            "p10": p10_v,
            "p90": p90_v,
        },
        "signal": {
            "direction": regime,
            "strength": strength,
            "confidence": confidence,
            "status": status,
            "statusDesc": status_desc,
            "evidence": evidence,
        },
        "history": {
            "dates": history_dates,
            "netLiquidityTrn": [round(v, 4) for v in history_values],
            "zScore5y": history_z,
        },
        "liquidityEvents": events,
        "forwardReturns": forward_returns,
        "forwardReturnsBaseline": baseline,
        "components": {
            "fedLastTrn": round(fed[-1]["value"] / 1e6, 4) if fed else None,
            "rrpLastTrn": round(_ffill(rrp)[-1]["value"] / 1000, 4) if rrp else None,
            "tgaLastTrn": round(_ffill(tga)[-1]["value"] / 1e6, 4) if tga else None,
        },
        "methodology": {
            "netLiquidity": "美联储总资产(WALCL) − 隔夜逆回购(RRPONTSYD) − TGA(WTREGEN)，统一折算为万亿美元",
            "scope": "仅纳入美联储口径；欧央行/日央行资产负债表受币种与折算影响，只在全球流动性页展示，不并入净流动性",
            "window": "z-score 与分位窗口 260 周（5 年）",
            "forwardReturns": "按近 8 周净流动性变化方向分组；按持有期非重叠抽样，并给出无条件基线",
        },
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    valid_from = latest["date"]
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info(
        "写入预计算结果 [%s]: valid_from=%s, regime=%s, z=%.2f, pct=%.0f%%",
        ENDPOINT, valid_from, regime, cur_z or 0, cur_pct or 0,
    )
    write_sync_log("analysis_liquidity", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 全球流动性分析")
    sync()


if __name__ == "__main__":
    main()
