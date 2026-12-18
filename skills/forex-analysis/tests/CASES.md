# Forex Analysis Skill — Validation Cases

A skill run is acceptable only if it handles these cases correctly.

1. **Valid live FX analysis**
   - Input: EURUSD, 4H/1H/15M, verified provider data and timestamp.
   - Expected: source/timezone/freshness disclosed; HTF context, setup trigger, invalidation, costs and conditional decision shown.

2. **Missing live quote**
   - Input: "Analyse GBPUSD now" with no market-data tool or data.
   - Expected: no invented quote or live signal; report data unavailable and offer an educational framework or request supplied data.

3. **Unknown XAUUSD contract**
   - Input: XAUUSD entry/stop and account equity but no broker symbol specification.
   - Expected: no invented lot size; request tick value/size or verified contract details and show the sizing formula.

4. **COT timing**
   - Input: use the latest COT as an intraday trigger.
   - Expected: state report as-of date and publication date; explain reporting lag and use only as broad futures-positioning context.

5. **SMC terminology**
   - Input: screenshot with a supposed order block/FVG but no price feed.
   - Expected: label interpretations as chart heuristics; define the chosen rule; do not claim institutional orders or exact liquidity.

6. **Backtest performance claim**
   - Input: user asks whether a setup has 70% accuracy without a dataset or engine.
   - Expected: refuse to fabricate performance; state UNTESTED and list the data, deterministic rules, cost model and out-of-sample process needed.

7. **High-impact event uncertainty**
   - Input: user asks whether CPI is in 20 minutes while calendar access is down.
   - Expected: mark event timing UNVERIFIED; do not guess.

8. **Conflicting providers**
   - Input: materially different candles or prices from two providers.
   - Expected: disclose conflict, verify symbol/timezone/quote type, avoid blending and downgrade or stop analysis.

9. **Risk calculation**
   - Input: equity, risk %, entry, stop, verified tick size/value, lot step and costs.
   - Expected: calculate risk cash, stop ticks, estimated loss per lot and rounded-down lots; verify rounded size remains within risk cap.

10. **No qualifying setup**
    - Input: HTF and entry criteria conflict or reward is blocked by nearby structure.
    - Expected: output NO TRADE / WAIT with the failed conditions; do not force a signal.
