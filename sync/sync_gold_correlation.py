#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预计算：黄金定价残差 + 美元关联信号（API: /api/v1/gold/correlation.json）"""
from datetime import datetime, timezone

from sync_base import (
    _setup_logger,
    load_gold_daily,
    load_asset_points,
    load_indicator_points,
    write_sync_log,
    upsert_analysis_result,
    SyncError,
)
from analysis import (
    mean as amean,
    corr as acorr,
    rolling_corr,
    log_returns,
    align_by_date,
    z_score,
    percentile_rank,
    event_study,
)


ENDPOINT = "gold/correlation"
HORIZON = 5 * 260
DXY_SYMBOL = "DX-Y.NYB"
DFII_CODE = "DFII10"
T10YIE_CODE = "T10YIE"

log = _setup_logger("sync_gold_correlation")


def _load_gold():
    # 同自然日多源按源优先级去重（sync_base.load_gold_daily 已实现等价逻辑）
    return load_gold_daily()


def _load_dxy():
    return [
        {"date": p["date"], "value": p["close"]}
        for p in load_asset_points(DXY_SYMBOL)
    ]


def _load_indicator(code):
    return load_indicator_points(code)


BAND_LABEL = {
    "inverse":   {"label": "正常负相关", "desc": "美元走弱利好黄金，经典范式生效"},
    "weakening": {"label": "相关性弱化", "desc": "负相关减弱，范式开始松动"},
    "broken":    {"label": "相关性失效", "desc": "负相关消失，黄金可能由其他因素定价（地缘/避险）"},
    "positive":  {"label": "正相关区间", "desc": "黄金与美元同涨同跌，极端联动范式"},
}


def _band_of(c):
    if c < -0.4:
        return "inverse"
    if c < -0.15:
        return "weakening"
    if c < 0.15:
        return "broken"
    return "positive"


def _band_switch_events(corr_series):
    out = []
    prev = None
    for p in corr_series:
        b = _band_of(p["value"])
        if prev is not None and b != prev:
            out.append({"date": p["date"], "from": prev, "to": b})
        prev = b
    return out


def _ols2(y, x1, x2):
    n = min(len(y), len(x1), len(x2))
    yy = list(y[-n:])
    xx1 = list(x1[-n:])
    xx2 = list(x2[-n:])
    my = amean(yy)
    m1 = amean(xx1)
    m2 = amean(xx2)
    s11 = s12 = s22 = sy1 = sy2 = 0.0
    for i in range(n):
        d1 = xx1[i] - m1
        d2 = xx2[i] - m2
        dy = yy[i] - my
        s11 += d1 * d1
        s12 += d1 * d2
        s22 += d2 * d2
        sy1 += dy * d1
        sy2 += dy * d2
    det = s11 * s22 - s12 * s12
    if abs(det) < 1e-12:
        return {"b0": my, "b1": 0, "b2": 0}
    b1 = (sy1 * s22 - sy2 * s12) / det
    b2 = (sy2 * s11 - sy1 * s12) / det
    b0 = my - b1 * m1 - b2 * m2
    return {"b0": b0, "b1": b1, "b2": b2}


def _build_residual_z(gold, dxy, dfii, horizon):
    """双因子（实际利率 + 美元动量）定价残差。

    OLS 系数改为滚动拟合（只用当前点之前最多 FIT_WINDOW 个样本，最少 MIN_FIT 个），
    避免原实现用全样本系数回算历史残差造成的前视；贡献分解使用拟合窗口内的
    因子均值，而不是全样本均值。
    """
    from math import log as _log

    FIT_WINDOW = 750
    MIN_FIT = 250
    Z_WINDOW = 250
    REFIT_EVERY = 5

    dxy_ret = log_returns(dxy)
    dxy_ret_map = {r["date"]: r["value"] for r in dxy_ret}
    dfii_map = {p["date"]: p["value"] for p in dfii}

    cur_dxy_ret = None
    cur_dfii = None
    samples = []
    for p in gold:
        d = p["date"]
        cand = dxy_ret_map.get(d)
        if cand is not None:
            cur_dxy_ret = cand
        elif not dxy_ret:
            cur_dxy_ret = None
        dfii_v = dfii_map.get(d)
        if dfii_v is not None:
            cur_dfii = dfii_v
        samples.append({
            "date": d,
            "y": _log(p["value"]) if p["value"] and p["value"] > 0 else None,
            "x1": cur_dfii,
            "x2": cur_dxy_ret,
        })

    complete = [s for s in samples if s["y"] is not None and s["x1"] is not None and s["x2"] is not None]
    if len(complete) < MIN_FIT + 60:
        return {"series": [], "b1": 0, "b2": 0}

    resid = []          # [(complete_index, residual)]
    coef_info = {}      # complete_index -> (coef, mean_x1, mean_x2)
    last_coef = None
    last_means = (0.0, 0.0)
    for i in range(MIN_FIT, len(complete)):
        if last_coef is None or i % REFIT_EVERY == 0:
            start = max(0, i - FIT_WINDOW)
            seg = complete[start:i]
            last_coef = _ols2(
                [s["y"] for s in seg],
                [s["x1"] for s in seg],
                [s["x2"] for s in seg],
            )
            last_means = (
                amean([s["x1"] for s in seg]),
                amean([s["x2"] for s in seg]),
            )
        coef_info[i] = (last_coef, last_means[0], last_means[1])
        pred = (
            last_coef["b0"]
            + last_coef["b1"] * complete[i]["x1"]
            + last_coef["b2"] * complete[i]["x2"]
        )
        resid.append((i, complete[i]["y"] - pred))

    series = []
    for k, (i, r) in enumerate(resid):
        w_start = max(0, k - Z_WINDOW + 1)
        seg = [rr for _, rr in resid[w_start:k + 1]]
        z = None
        seg_std = 0.0
        if len(seg) >= 60:
            m = amean(seg)
            seg_std = (sum((v - m) ** 2 for v in seg) / len(seg)) ** 0.5
            if abs(m) < 1e-9 or seg_std < 1e-12:
                z = 0
            else:
                z = z_score(seg, r)
        coef, m1, m2 = coef_info[i]
        if seg_std > 1e-9:
            c_dfii = (coef["b1"] * (complete[i]["x1"] - m1)) / seg_std
            c_dxy = (coef["b2"] * (complete[i]["x2"] - m2)) / seg_std
        else:
            c_dfii = 0
            c_dxy = 0
        series.append({
            "date": complete[i]["date"],
            "residualZ": round(z, 3) if z is not None else None,
            "contribDfii": round(c_dfii, 3) if z is not None else None,
            "contribDxy": round(c_dxy, 3) if z is not None else None,
            "fitted": None,
            "actualLog": None,
        })
    last_i = resid[-1][0]
    coef = coef_info[last_i][0]
    return {"series": series, "b1": round(coef["b1"], 4), "b2": round(coef["b2"], 4)}


def _ffill_indicator_to_dates(indicator, dates):
    """把月度/不规则频率的指标（如 DFII10）FFILL 到金价的日级日期列表上，缺失位置填 None。"""
    ind_map = {p["date"]: p["value"] for p in indicator}
    sorted_ind = sorted(indicator, key=lambda p: p["date"])
    out = []
    last = None
    j = 0
    for d in dates:
        while j < len(sorted_ind) and sorted_ind[j]["date"] <= d:
            last = sorted_ind[j]["value"]
            j += 1
        out.append(last)
    return out


def _scatter_vs_gold(gold, x_series, bin_size, recent_n=1300):
    """任意日频因子（X，按 bin_size 分桶，缺失日前向填充） vs 金价 60D 累计对数
    收益（Y）的散点数据。美元指数与实际利率两个小节共用同一结构。
    返回 { bins: [{xMid, xMin, xMax, median, q25, q75, count}], latest: {x, y, date} }
    """
    from math import log as _log

    x_daily = []
    last = None
    sorted_x = sorted(x_series, key=lambda p: p["date"])
    j = 0
    for p in gold:
        d = p["date"]
        while j < len(sorted_x) and sorted_x[j]["date"] <= d:
            last = sorted_x[j]["value"]
            j += 1
        x_daily.append({"date": d, "value": last})

    paired = []
    for i in range(60, len(gold)):
        if x_daily[i]["value"] is None or gold[i]["value"] is None or gold[i - 60]["value"] is None:
            continue
        if gold[i]["value"] <= 0 or gold[i - 60]["value"] <= 0:
            continue
        ret = _log(gold[i]["value"] / gold[i - 60]["value"])
        paired.append({"date": gold[i]["date"], "x": x_daily[i]["value"], "y": ret})

    if not paired:
        return {"bins": [], "latest": None}

    # 散点
    pts = [{"date": p["date"], "x": round(p["x"], 3), "y": round(p["y"], 4)} for p in paired]

    # 分桶：中位数 / q25 / q75
    xs = [p["x"] for p in paired]
    x_min = min(xs)
    x_max = max(xs)
    n_bins = max(8, int((x_max - x_min) / bin_size) + 1)
    edges = [x_min + (x_max - x_min) * i / n_bins for i in range(n_bins + 1)]
    bins = []
    for k in range(n_bins):
        lo, hi = edges[k], edges[k + 1]
        seg = [p["y"] for p in paired if lo <= p["x"] < hi or (k == n_bins - 1 and p["x"] == hi)]
        if not seg:
            continue
        seg_sorted = sorted(seg)
        m = seg_sorted[len(seg_sorted) // 2]
        q25 = seg_sorted[max(0, int(len(seg_sorted) * 0.25))]
        q75 = seg_sorted[min(len(seg_sorted) - 1, int(len(seg_sorted) * 0.75))]
        bins.append({
            "xMid": round((lo + hi) / 2, 3),
            "xMin": round(lo, 3),
            "xMax": round(hi, 3),
            "median": round(m, 4),
            "q25": round(q25, 4),
            "q75": round(q75, 4),
            "count": len(seg),
        })

    latest_pair = paired[-1]
    return {
        "bins": bins,
        "points": pts[-recent_n:],
        "latest": {
            "date": latest_pair["date"],
            "x": round(latest_pair["x"], 3),
            "y": round(latest_pair["y"], 4),
        },
    }




def _round_or_none(v, digits=2):
    return round(v, digits) if v is not None else None


def sync():
    gold = _load_gold()
    dxy = _load_dxy()
    dfii = _load_indicator(DFII_CODE)
    t10yie = _load_indicator(T10YIE_CODE)

    # 把 DFII10（日频，缺失日前向填充）对齐到金价每日日期
    gold_dates = [p["date"] for p in gold]
    dfii_daily = _ffill_indicator_to_dates(dfii, gold_dates)
    dfii_map_by_date = dict(zip(gold_dates, dfii_daily))

    dxy_map = {x["date"]: x["value"] for x in dxy}
    price_chart = []
    for i, p in enumerate(gold):
        d = p["date"]
        dv = dxy_map.get(d)
        fv = dfii_map_by_date.get(d)
        price_chart.append({
            "date": d,
            "gold": round(p["value"], 2),
            "dxy": round(dv, 2) if dv is not None else None,
            "dfii10": round(fv, 2) if fv is not None else None,
        })

    gold_ret = log_returns(gold)
    dxy_ret_all = log_returns(dxy)
    dfii_ret_all = log_returns(dfii)
    corr20 = rolling_corr(gold_ret, dxy_ret_all, 20)
    corr60 = rolling_corr(gold_ret, dxy_ret_all, 60)
    corr120 = rolling_corr(gold_ret, dxy_ret_all, 120)

    # 实际利率 vs 金价 收益率的滚动相关（与 DXY 同结构、不同含义）
    corr_irr_20 = rolling_corr(gold_ret, dfii_ret_all, 20)
    corr_irr_60 = rolling_corr(gold_ret, dfii_ret_all, 60)
    corr_irr_120 = rolling_corr(gold_ret, dfii_ret_all, 120)

    momentum20 = []
    momentum60 = []
    for i in range(len(gold_ret)):
        if i >= 19:
            s = sum(r["value"] for r in gold_ret[i - 19:i + 1])
            momentum20.append({"date": gold_ret[i]["date"], "value": round(s, 4)})
        if i >= 59:
            s = sum(r["value"] for r in gold_ret[i - 59:i + 1])
            momentum60.append({"date": gold_ret[i]["date"], "value": round(s, 4)})

    # corr60 为空说明金价/DXY 上游数据缺失——按 0 处理会把 band 判成
    # "broken"（相关性失效）并当成功写库，直接报错更安全
    latest_60 = corr60[-1]["value"] if corr60 else None
    if latest_60 is None:
        raise SyncError(
            "gold_correlation 滚动相关为空（gold=%d 行, dxy=%d 行），上游数据不足" % (len(gold), len(dxy))
        )
    latest_20 = corr20[-1]["value"] if corr20 else 0
    latest_120 = corr120[-1]["value"] if corr120 else 0
    band = _band_of(latest_60)
    band_info = BAND_LABEL[band]

    switches = _band_switch_events(corr60)

    broken_events = [s["date"] for s in switches if s["to"] in ("broken", "positive")]
    broken_study = event_study(gold, broken_events, [20, 60, 120])

    resid_pack = _build_residual_z(gold, dxy, dfii, HORIZON)
    resid_series = resid_pack["series"]
    latest_resid = resid_series[-1] if resid_series else None
    resid_vals = [r["residualZ"] for r in resid_series if r["residualZ"] is not None]
    latest_resid_z = latest_resid["residualZ"] if latest_resid else None
    resid_percentile = (
        round(percentile_rank(resid_vals, latest_resid_z), 1)
        if latest_resid_z is not None and len(resid_vals) > 1 else None
    )

    extreme_events = []
    last_dir = ""
    for r in resid_series:
        if r["residualZ"] is None:
            continue
        if r["residualZ"] >= 2:
            if last_dir != "over":
                extreme_events.append({"date": r["date"], "dir": "overvalued"})
                last_dir = "over"
        elif r["residualZ"] <= -2:
            if last_dir != "under":
                extreme_events.append({"date": r["date"], "dir": "undervalued"})
                last_dir = "under"

    extreme_over = [e["date"] for e in extreme_events if e["dir"] == "overvalued"]
    extreme_under = [e["date"] for e in extreme_events if e["dir"] == "undervalued"]
    over_study = event_study(gold, extreme_over, [20, 60, 120])
    under_study = event_study(gold, extreme_under, [20, 60, 120])

    scatter = _scatter_vs_gold(gold, dfii, bin_size=0.25)
    # 美元指数版散点：让「黄金×美元」小节拥有与利率小节对称的证据链
    scatter_dxy = _scatter_vs_gold(gold, dxy, bin_size=0.5)

    evidence = []
    counter_evidence = []
    historical = []

    def fmt_pct(v):
        return f"{v * 100:.1f}%"

    if latest_resid_z is not None:
        sign = "+" if latest_resid_z >= 0 else ""
        pct_note = f"（5Y 分位 {resid_percentile:.0f}）" if resid_percentile is not None else ""
        evidence.append(f"双因子定价残差 z = {sign}{latest_resid_z:.2f}{pct_note}")
    else:
        evidence.append("双因子定价残差数据不足，暂无法评估")
    evidence.append(
        f"黄金-美元收益率滚动相关（60 日）：{latest_60:.2f}，解析为「{band_info['label']}」"
    )
    gold_last = gold[-1]["value"] if gold else None
    dxy_last = dxy[-1]["value"] if dxy else None
    gold_str = f"{gold_last:.2f}" if gold_last is not None else "--"
    dxy_str = f"{dxy_last:.2f}" if dxy_last is not None else "--"
    evidence.append(f"最新金价 {gold_str} / DXY {dxy_str}")

    if latest_resid_z is not None and latest_resid_z >= 2:
        direction = "bearish"
        evidence.append("残差严重为正：金价高于实际利率+美元模型定价，存高估风险")
    elif latest_resid_z is not None and latest_resid_z <= -2:
        direction = "bullish"
        evidence.append("残差严重为负：金价低于实际利率+美元模型定价，存在低估机会")
    else:
        direction = "neutral"
        evidence.append("残差处于 ±2σ 内，金价与双因子定价模型基本一致")

    if band in ("broken", "positive"):
        evidence.append(
            f"关注相关性「{band_info['label']}」：传统美元定价逻辑失效，金价可能由地缘/其他因素独立定价"
        )

    hs = broken_study["horizons"].get("60")
    if broken_study["nEvents"] > 0 and hs and hs["n"] >= 3:
        historical.append({
            "label": "相关失效后 60 日",
            "expected": "neutral",
            "n": broken_study["nEvents"],
            "median": hs["median"],
            "winRate": hs["winRate"],
        })
    oh = over_study["horizons"].get("60")
    if over_study["nEvents"] > 0 and oh and oh["n"] >= 3:
        historical.append({
            "label": "残差高估后 60 日",
            "expected": "bearish",
            "n": over_study["nEvents"],
            "median": oh["median"],
            "winRate": oh["winRate"],
        })
    uh = under_study["horizons"].get("60")
    if under_study["nEvents"] > 0 and uh and uh["n"] >= 3:
        historical.append({
            "label": "残差低估后 60 日",
            "expected": "bullish",
            "n": under_study["nEvents"],
            "median": uh["median"],
            "winRate": uh["winRate"],
        })

    abs_z = abs(latest_resid_z) if latest_resid_z is not None else 0.0
    strength = "strong" if abs_z >= 2.5 else ("moderate" if abs_z >= 1.5 else "weak")
    if latest_resid_z is None:
        confidence = 20
    else:
        confidence = round(max(0, min(95, 45 + abs_z * 15 + (0 if strength == "weak" else 10) - (10 if counter_evidence else 0))))
        confidence = max(20, min(95, confidence))

    signal = {
        "id": "gold-pricing-residual",
        "module": "gold",
        "title": "黄金定价残差 + 美元关联信号",
        "direction": direction,
        "strength": strength,
        "confidence": confidence,
        "evidence": evidence,
        "counterEvidence": counter_evidence,
        "historical": historical,
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }

    data = {
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "latest": {
            "gold": _round_or_none(gold_last),
            "dxy": _round_or_none(dxy_last),
            "corr20": round(latest_20, 3),
            "corr60": round(latest_60, 3),
            "corr120": round(latest_120, 3),
            "band": band,
            "bandLabel": band_info["label"],
            "bandDesc": band_info["desc"],
            "dfii10": _round_or_none(dfii[-1]["value"]) if dfii else None,
            "t10yie": _round_or_none(t10yie[-1]["value"]) if t10yie else None,
            "residZ": _round_or_none(latest_resid["residualZ"]) if latest_resid else None,
            "residPercentile": resid_percentile,
            "momentum20": momentum20[-1]["value"] if momentum20 else None,
            "momentum60": momentum60[-1]["value"] if momentum60 else None,
        },
        "priceChart": price_chart,
        "corrChart": {
            "s20": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr20],
            "s60": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr60],
            "s120": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr120],
        },
        "corrIrrChart": {
            "s20": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr_irr_20],
            "s60": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr_irr_60],
            "s120": [{"date": p["date"], "value": round(p["value"], 3)} for p in corr_irr_120],
        },
        "scatterData": scatter,
        "scatterDxy": scatter_dxy,
        "bandSwitches": [{"date": s["date"], "from": s["from"], "to": s["to"]} for s in switches],
        "residSeries": [
            {"date": r["date"], "z": r["residualZ"],
             "contribDfii": r.get("contribDfii"),
             "contribDxy": r.get("contribDxy")}
            for r in resid_series
        ],
        "momentumChart": {"m20": momentum20, "m60": momentum60},
        "extremes": extreme_events[-15:],
        "eventStudies": {
            "broken": broken_study,
            "overvalued": over_study,
            "undervalued": under_study,
        },
        "methodology": {
            "residualModel": "ln(金价) 对 DFII10 与 DXY 日收益做双因子 OLS；系数按滚动窗口（最多 750 个样本、最少 250 个）逐点估计，仅使用当前点之前的数据",
            "residualZ": "残差在滚动 250 个样本窗口内的 z-score；贡献分解使用拟合窗口内的因子均值",
            "eventStudies": "事件日按残差首次突破 ±2σ 取点，前瞻收益为对应交易日后的 20/60/120 日收益",
        },
        "signal": signal,
    }

    # valid_from 取金价最新数据日（原两分支完全相同的死逻辑恒返回今天，
    # 金价陈旧时新鲜度标记失真）
    valid_from = gold[-1]["date"] if gold else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    upsert_analysis_result(ENDPOINT, valid_from, data)
    log.info("写入预计算结果 [%s]: valid_from=%s", ENDPOINT, valid_from)
    write_sync_log("analysis_gold_correlation", "success", 1, "", ENDPOINT)


def main():
    log.info("=" * 60)
    log.info("开始同步: 黄金定价残差 + 美元关联信号")
    sync()


if __name__ == "__main__":
    main()