#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""同步脚本公共基础模块（静态 JSON 文件存储，零数据库依赖）。

数据落盘在 public/data/，由 Cloudflare Workers Static Assets 直接对外提供：
  public/data/
  ├── indicators.json                  指标元信息 {"CODE/REGION": {...}}
  ├── series/<CODE>.json               指标序列 [{date, value}, ...]（升序、全量）
  ├── assets/<SAFE_SYMBOL>.json        资产日线 [{date, close}, ...]（升序、全量）
  ├── gold_price_history.json          多源金价 [{date, source, currency, unit, close}, ...]
  ├── tables/<name>.json               体制快照 / 回测汇总 / Nowcast / 同步日志
  ├── analysis/<ENDPOINT_SAFE>.json    预计算结果 {endpoint, payload, computedAt, validFrom, version}
  └── manifest.json                    生成时间、文件清单与最近同步状态

所有写操作先写临时文件再 os.replace，避免 CI 中途失败留下半截 JSON。
"""
import os
import re
import sys
import json
import math
import time
import logging
import threading
from datetime import datetime, date, timezone
from decimal import Decimal, ROUND_HALF_UP


class SyncError(RuntimeError):
    """任务级失败：数据源错误 / 写入失败等必须让 CI 感知的场景。"""


# ============== 读取 .env（只用 FRED_API_KEY 等数据源凭据，不再需要 DATABASE_URL）==============
def _load_dotenv():
    here = os.path.dirname(os.path.abspath(__file__))      # .../sync
    root = os.path.dirname(here)                           # 项目根
    for path in (os.path.join(here, ".env"), os.path.join(root, ".env")):
        if not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    k, v = k.strip(), v.strip().strip("'\"")
                    if k and k not in os.environ:
                        os.environ[k] = v
        except Exception:
            pass


_load_dotenv()

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.environ.get(
    "MACROEDGE_DATA_DIR",
    os.path.join(PROJECT_ROOT, "public", "data"),
)


def _path(rel):
    p = os.path.join(DATA_DIR, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    return p


def safe_symbol(symbol):
    """把指数/外汇符号映射成安全的 JSON 文件名（^GSPC -> _GSPC）。"""
    return re.sub(r"[^A-Za-z0-9_-]", "_", symbol)


def safe_endpoint(endpoint):
    return endpoint.replace("/", "__")


def read_json(rel, default=None):
    p = _path(rel)
    if not os.path.exists(p):
        return default
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        _setup_logger("sync_base").warning("读取 %s 失败: %s", p, e)
        return default


def write_json(rel, obj):
    """原子写入：先写同目录临时文件，再 rename 覆盖。"""
    p = _path(rel)
    tmp = p + ".tmp.%d" % os.getpid()
    text = dumps_json(obj)
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.write("\n")
    os.replace(tmp, p)
    return p


def _merge_rows(existing, incoming, keys):
    """按 keys 合并去重（后写覆盖先写），返回按日期字段升序的列表。"""
    date_like = ("date", "period_date", "snapshot_date", "snapshotDate", "trade_date", "price_date")

    def row_key(r):
        return tuple(
            str(r.get(k, ""))[:10] if k in date_like else r.get(k)
            for k in keys
        )

    merged = {}
    for r in (existing or []):
        merged[row_key(r)] = dict(r)
    for r in (incoming or []):
        merged[row_key(r)] = dict(r)
    date_key = next((k for k in keys if k in date_like), keys[0])
    return sorted(merged.values(), key=lambda r: str(r.get(date_key, "")))


# ============== 日志 ==============
def _setup_logger(name):
    logger = logging.getLogger(name)
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    ch = logging.StreamHandler(sys.stdout)
    ch.setFormatter(fmt)
    logger.addHandler(ch)
    try:
        logs_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
        os.makedirs(logs_dir, exist_ok=True)
        log_file = os.path.join(logs_dir, "%s_%s.log" % (name, datetime.now().strftime("%Y%m%d")))
        fh = logging.FileHandler(log_file, encoding="utf-8")
        fh.setFormatter(fmt)
        logger.addHandler(fh)
    except Exception as e:
        print("日志文件初始化失败（忽略）:", e)
    return logger


# ============== 指标定义与序列 ==============
def load_indicator_defs():
    return read_json("indicators.json", {}) or {}


def save_indicator_defs(defs):
    """保存指标元信息，key 为 "CODE/REGION"。"""
    cur = load_indicator_defs()
    cur.update(defs)
    write_json("indicators.json", cur)
    return len(cur)


def load_series(code, region=None, since=None, limit=None, asc=True):
    """读取指标序列，返回 [{date, value}, ...]。"""
    rows = read_json("series/%s.json" % code, []) or []
    if since:
        rows = [r for r in rows if str(r.get("date", "")) >= str(since)[:10]]
    rows = [r for r in rows if r.get("value") is not None]
    # SQL 语义：ORDER BY ASC LIMIT N 取最早 N 条；ORDER BY DESC LIMIT N 取最新 N 条后倒序
    if limit is not None and limit > 0:
        rows = rows[:limit] if asc else rows[-limit:]
    return rows if asc else list(reversed(rows))


def latest_series_date(code):
    rows = read_json("series/%s.json" % code, []) or []
    return max((str(r["date"])[:10] for r in rows if r.get("date")), default=None)


def upsert_series(code, rows):
    """按 date 合并 [(date, value), ...] 或 [{date, value}, ...]，写 series/<CODE>.json。"""
    incoming = [
        {"date": str(r[0])[:10], "value": float(r[1])}
        if isinstance(r, (list, tuple)) else
        {"date": str(r["date"])[:10], "value": float(r["value"])}
        for r in rows
        if r is not None and (r[1] if isinstance(r, (list, tuple)) else r.get("value")) is not None
    ]
    if not incoming:
        return 0
    existing = read_json("series/%s.json" % code, []) or []
    merged = _merge_rows(existing, incoming, ["date"])
    write_json("series/%s.json" % code, merged)
    return len(incoming)


# ============== 资产价格 ==============
def load_asset_prices(symbol, since=None, limit=None, asc=True):
    rows = read_json("assets/%s.json" % safe_symbol(symbol), []) or []
    if since:
        rows = [r for r in rows if str(r.get("date", "")) >= str(since)[:10]]
    rows = [r for r in rows if r.get("close") is not None]
    # 与 load_series 一致：DESC LIMIT N 表示最新 N 条倒序
    if limit is not None and limit > 0:
        rows = rows[:limit] if asc else rows[-limit:]
    return rows if asc else list(reversed(rows))


def upsert_asset_prices(symbol, rows):
    """按 date 合并 [(date, close), ...]。"""
    incoming = [
        {"date": str(d)[:10], "close": float(v)}
        for d, v in rows
        if v is not None and float(v) > 0
    ]
    if not incoming:
        return 0
    rel = "assets/%s.json" % safe_symbol(symbol)
    merged = _merge_rows(read_json(rel, []) or [], incoming, ["date"])
    write_json(rel, merged)
    return len(incoming)


# ============== 金价历史（多源）==============
GOLD_SOURCE_PRIORITY = {
    "yfinance": 0, "FRED": 1, "LOCAL-XLSX": 2, "gold-api": 3,
}


def load_gold_history():
    """返回多源原始金价记录 [{date, source, currency, unit, close}, ...]。"""
    return read_json("gold_price_history.json", []) or []


def upsert_gold_history(rows, source, currency="USD", unit="OZ"):
    incoming = [
        {"date": str(d)[:10], "source": source, "currency": currency,
         "unit": unit, "close": float(v)}
        for d, v in rows
        if v is not None and float(v) > 0
    ]
    if not incoming:
        return 0
    merged = _merge_rows(load_gold_history(), incoming, ["date", "source"])
    write_json("gold_price_history.json", merged)
    return len(incoming)


def load_gold_daily(priority=True):
    """按自然日去重后的金价序列 [{date, value}, ...]。

    priority=True  -> 按源优先级取一条（供预计算脚本，口径等价于 DISTINCT ON）
    priority=False -> 同日多源取均值（供商品页金油比，口径等价于 AVG）
    """
    rows = [
        r for r in load_gold_history()
        if r.get("currency") == "USD" and r.get("unit") == "OZ"
        and r.get("source") in ("yfinance", "gold-api", "LOCAL-XLSX", "FRED")
    ]
    if priority:
        by_date = {}
        for r in rows:
            d = str(r["date"])[:10]
            prio = GOLD_SOURCE_PRIORITY.get(r["source"], 9)
            if d not in by_date or prio < by_date[d][0]:
                by_date[d] = (prio, float(r["close"]))
        return [{"date": d, "value": v} for d, (_, v) in sorted(by_date.items())]
    by_date = {}
    for r in rows:
        by_date.setdefault(str(r["date"])[:10], []).append(float(r["close"]))
    return [
        {"date": d, "value": sum(vals) / len(vals)}
        for d, vals in sorted(by_date.items())
    ]


# ============== 通用表 ==============
def load_table(name):
    return read_json("tables/%s.json" % name, []) or []


def save_table(name, rows, key_fields):
    merged = _merge_rows(load_table(name), rows, key_fields)
    write_json("tables/%s.json" % name, merged)
    return len(rows), len(merged)


def write_sync_log(sync_type, status, records_count, error_message="", target_code=""):
    now = datetime.now(timezone.utc).isoformat()
    row = {
        "syncType": sync_type, "targetCode": target_code, "status": status,
        "recordsCount": records_count, "errorMessage": error_message,
        "startedAt": now, "finishedAt": now,
    }
    logs = load_table("data_sync_logs")
    logs.append(row)
    # 只保留最近 300 条，避免同步日志无限膨胀
    logs = logs[-300:]
    write_json("tables/data_sync_logs.json", logs)


def get_sync_logs(limit=20):
    return list(reversed(load_table("data_sync_logs")))[:limit]


# ============== 预计算结果 ==============
def upsert_analysis_result(first, *args, **kwargs):
    """把某个端点的预计算结果整包写成 analysis/<ENDPOINT_SAFE>.json。

    兼容两种调用签名：
      upsert_analysis_result(endpoint, valid_from, payload, version=1)
      upsert_analysis_result(conn, endpoint, valid_from, payload, version=1)  # 旧预计算脚本
    """
    if isinstance(first, str):
        endpoint, valid_from, payload = first, args[0], args[1]
        version = args[2] if len(args) > 2 else kwargs.get("version", 1)
    else:
        endpoint, valid_from, payload = args[0], args[1], args[2]
        version = args[3] if len(args) > 3 else kwargs.get("version", 1)
    row = {
        "endpoint": endpoint,
        "computedAt": datetime.now(timezone.utc).isoformat(),
        "validFrom": str(valid_from)[:10],
        "payload": json_sanitize(payload),
        "version": version,
    }
    write_json("analysis/%s.json" % safe_endpoint(endpoint), row)
    return row


def load_analysis_result(endpoint):
    return read_json("analysis/%s.json" % safe_endpoint(endpoint))


# ============== 只读兼容游标（供预计算脚本复用原有取数函数，零 SQL 引擎）==============
# 预计算脚本只使用下面 4 类固定取数模板；用白名单正则映射到静态文件读取，
# 未匹配立即抛错，避免悄悄读错数据。返回值字段名与原 SQL 列别名保持一致。
_IND_RE = re.compile(
    r"SELECT\s+d\.period_date,\s+d\.value\s+FROM\s+indicator_data\s+d\s+"
    r"JOIN\s+indicators\s+i\s+ON\s+i\.id\s*=\s*d\.indicator_id\s+WHERE\s+"
    r"i\.code\s*=\s*(?P<code>%s|'[^']+')\s+AND\s+i\.region\s*=\s*(?P<region>%s|'[^']+')\s+"
    r"(?P<since>AND\s+d\.period_date\s*>=\s*%s\s+)?AND\s+d\.value\s+IS\s+NOT\s+NULL\s+"
    r"ORDER\s+BY\s+d\.period_date\s+(?P<order>ASC|DESC)\s*"
    r"(?P<limit>LIMIT\s+(?:%s|\d+))?",
    re.I | re.S,
)
_ASSET_RE = re.compile(
    r"SELECT\s+p\.trade_date,\s+p\.close_price\s+FROM\s+asset_prices\s+p\s+"
    r"JOIN\s+assets\s+a\s+ON\s+a\.id\s*=\s*p\.asset_id\s+WHERE\s+a\.symbol\s*=\s*%s\s+"
    r"AND\s+p\.close_price\s+IS\s+NOT\s+NULL\s+ORDER\s+BY\s+p\.trade_date\s+"
    r"(?P<order>ASC|DESC)\s*(?P<limit>LIMIT\s+(?:%s|\d+))?",
    re.I | re.S,
)
_GOLD_RE = re.compile(r"SELECT\s+DISTINCT\s+ON\s+\(price_date\)\s+price_date,\s+close_price\s+FROM\s+gold_price_history", re.I | re.S)
_REGIME_RE = re.compile(r"SELECT\s+snapshot_date,\s+regime\s+FROM\s+regime_snapshots\s+ORDER\s+BY\s+snapshot_date\s+DESC\s+LIMIT\s+(?:%s|\d+)", re.I | re.S)


def _literal_or_param(token, params, pos):
    if token == "%s":
        return params[pos], pos + 1
    return token.strip("'"), pos


def _take_limit(limit_clause, params, pos):
    if not limit_clause:
        return None, pos
    m = re.search(r"(?:%s|(\d+))\s*$", limit_clause)
    if m.group(1) is not None:
        return int(m.group(1)), pos
    return int(params[pos]), pos + 1


class _FileCursor:
    def __init__(self):
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=()):
        sql = re.sub(r"^\s*--[^\n]*\n", "", sql or "").strip()
        params = list(params or ())
        m = _IND_RE.search(sql)
        if m:
            code, pos = _literal_or_param(m.group("code"), params, 0)
            region, pos = _literal_or_param(m.group("region"), params, pos)
            since = None
            if m.group("since"):
                since, pos = params[pos], pos + 1
            limit, pos = _take_limit(m.group("limit"), params, pos)
            asc = m.group("order").upper() == "ASC"
            rows = load_series(code, since=since, limit=limit, asc=asc)
            self._rows = [{"period_date": r["date"], "value": r["value"]} for r in rows]
            return self
        m = _ASSET_RE.search(sql)
        if m:
            symbol, pos = params[0], 1
            limit, pos = _take_limit(m.group("limit"), params, pos)
            asc = m.group("order").upper() == "ASC"
            rows = load_asset_prices(symbol, limit=limit, asc=asc)
            self._rows = [{"trade_date": r["date"], "close_price": r["close"]} for r in rows]
            return self
        if _GOLD_RE.search(sql):
            rows = load_gold_daily(priority=True)
            self._rows = [{"price_date": r["date"], "close_price": r["value"]} for r in rows]
            return self
        if _REGIME_RE.search(sql):
            limit, _ = _take_limit("LIMIT %s", params, 0)
            rows = load_table("regime_snapshots")[-limit:] if limit else load_table("regime_snapshots")
            self._rows = [{"snapshot_date": r["date"], "regime": r["regime"]} for r in reversed(rows)]
            return self
        raise RuntimeError("不支持的静态取数模板: %s" % " ".join(sql.split())[:180])

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def close(self):
        pass


class _FileConn:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def cursor(self):
        return _FileCursor()

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


def get_conn():
    """返回只读静态文件游标上下文，供预计算脚本复用原有取数代码。"""
    return _FileConn()


def write_manifest():
    """生成 manifest.json：部署产物清单 + 最新同步状态。"""
    files = []
    for root, _, names in os.walk(DATA_DIR):
        for name in sorted(names):
            if not name.endswith(".json") or ".tmp." in name:
                continue
            full = os.path.join(root, name)
            rel = os.path.relpath(full, DATA_DIR).replace("\\", "/")
            if rel == "manifest.json":
                continue
            files.append({"path": rel, "bytes": os.path.getsize(full)})
    files.sort(key=lambda x: x["path"])
    logs = get_sync_logs(5)
    manifest = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "latestSyncAt": logs[0]["finishedAt"] if logs else None,
        "latestSyncStatus": logs[0]["status"] if logs else None,
        "fileCount": len(files),
        "totalBytes": sum(f["bytes"] for f in files),
        "files": files,
    }
    write_json("manifest.json", manifest)
    return manifest


# ============== 失败重试机制 ==============
def with_retry(fn, *args, timeout=30, max_retry=4, **kwargs):
    last_err = None
    for attempt in range(1, max_retry + 1):
        holder, err_holder = [], []

        def _run():
            try:
                holder.append(fn(*args, **kwargs))
            except Exception as e:
                err_holder.append(e)

        t = threading.Thread(target=_run, daemon=True)
        t.start()
        t.join(timeout)
        if t.is_alive():
            last_err = Exception("调用 %s 超过 %ds" % (getattr(fn, "__name__", "fn"), timeout))
        elif err_holder:
            last_err = err_holder[0]
        else:
            return holder[0] if holder else None
        wait = min(2 ** (attempt - 1), 15)
        _setup_logger("sync_base").warning("第 %d/%d 次失败: %s，%ds 后重试", attempt, max_retry, last_err, wait)
        time.sleep(wait)
    raise last_err if last_err else RuntimeError("未知错误")


# ============== 中国脚本代理清理 ==============
def patch_cn_proxy():
    """清空系统代理并伪装浏览器请求，用于中国数据源脚本。"""
    for _k in (
        "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
        "ALL_PROXY", "all_proxy", "FTP_PROXY", "ftp_proxy",
    ):
        os.environ.pop(_k, None)
    os.environ["NO_PROXY"] = "*"
    os.environ["no_proxy"] = "*"

    try:
        import requests as _req
        from requests.adapters import HTTPAdapter as _HTTPAdapter
        try:
            from urllib3.util.retry import Retry as _Retry
            _HAS_RETRY = True
        except Exception:
            _HAS_RETRY = False
        _req.packages.urllib3.disable_warnings()

        _DEFAULT_HEADERS = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            "Accept": "application/json, text/*, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Connection": "keep-alive",
        }

        _orig_get = _req.get
        _orig_post = _req.post
        _orig_session_cls = _req.Session

        def _patched_get(url, params=None, headers=None, proxies=None, timeout=None, **kwargs):
            h = dict(_DEFAULT_HEADERS)
            if headers:
                h.update(headers)
            if timeout is None:
                timeout = (10, 20)
            return _orig_get(url, params=params, headers=h, proxies=proxies or {}, timeout=timeout, **kwargs)

        def _patched_post(url, params=None, headers=None, proxies=None, timeout=None, **kwargs):
            h = dict(_DEFAULT_HEADERS)
            if headers:
                h.update(headers)
            if timeout is None:
                timeout = (10, 20)
            return _orig_post(url, params=params, headers=h, proxies=proxies or {}, timeout=timeout, **kwargs)

        _req.get = _patched_get
        _req.post = _patched_post

        def _install_retry_session(*args, **kwargs):
            h = dict(_DEFAULT_HEADERS)
            s = _orig_session_cls(*args, **kwargs)
            try:
                s.headers.update(h)
                if _HAS_RETRY:
                    retry = _Retry(total=2, backoff_factor=0.5,
                                   status_forcelist=(429, 500, 502, 503, 504),
                                   allowed_methods=frozenset(["GET", "HEAD"]))
                    adapter = _HTTPAdapter(max_retries=retry, pool_connections=5, pool_maxsize=10)
                    s.mount("https://", adapter)
                    s.mount("http://", adapter)
            except Exception:
                pass
            return s

        _req.Session = _install_retry_session
    except Exception:
        pass


# ============== 安全转换工具 ==============
def safe_dec(v, digits=6):
    if v is None:
        return None
    try:
        import pandas as pd
        if pd.isna(v):
            return None
    except Exception:
        pass
    try:
        return Decimal(str(float(v))).quantize(
            Decimal("1").scaleb(-digits), rounding=ROUND_HALF_UP
        )
    except Exception:
        return None


def safe_int(v):
    if v is None:
        return None
    try:
        return int(float(v))
    except Exception:
        return None


def drop_unsettled_today(rows):
    """美东当日 16:10 前，丢弃行情最后一行「今天」的未完成 K 线。"""
    if not rows:
        return rows
    try:
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("America/New_York"))
    except Exception:
        return rows
    last_date = str(rows[-1][0])[:10]
    today = now.strftime("%Y-%m-%d")
    before_close = (now.hour, now.minute) < (16, 10)
    if last_date == today and before_close and now.weekday() < 5:
        _setup_logger("sync_base").info(
            "美东尚未收盘(%s)，丢弃当日未完成 K 线: %s", now.strftime("%H:%M"), last_date)
        return rows[:-1]
    return rows


# ============== JSON 序列化（NaN/Infinity 在标准 JSON 中非法）==============
def json_sanitize(obj):
    if obj is None or isinstance(obj, bool):
        return obj
    if isinstance(obj, dict):
        return {str(k): json_sanitize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_sanitize(v) for v in obj]
    if isinstance(obj, Decimal):
        try:
            obj = float(obj)
        except Exception:
            return None
    if isinstance(obj, (int, float)):
        try:
            return obj if math.isfinite(obj) else None
        except (TypeError, ValueError):
            return None
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    return obj


def dumps_json(payload):
    return json.dumps(json_sanitize(payload), ensure_ascii=False, allow_nan=False, separators=(",", ":"))
