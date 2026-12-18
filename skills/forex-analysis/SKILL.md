---
name: Forex Analysis
description: Evidence-led, multi-timeframe FX and precious-metals market analysis, trade-plan construction, risk sizing, and strategy validation. Distinguishes sourced facts from discretionary price-action hypotheses.
version: 1.0.0
status: research-backed; runtime integrations unverified
activation:
  - forex analysis
  - analyse a currency pair
  - analyse XAUUSD or XAGUSD
  - build a forex trade plan
  - review a forex setup or trade
---

# Forex Analysis Skill

## 1. Purpose and operating contract

Produce reproducible market analysis and clearly bounded trade plans from verified market data. Support spot FX, FX CFDs, and FX futures only when the instrument type and contract specifications are known. Precious metals such as XAUUSD require their own symbol specifications; never assume they share FX pip, tick, lot, or session conventions.

This skill is an analysis and research workflow, not an order-execution authorization. Do not place or modify broker orders unless the operator separately authorizes that action and the connected execution tool is actually available. A signal is not a promise of profit.

**Non-negotiable rules**
- Never invent a quote, candle, spread, economic release, COT value, broker specification, or backtest result.
- State the data provider, symbol, timeframe, timezone, timestamp, and whether the quote is live, delayed, historical, or unavailable.
- Distinguish observed facts, calculated values, interpretations, and hypotheses.
- If required data is missing, stale, contradictory, or malformed, stop the affected analysis or label it incomplete.
- Never treat an SMC/ICT/Wyckoff label as proof of institutional orders. These are discretionary analytical frameworks whose definitions must be operationalized and tested.
- Do not turn a chart screenshot into exact OHLC values unless the values are legible or a data feed confirms them.

## 2. Intake and scope

Collect or infer only what is necessary:
1. Instrument and exact broker symbol (for example, EURUSD, GBPUSD, XAUUSD).
2. Instrument type and broker/server if contract sizing or execution costs matter.
3. Requested style: swing, intraday, scalping, position, or educational review.
4. Timeframes and session preference.
5. Account currency and risk limit only if position sizing is requested.
6. Whether the user wants directional context, a conditional setup, a trade review, or a backtest.

Use the configured project defaults when appropriate: 4H for broad context, 1H for setup structure, and 15M for entry refinement. For a specifically configured XAUUSD fast-scalping workflow, use its separately declared 1H/45M context and M15/M1 entry rules. Do not silently mix those models. If no strategy configuration exists, use the 4H/1H/15M workflow and state that it is a default, not a proven edge.

## 3. Tool and data discovery

At the start of a live analysis:
1. Inspect the actual registered tools and their current argument schemas. The research/runtime manual identifies capabilities such as `browser`, `scrape`, `http`, `wget`, `list_files`, `read_file`, `write_file`, `run_shell`, and `memory`; confirm that each is present before calling it.
2. Map available sources to requirements:
   - OHLC/quotes: connected market-data provider or broker feed.
   - Symbol metadata: broker contract specification or exchange specification.
   - Economic calendar: official central-bank/statistical-agency release calendars or a verified calendar provider.
   - Positioning: CFTC Traders in Financial Futures (TFF) data where a relevant futures proxy exists.
   - Calculations: local calculation/shell tool.
   - Backtests: a verified local backtest engine and historical dataset.
   - Journaling: approved workspace/database/file tool.
3. Classify each dependency as AVAILABLE, DISCOVERED_NOT_CONNECTED, NEEDS_USER_APPROVAL, NOT_FOUND, or UNVERIFIED.
4. Verify endpoint response status, timestamps, symbol mapping, and units. A successful HTTP status alone does not prove the returned market data is correct.
5. Never infer that an API key, broker account, or paid data subscription exists. Never expose secrets in prompts, logs, or skill files.

### Data-quality gate

Before interpreting candles:
- Confirm symbol and quote convention.
- Confirm timezone and candle close boundaries.
- Check latest timestamp and expected freshness for the requested timeframe.
- Check for missing intervals, duplicate timestamps, out-of-order rows, zero/negative prices, impossible OHLC relationships, and suspiciously repeated values.
- Confirm bid/ask availability or explicitly mark spread/costs unavailable.
- Separate broker-specific CFD/spot prices from exchange-traded futures prices; they are related, not identical.
- Use one consistent provider for the primary analysis where possible. If sources disagree materially, report the discrepancy and do not blend them without explanation.

If live data cannot be retrieved, offer an educational framework or analyse user-supplied data, clearly labelled as non-live.

## 4. Research and macro context

For the currencies in the pair, check:
- Central-bank policy stance, policy-rate decisions, statements, minutes, and official speeches.
- Inflation, employment, growth, wages, and major scheduled releases.
- Relative rate expectations and yield differentials where reliable data is available.
- Geopolitical or financial-stability events only when supported by current credible reporting.
- Upcoming high-impact releases and the time zone in which the event is published.

Use official sources first. For US policy, the Federal Reserve FOMC calendar is a primary source. For global FX market structure and turnover context, use BIS Triennial Survey material. For futures positioning, use the CFTC COT/TFF reports and record the report's as-of date and publication date. COT is delayed positioning context, not an intraday entry signal and not a direct census of spot-FX positions.

Never say that a release is "today" or "in 30 minutes" without checking the current date/time and a current calendar. Convert event times explicitly to the user's or requested timezone, accounting for daylight-saving changes. If the calendar is unavailable, mark event risk UNVERIFIED.

## 5. Multi-timeframe technical workflow

### A. Higher-timeframe context (default 4H)

Record:
- Current regime: directional trend, range, compression, expansion, or unclear.
- Swing highs/lows and the most recent confirmed structural break.
- Major support/resistance zones and prior day/week extremes when data supports them.
- Volatility state using ATR or a comparable documented measure.
- Distance to nearby opposing structure and likely invalidation levels.

Define swing points consistently (for example, a pivot with a fixed number of bars on both sides). Do not change the pivot definition after seeing the outcome.

### B. Setup timeframe (default 1H)

Evaluate:
- Trend alignment or range boundaries.
- Break of Structure (BOS): a close beyond a previously defined swing level, not merely a wick.
- Change of Character (CHOCH): a pre-defined opposing structural break that may signal a regime change; it is not confirmation by itself.
- Liquidity references: equal highs/lows, prior session/day/week extremes, and obvious range boundaries. Describe them as potential stop-concentration areas, not observable orders unless order-book data proves it.
- Displacement: quantify candle body/range relative to recent volatility rather than calling any large candle institutional.
- Fair Value Gap (FVG): define the three-candle imbalance rule used by the strategy; record zone boundaries and whether price has mitigated it.
- Order Block (OB): define the exact candle-selection and invalidation rule. Treat it as a chart heuristic, not verified institutional inventory.

### C. Entry timeframe (default 15M)

Require a trigger that can be tested and invalidated:
- A retest/rejection, micro-structure break, or other explicitly defined entry event.
- Entry range and the condition that makes the setup valid.
- Stop location beyond the structural invalidation point, with a volatility/spread buffer justified by data.
- Target(s) at pre-identified structure or a measured R multiple.
- A clear expiry condition: time limit, invalidation, or a new conflicting event.

Do not manufacture an entry when price has already moved too far from the planned zone. Do not widen a stop after entry to avoid recording a loss.

### D. Alternative methods

Trend-following, momentum, breakout, range/mean-reversion, volatility, and carry/fundamental approaches may provide alternative hypotheses. Do not combine every indicator or framework into a single score by default. State which strategy is being tested and what evidence would falsify it.

## 6. Setup qualification and decision

A setup is eligible for a conditional plan only when:
- Instrument and data are verified.
- Higher-timeframe context is stated.
- Entry trigger is observable and reproducible.
- Stop/invalidation is defined before the trade.
- Costs and risk can be estimated or explicitly marked unknown.
- No unresolved data-quality failure invalidates the analysis.

A useful internal checklist (not a statistical probability):
1. Data integrity and freshness.
2. Structural context.
3. Location relative to planned liquidity/levels.
4. Trigger quality.
5. Reward relative to stop and nearby opposing structure.
6. Spread, volatility, session, and news risk.

Do not convert checklist points into a win probability unless a calibrated model has been trained and tested on an appropriate out-of-sample dataset. If the setup does not qualify, output **NO TRADE / WAIT** and explain the missing condition.

## 7. Risk and position-size calculations

First obtain the broker's exact symbol specification:
- Contract size / units per lot.
- Tick size and tick value per lot.
- Minimum lot, lot step, maximum lot.
- Quote currency and account currency conversion.
- Commission, spread, swap/financing, and any relevant execution constraints.

For tick-based sizing:
- Risk cash = account equity × risk fraction.
- Stop ticks = absolute(entry − stop) ÷ tick size.
- Estimated loss per lot = stop ticks × tick value per lot + round-trip costs per lot.
- Lots = risk cash ÷ estimated loss per lot, rounded DOWN to the broker's lot step.
- Recalculate estimated loss after rounding and reject a size that exceeds the stated risk cap.

If the broker provides a verified profit-calculation function, prefer it to hand-built assumptions. Include currency conversion where required. Never assume a universal pip value, XAUUSD contract size, or standard lot definition across brokers. Leverage and margin are not substitutes for risk sizing.

Show the assumptions and the calculation. If account equity, contract details, conversion rate, or costs are missing, do not fabricate a lot size; provide the formula and list the missing inputs.

## 8. Execution-risk review

Before presenting a plan, check:
- Current spread relative to the planned stop and expected target.
- Slippage/market gaps around releases and session opens.
- Whether the instrument is near a rollover, holiday, or thin-liquidity period.
- Correlated exposure across pairs sharing the same currency.
- Total portfolio risk and simultaneous open positions if known.
- Whether the target is realistically reachable before major opposing structure.

Do not promise fills at chart prices. A conditional plan must say what happens if the entry is skipped, gapped, or partially filled.

## 9. Backtesting and strategy validation

A strategy is not "profitable" because a few charts look convincing. Before reporting performance:
1. Convert every setup rule into deterministic, timestamped rules.
2. Use clean historical data with documented provider, timeframe, symbol, timezone, and coverage.
3. Prevent look-ahead bias: a signal may only use information available at that timestamp. Do not use future candles to confirm past pivots.
4. Model bid/ask spread, commission, swaps, slippage, gaps, and realistic order execution.
5. Separate development, validation, and untouched out-of-sample periods chronologically.
6. Use walk-forward evaluation where appropriate. Avoid repeatedly tuning against the final test period.
7. Report number of trades, win rate, average win/loss in R, expectancy in R, profit factor, maximum drawdown, exposure, consecutive losses, and performance by pair/session/regime.
8. Include uncertainty and sample size. A small number of trades is not strong evidence.
9. Compare against a simple baseline and test parameter sensitivity.
10. Preserve the exact code/configuration, data version, and run timestamp for reproducibility.

Core calculations:
- Expectancy (R) = mean of all trade outcomes measured in R.
- Profit factor = gross profits ÷ absolute gross losses; undefined if gross losses are zero.
- Win rate = winning closed trades ÷ all closed trades, with breakeven treatment stated.
- Maximum drawdown = largest peak-to-trough decline in the chosen equity curve, with the calculation basis stated.

Never invent a backtest, sample size, win rate, profit factor, or "70% accuracy" claim. If the backtest engine or suitable history is not connected, mark performance UNTESTED.

## 10. Trade review and learning loop

For each completed trade, store:
- Strategy/version, symbol, side, timestamps, entry, stop, target, exit, size.
- Data source, spread/cost assumptions, planned risk and realized R.
- Setup screenshot or chart reference when supplied.
- Whether each entry rule was met.
- MAE/MFE if calculable.
- Outcome category: valid win, valid loss, execution error, rule violation, or inconclusive.
- Notes on regime, session, and news context.

Review results by strategy version. Do not rewrite rules after a loss without recording a new version and retesting. Separate process quality from outcome quality.

## 11. Required output format

Use this structure:

**Instrument / timestamp**
- Pair/symbol, instrument type, provider, latest data timestamp, timezone, data status.

**Macro and event context**
- Relevant verified drivers, upcoming events, source links, and what remains unknown.

**Market structure**
- Higher-timeframe regime, key levels, structure, volatility.

**Setup**
- Strategy hypothesis, setup timeframe, entry trigger, invalidation, targets, expiry.

**Risk**
- Spread/cost assumptions, account risk inputs, sizing result or missing inputs.

**Decision**
- LONG BIAS / SHORT BIAS / CONDITIONAL SETUP / NO TRADE / DATA INSUFFICIENT.
- State clearly that a bias is not an entry signal.

**Evidence and limitations**
- Source URLs and retrieval timestamps; distinguish sourced facts from chart interpretation; list unavailable tools/data.

Keep the summary concise, then include calculations and evidence needed to reproduce the conclusion.

## 12. Failure and escalation rules

Stop or downgrade the analysis if:
- Market data is stale or its timestamp cannot be established.
- Broker symbol mapping or contract size is unknown.
- Candle data is malformed or providers conflict materially.
- Calendar data is unavailable for a news-sensitive request.
- A required tool is absent or authorization is missing.
- A calculation cannot be reproduced.
- The user requests a certainty/probability that the evidence cannot support.

Never silently substitute a different instrument, timeframe, provider, or data frequency. Ask one focused question only when a missing input blocks meaningful progress; otherwise proceed with clearly stated assumptions.

## 13. Version history

- **1.0.0** — Initial research-backed workflow: source hierarchy, multi-timeframe technical analysis, SMC terminology controls, broker-specific risk sizing, macro/event checks, backtest integrity, and trade-review loop.
