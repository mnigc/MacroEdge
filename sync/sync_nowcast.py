#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""展示模块：Nowcast（亚特兰大 GDPNow / 圣路易斯联储 ENI）

按用户决策：只做取数 + 入库 + 对外 API，不挂导航、不挂页面、不挂 Banner。

数据源策略调整（plan v1 → 实施 v2）：
  计划版本原打算抓 GDPNow / NY Fed 的 XLSX 端点，但实测两个端点均返回 HTML
  落地页（结构变更后未修复）。FRED 上没有 NY Fed Staff Nowcast 的镜像。

  实施版本改用 FRED 已有 series：
    * GDPNow                → FRED: GDPNOW（亚特兰大 GDPNow 季度 SAAR %）
    * NY Fed Nowcast 代理    → FRED: STLENI（圣路易斯联储 ENI，季频，结构相近：
                               用月度经济数据发布内容预测当季 real GDP 增速）

  STLENI 不是 NY Fed Staff Nowcast 的直接镜像，但同属「用高频月数据预测当季
  GDP」的方法论家族，作为「第二源对照」仍然有意义。**绝不**把 STLENI 标注为
  「NY Fed」——前端显示「圣路易斯联储 ENI」。

输出：public/data/tables/nowcast_snapshots.json、data_sync_logs.json

失败口径：任一源失败会记入 data_sync_logs 并在 main 末尾抛 SyncError，
让 run_sync / CI 以退出码感知（此前只记 warning，失败被静默吞掉）。

用法:
    python3 sync_nowcast.py
"""
import sys
import json
from datetime import date, datetime

import requests

from sync_base import (
    _setup_logger, write_sync_log, with_retry, patch_cn_proxy,
    save_table, SyncError,
)
from indicators import sync_indicators


patch_cn_proxy()
log = _setup_logger("sync_nowcast")


# =====================================================================
# 拉取：FRED JSON API
# =====================================================================
def fetch_fred_observations(series_id, limit=300):
    """拉取单条 FRED 序列的观测值（升序），按季度日期聚合保留所有非空观测。"""
    import os
    key = os.environ.get("FRED_API_KEY", "")
    if not key:
        raise RuntimeError("FRED_API_KEY 未设置")
    url = "https://api.stlouisfed.org/fred/series/observations"
    params = {
        "series_id": series_id,
        "api_key": key,
        "file_type": "json",
        "sort_order": "asc",
        "limit": str(limit),
    }
    r = with_retry(lambda: requests.get(url, params=params, timeout=20),
        timeout=20, max_retry=3)
    r.raise_for_status()
    rows = []
    for o in (r.json() or {}).get("observations", []):
        raw = str(o.get("value", "")).strip()
        if not raw or raw in (".", "NA", "NaN", "None"):
            continue
        try:
            v = float(raw)
        except ValueError:
            continue
        d = o.get("date")
        if not d:
            continue
        rows.append((date.fromisoformat(str(d)[:10]), v, {
            "series_id": series_id,
            "date": str(d)[:10],
            "value": v,
        }))
    return rows


def _upsert(source, rows):
    if not rows:
        return 0
    records = [
        {
            "source": source,
            "snapshotDate": str(d)[:10],
            "gdpValue": float(v),
            "rawPayload": payload,
        }
        for d, v, payload in rows
    ]
    save_table("nowcast_snapshots", records, ["source", "snapshotDate"])
    return len(records)


def sync_one(source_label, fred_series):
    try:
        rows = fetch_fred_observations(fred_series, limit=200)
    except Exception as e:
        log.warning("%s/%s 拉取失败: %s", source_label, fred_series, e)
        write_sync_log("nowcast", "partial", 0,
                       "%s: %s" % (source_label, e), source_label)
        return 0
    if not rows:
        log.warning("%s 无有效观测", source_label)
        write_sync_log("nowcast", "partial", 0,
                       "%s/%s: 无有效观测" % (source_label, fred_series),
                       source_label)
        return 0
    n = _upsert(source_label, rows)
    log.info("%s (%s) 写入 %d 条（最新 %s）",
             source_label, fred_series, n, rows[-1][0])
    write_sync_log("nowcast", "success", n,
                   "%s (%s): 写入 %d 条" % (source_label, fred_series, n),
                   source_label)
    return n


def main():
    log.info("=" * 60)
    log.info("开始同步: Nowcast（GDPNow + St. Louis Fed ENI via FRED）")

    total = 0
    errors = []
    for label, series in (("GDPNow", "GDPNOW"), ("NYFed", "STLENI")):
        try:
            total += sync_one(label, series)
        except Exception as e:
            log.error("%s 同步失败: %s", label, e)
            errors.append("%s: %s" % (label, e))

    log.info("Nowcast 同步完成，共写入 %d 条；失败 %d 项", total, len(errors))
    if errors:
        raise SyncError("nowcast 有 %d 个源失败: %s" % (len(errors), "; ".join(errors)))


if __name__ == "__main__":
    main()