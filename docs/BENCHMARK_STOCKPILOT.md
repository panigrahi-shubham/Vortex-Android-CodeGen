# Benchmark: 20 planted bugs in StockPilot

StockPilot is a demo app for tests. The benchmark builds it twice: as it is, and as a copy with 20 bugs. Then the same cases run on both, through the MCP server, on an Android emulator.

## Result

Not measured yet. The first full run is under way.

## What it measures, and what it does not

- **No AI takes part.** A script does what an AI program would do: it calls the same tools and compares the answers with expected results that are written down before. So this shows whether Vortex's evidence and rules make a bug visible. It does **not** show whether an AI would think of the right case by itself.
- The person who chose the bugs also wrote the cases. Real bugs are less convenient, so expect fewer finds in your own app.
- **Found** means: the case named the bug in the app with the bugs, and said nothing of the kind about the original app.
- **False alarm** means: anything that a case, `check_screen` or `do_action` called wrong in the original app, and anything that a case without a bug said about the app with the bugs. Real faults of the original app are listed on their own; a person looked at their pictures.
- **Flaky** counts the answer FLAKY of `verify_test`.
- **Vortex was improved with this benchmark.** The first runs showed gaps, such as dialogs that Vortex could not read, about 50 false alarms, and a text box that was too narrow by 2 pixels more than the rule allowed. The rules were then corrected, and the same bugs were used again. So the numbers show that these bugs are found now. They are not a promise for bugs that Vortex has never seen.
- The script opens some screens by their link, which saves time. The questions for approval are answered by the script, and only for the steps that the cases need.

## The bugs and the cases

- The bugs are in [`bench/stockpilot/bugs.ts`](../bench/stockpilot/bugs.ts). They go into a temporary copy. The StockPilot repository is only read, never changed.
- The cases and their expected results are in [`bench/stockpilot/cases.ts`](../bench/stockpilot/cases.ts). The results come from StockPilot's own FAQ, README and coupon texts, not from what the app shows.

## Run it

GitHub runs it on the branch `mcp-server` when something in `bench/` changes: **Actions → StockPilot benchmark**. The report is on the page of the run, with all pictures as a download.

On your own phone, download `stockpilot-apps` from that page and unpack it. **It deletes the data of StockPilot on the phone.** An installed StockPilot from another source must be removed first, because Android does not replace an app that was signed by someone else.

```bash
npm run bench:stockpilot -- --serial YOUR_SERIAL --clean apks/clean.apk --buggy apks/buggy.apk --results benchmark-results
```
