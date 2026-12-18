# Forex Analysis Skill — Research References

These references inform the workflow. Re-check current pages and publication dates whenever performing live analysis; a saved reference is not a substitute for current data.

## Primary market structure and data

1. **Bank for International Settlements (BIS), 2025 Triennial Central Bank Survey**
   - https://www.bis.org/publications/triennial-central-bank-survey-foreign-exchange-and-over-the-counter-otc-derivatives-markets-2025
   - Supports: scope and methodology of the global FX/OTC derivatives turnover survey. The survey is periodic market-structure context, not a live quote or directional signal.
   - Related data portal: https://data.bis.org/topics/DER
   - FAQ: https://data.bis.org/faq

2. **Commodity Futures Trading Commission (CFTC), Commitments of Traders**
   - https://www.cftc.gov/MarketReports/CommitmentsofTraders/index.htm
   - Supports: report definitions, reporting basis, categories, release timing, and limitations.
   - TFF explanatory material and report access are available from the CFTC COT pages. COT is futures positioning data and is delayed; it is not a direct representation of all spot-FX participants or a standalone trading signal.
   - Public reporting environment/API guidance: https://www.cftc.gov/MarketReports/CommitmentsofTraders/ExplanatoryNotes/index.htm

3. **CME Group, FX Product Guide**
   - https://www.cmegroup.com/markets/fx/fx-product-guide
   - Supports: exchange-traded FX futures contract size, tick, settlement and product specifications. Use the exact current contract page for calculations; do not transfer futures specifications to a broker's OTC/CFD symbol.
   - Micro FX specifications: https://www.cmegroup.com/markets/microsuite/fx
   - Micro FX contract/pricing education: https://www.cmegroup.com/education/courses/cme-institute-live-micro-fx-futures/micro-fx-futures-contract-specifications-and-futures-contract-pricing

## Official macro-event source

4. **Federal Reserve, FOMC calendars and information**
   - https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
   - Supports: scheduled FOMC meeting dates, statements, minutes and linked policy materials. Check the live calendar for current dates and updates.

## Research interpretation notes

- BIS turnover statistics describe market activity and structure over a defined survey period; they do not reveal a guaranteed entry or the exact liquidity available at a retail broker.
- CFTC positioning is reported with a lag and uses defined trader categories. It should be used as broad positioning context, not as proof of current spot positioning.
- CME futures specifications are exchange-specific. Spot FX/CFD brokers can use different contract sizes, tick values, trading hours, spreads, swaps and symbol suffixes.
- BOS, CHOCH, FVG, order blocks, liquidity sweeps and Wyckoff labels are strategy-defined chart concepts. Their definitions vary among practitioners; the skill therefore requires explicit rules and empirical validation rather than presenting them as settled market facts.
- The skill does not claim any strategy has a positive expectancy until an independently reproducible, cost-aware out-of-sample test demonstrates it.
