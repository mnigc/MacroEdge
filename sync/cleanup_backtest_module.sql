-- ============================================================
-- 清理周期回测模块全部数据（2026-12-13 执行，请勿重复运行）
-- 模块已下线：/analysis/backtest 页面、预计算端点、A 股指数、
-- 中国宏观序列、世界银行金价、席勒/乐咕 PE、DFF、DTWEXM。
-- 注意：existing FRED 老序列（CPI/INDPRO/FEDFUNDS/DGS2/T10Y2Y/UNRATE 等）
-- 在本次会话中被回补的 2005 年以前官方历史数据【保留】，属现有模块的数据增强。
-- ============================================================

DELETE FROM analysis_results
WHERE endpoint IN ('analysis/backtest-history', 'analysis/backtest-clock', 'analysis/backtest-valuation');

DELETE FROM indicator_data
WHERE indicator_id IN (
    SELECT id FROM indicators WHERE
        (code IN ('CN_PMI', 'CN_CPI_YOY', 'CN_PPI_YOY', 'CN_IND_PROD_YOY', 'CN10Y', 'CSI300_PE', 'CSI500_PE') AND region = 'CN')
        OR (code IN ('DFF', 'SP500_PE', 'SP500_CAPE') AND region = 'US')
        OR (code = 'DTWEXM' AND region = 'GLOBAL')
);

DELETE FROM indicators
WHERE
    (code IN ('CN_PMI', 'CN_CPI_YOY', 'CN_PPI_YOY', 'CN_IND_PROD_YOY', 'CN10Y', 'CSI300_PE', 'CSI500_PE') AND region = 'CN')
    OR (code IN ('DFF', 'SP500_PE', 'SP500_CAPE') AND region = 'US')
    OR (code = 'DTWEXM' AND region = 'GLOBAL');

DELETE FROM gold_price_history WHERE source = 'worldbank';

DELETE FROM asset_prices
WHERE asset_id IN (SELECT id FROM assets WHERE symbol IN ('SH000001', 'SH000300', 'SH000905', 'SZ399006'));

DELETE FROM assets WHERE symbol IN ('SH000001', 'SH000300', 'SH000905', 'SZ399006');

DELETE FROM data_sync_logs
WHERE sync_type IN ('cn_indices', 'cn_macro', 'gold_history_long', 'backtest_indicators',
                    'valuation_raw', 'backtest_history', 'backtest_clock', 'backtest_valuation');
