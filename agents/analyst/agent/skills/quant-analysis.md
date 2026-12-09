---
description: Reproducible quantitative analysis (forecasts, growth rates, distributions, comparisons) with sandboxed Python or JavaScript.
---

# Quantitative analysis checklist

Use this for any forecast, rate, distribution, or comparison.

1. **Frame.** Write the question, the unit of the answer, and the time window. List every input with its source ("given in the message" or "assumed").
2. **Record inputs.** Save them to `/workspace/inputs.json` so the run is reproducible.
3. **Compute in the sandbox.** Prefer `python3` with the standard library:

   ```sh
   python3 - <<'PY'
   import json, statistics
   data = json.load(open("/workspace/inputs.json"))
   series = data["series"]
   growth = [(b - a) / a for a, b in zip(series, series[1:])]
   print(json.dumps({
       "mean_growth": statistics.fmean(growth),
       "stdev_growth": statistics.stdev(growth) if len(growth) > 1 else 0.0,
   }))
   PY
   ```

   Use `js-exec` when the data is already JavaScript-shaped. There is no network and no third-party packages.
4. **Check.** Recompute one number by a second route, such as a hand calculation or the other language. Flag any input that dominates the result.
5. **Report.**
   - Result with unit, then a range when inputs are uncertain (for example mean ± 1 standard deviation of the growth rate).
   - Method in two or three lines.
   - Assumptions and how much each one moves the result.
   - The script you ran.

Never fabricate data points. If the series is too short to support a forecast (fewer than three points), say so and give the simple rate instead.
