#!/usr/bin/env python3
"""Build the GitHub Pages site and an hourly static ERP data bundle."""
import argparse
import datetime as dt
import faulthandler
import hashlib
import json
import math
import pathlib
import re
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
DASHBOARD = ROOT / "begd"
WINDOW_DAYS = 14

sys.path.insert(0, str(SCRIPTS))
import server
from import_report import parse_report
from energy_curve import energy_curve_cache_current
from p1_sections import p1_sections_cache_current
from trends import build_trends, extract_trend_workbook
from operational_events import build_event_log, event_cache_current
from entity_history import write_entity_history


def timed(label, operation, *args, **kwargs):
    started = time.monotonic()
    print(f"Build: starting {label}", flush=True)
    try:
        return operation(*args, **kwargs)
    finally:
        print(f"Build: exited {label} after {time.monotonic() - started:.1f}s", flush=True)


def attach_forecasts(records, reports_by_id, current_day, cache_dir, refresh_pgcb=False):
    """Keep realtime forecasts independent of the report selected in the browser."""
    from daily_forecast import prepare_forecasts
    today = current_day.get('today_date')
    if not isinstance(today, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', today):
        current_day['pgcb_forecast'] = None
        current_day['independent_forecast'] = dict(status='unavailable', reason='Missing operating date')
        return {}
    forecasts = timed("live forecast preparation and historical forecast recovery", prepare_forecasts,
                      records, current_day, cache_dir, train_missed=False,
                      backfill_cache=cache_dir.with_name('forecast-backfill'))
    current_day['independent_forecast'] = forecasts[today]
    # Expose previously issued curves with dated ERP actuals without changing
    # their immutable forecast files. The browser never borrows another day.
    from daily_forecast import VERSION, valid_forecast
    history = dict(forecasts)
    for path in (cache_dir/VERSION).glob('*.json'):
        try:
            value=json.loads(path.read_text())
            if valid_forecast(value,path.stem):history[path.stem]=value
        except (OSError,ValueError,TypeError):
            pass
    from pgcb_forecast import collect_comparisons
    scenarios, generation_demand, generation_demand_sources = timed(
        "Power Grid forecast comparison", collect_comparisons, reports_by_id, today, refresh_pgcb)
    current_day['pgcb_forecast'] = scenarios.get(today)
    fields=('version','status','date','issued_at','target_basis','models','hourly','input_cutoff_date','max_actual_input_date','publication_kind')
    ready_history={day:value for day,value in history.items() if valid_forecast(value,day)}
    yesterday = (dt.date.fromisoformat(today)-dt.timedelta(days=1)).isoformat()
    baseline_date = (dt.date.fromisoformat(today)-dt.timedelta(days=2)).isoformat()
    dates=sorted(set(history)|set(scenarios)|set(generation_demand)|{today, yesterday, baseline_date})[-35:]
    # Actuals are display data, not model inputs. Refresh yesterday even when
    # every forecast is cached, or model preparation failed before ERP loading.
    from erp_history import load_range
    actuals, actual_errors = {}, {}
    start = max(min(dates), (dt.date.fromisoformat(today)-dt.timedelta(days=34)).isoformat())
    end = (dt.date.fromisoformat(today)-dt.timedelta(days=1)).isoformat()
    for kind in ('demand','generation'):
        try:
            manifest = timed(f"forecast {kind} actuals {start} to {end}", load_range,
                             kind, start, end, cache_dir) if start <= end else {}
            actuals[kind] = manifest.get('days', {})
            actual_errors[kind] = manifest.get('failures', {})
        except Exception as error:
            actual_errors[kind] = {'refresh': f'{type(error).__name__}: {error}'}
            path = cache_dir/'erp-history'/kind/'manifest.json'
            try: actuals[kind] = json.loads(path.read_text())['days']
            except (OSError, ValueError, KeyError, TypeError): actuals[kind] = {}
    # Today's generation-side demand can be unavailable even when substation
    # demand is live. Never substitute one measurement basis for the other.
    if refresh_pgcb and today in scenarios:
        try:
            manifest = timed(f"generation-side demand {today}", load_range,
                             'generation_demand', today, today, cache_dir)
            generation_demand[today] = manifest.get('days', {}).get(today, [])
            generation_demand_sources[today] = dict(basis='ERP generation side', source_url=manifest.get('source'))
            actual_errors['generation_demand'] = manifest.get('failures', {})
        except Exception as error:
            actual_errors['generation_demand'] = {today: str(error)}
    current_day['generation_side_demand_hourly'] = generation_demand.get(today, [])
    current_day['generation_side_demand_source'] = generation_demand_sources.get(today)
    current_day['forecast_actual_errors'] = actual_errors
    from erp_history import complete, HOURS
    baseline = actuals['demand'].get(baseline_date, [])
    if complete(baseline, 'demand'):
        by_hour = {row['time']: row['demand_mw'] for row in baseline}
        current_day['intraday_demand_baseline'] = dict(
            date=today, source_date=baseline_date,
            rows=[dict(time=hour, demand_forecast_mw=by_hour[hour]) for hour in HOURS])
    current_day['forecast_history']={day:dict(forecast={k:ready_history[day].get(k) for k in fields} if day in ready_history else None,
        demand_hourly=actuals['demand'].get(day,[]),
        generation_hourly=[dict(time=r['time'],total_mw=r.get('generation_mw')) for r in actuals['generation'].get(day,[])],
        generation_side_demand_hourly=generation_demand.get(day, []),
        generation_side_demand_source=generation_demand_sources.get(day),
        forecast_error=history.get(day,{}).get('reason'),
        pgcb_forecast=scenarios.get(day)) for day in dates}
    return forecasts


def available_reports():
    started = time.monotonic()

    def fetch_page(page, page_count="?"):
        page_started = time.monotonic()
        print(f"ERP archive: fetching page {page}/{page_count}", flush=True)
        rows, total = server.fetch_listing_page(page)
        print(
            f"ERP archive: page {page} returned {len(rows)} rows "
            f"in {time.monotonic() - page_started:.1f}s",
            flush=True,
        )
        return rows, total

    first_page, total_pages = fetch_page(1)
    if not first_page:
        raise RuntimeError("The ERP archive returned no report rows")
    page_count = server.supported_page_limit(first_page, total_pages)
    records = list(first_page)
    print(f"ERP archive: loaded page 1/{page_count} ({len(first_page)} rows)", flush=True)
    if page_count > 1:
        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = {
                pool.submit(fetch_page, page, page_count): page
                for page in range(2, page_count + 1)
            }
            for completed, future in enumerate(as_completed(futures), start=2):
                page = futures[future]
                rows, _ = future.result()
                records.extend(rows)
                if completed % 10 == 0 or completed == page_count:
                    print(
                        f"ERP archive: loaded {completed}/{page_count} pages "
                        f"({len(records)} rows, {time.monotonic() - started:.1f}s)",
                        flush=True,
                    )
    unique = {row["id"]: row for row in records}
    minimum = dt.date.fromisoformat(server.MIN_SUPPORTED_PUBLISHED_DATE)
    selected = [row for row in unique.values()
                if dt.date.fromisoformat(row["published_date"]) >= minimum]
    selected.sort(key=lambda row: (row["published_date"], int(row["id"])), reverse=True)
    print(
        f"ERP archive: selected {len(selected)} reports in {time.monotonic() - started:.1f}s",
        flush=True,
    )
    return selected


def parse_listing_item(item):
    workbook = server.fetch_bytes(item["download_url"], limit=server.MAX_REPORT_BYTES)
    report = parse_report(workbook, item["name"])
    report.update({
        "report_id": item["id"],
        "report_name": item["name"],
        "published_date": item["published_date"],
        "source_url": item["download_url"],
    })
    return report


def write_data_bundle(output_dir):
    failures = []
    try:
        records = available_reports()
    except Exception as error:
        print(f"Report archive unavailable: {type(error).__name__}: {error}")
        raise RuntimeError("Cannot publish: ERP archive is unavailable; retaining the deployed site") from error

    reports_by_id = {}
    trend_reports = []
    if records:
        latest = max(dt.date.fromisoformat(item["published_date"]) for item in records)
        recent_start = latest - dt.timedelta(days=WINDOW_DAYS - 1)
    else:
        latest = dt.date.today()
        recent_start = dt.date.today() - dt.timedelta(days=WINDOW_DAYS - 1)
    cache_dir = ROOT / ".cache" / "historical-reports"
    cache_dir.mkdir(parents=True, exist_ok=True)

    def load_or_parse(item):
        cache_path = cache_dir / f"{item['id']}.json"
        trend_cache_path = cache_dir / f"{item['id']}-trends.json"
        is_recent = dt.date.fromisoformat(item["published_date"]) >= recent_start
        if not is_recent and cache_path.is_file():
            try:
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                if cached.get("report_id") == item["id"] and energy_curve_cache_current(cached) and p1_sections_cache_current(cached) and event_cache_current(cached, item["published_date"], latest):
                    return cached
            except (OSError, ValueError):
                pass
        if not is_recent and trend_cache_path.is_file():
            try:
                cached = json.loads(trend_cache_path.read_text(encoding="utf-8"))
                if cached.get("report_id") == item["id"] and cached.get("_trends_only") and p1_sections_cache_current(cached) and "temperature_c" in cached.get("summary", {}) and "water_level" in cached and "regions" in cached and event_cache_current(cached, item["published_date"], latest):
                    return cached
            except (OSError, ValueError):
                pass
        try:
            report = parse_listing_item(item)
        except (AssertionError, ValueError, KeyError, TypeError) as error:
            # A plant/region or ancillary-sheet failure must not discard national totals.
            content = server.fetch_bytes(item["download_url"], limit=server.MAX_REPORT_BYTES)
            report = extract_trend_workbook(content, item)
            report['quality_notes'].append(f'Full parser: {type(error).__name__}: {error}')
            trend_cache_path.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            return report
        cache_path.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")),
                              encoding="utf-8")
        return report

    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(load_or_parse, item): item for item in records}
        completed = 0
        started = time.monotonic()
        for future in as_completed(futures):
            item = futures[future]
            try:
                report = future.result()
                trend_reports.append(report)
                if not report.get("_trends_only"):
                    reports_by_id[report["report_id"]] = report
            except Exception as error:
                failures.append(f"{item['published_date']} report {item['id']}: {type(error).__name__}: {error}")
            completed += 1
            if completed % 25 == 0 or completed == len(futures):
                print(
                    f"ERP reports: processed {completed}/{len(futures)} "
                    f"({time.monotonic() - started:.1f}s)",
                    flush=True,
                )

    # A successful deployment must not silently retreat to an older date when
    # fresh workbooks fail parsing (including a trends-only fallback).
    missing_recent = [item for item in records
                      if dt.date.fromisoformat(item["published_date"]) >= recent_start
                      and item["id"] not in reports_by_id]
    if missing_recent:
        details = "; ".join(f"{item['published_date']} (report {item['id']})" for item in missing_recent)
        for report in trend_reports:
            if report.get("_trends_only"):
                print(f"::warning::Report {report['report_id']}: {report.get('quality_notes', [])}")
        raise RuntimeError(f"Cannot publish: recent reports missing from dashboard: {details}. {'; '.join(failures)}")

    reports = [{key: item[key] for key in ("id", "name", "published_date")}
               for item in records if item["id"] in reports_by_id]
    if reports:
        latest_published = max(dt.date.fromisoformat(item["published_date"]) for item in reports)
        recent_start = latest_published - dt.timedelta(days=WINDOW_DAYS - 1)
    recent_ids = {
        item["id"] for item in reports
        if dt.date.fromisoformat(item["published_date"]) >= recent_start
    }
    recent_reports_by_id = {
        report_id: report for report_id, report in reports_by_id.items()
        if report_id in recent_ids
    }

    by_date = {}
    for report_id, report in reports_by_id.items():
        operating_date = report["date"]
        published_date = dt.date.fromisoformat(report["published_date"])
        operating = dt.date.fromisoformat(operating_date)
        score = (abs((published_date - (operating + dt.timedelta(days=1))).days),
                 -int(report_id))
        previous = by_date.get(operating_date)
        if previous is None or score < previous[0]:
            by_date[operating_date] = (score, report_id)

    highest = None
    try:
        highest = timed("ERP maximum generation lookup", server.get_highest_generation_day,
                        listing=records, parsed_reports=reports_by_id)
        recent_reports_by_id[highest["report_id"]] = highest
        by_date[highest["date"]] = ((0, -int(highest["report_id"])), highest["report_id"])
    except Exception as error:
        print(f"Highest-generation comparison unavailable: {type(error).__name__}: {error}")

    try:
        current_day = timed("live ERP readings", server.get_current_day)
    except Exception as error:
        print(f"Current-day readings unavailable: {type(error).__name__}: {error}")
        current_day = {"updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                       "today_date": dt.datetime.now(dt.timezone(dt.timedelta(hours=6))).date().isoformat(),
                       "demand_hourly": [], "generation_hourly": [], "imports": [],
                       "source_dates": {}, "source_urls": [],
                       "error": "ERP readings were unavailable during this build."}

    forecasts = attach_forecasts(records, reports_by_id, current_day, ROOT / '.cache' / 'daily-forecasts', refresh_pgcb=True)
    from erp_history import attach_realtime_history
    timed("recent ERP readings history", attach_realtime_history,
          current_day, ROOT / '.cache' / 'daily-forecasts')
    built_at = dt.datetime.now(dt.timezone.utc).isoformat()
    bundle = {
        "generated_at": built_at,
        "reports": reports,
        "reports_by_id": recent_reports_by_id,
        "reports_by_operating_date": {day: value[1] for day, value in by_date.items()},
        "current_day": current_day,
        "highest_generation": highest,
        "failures": failures,
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    forecast_dir = output_dir / 'daily-forecasts'
    forecast_dir.mkdir(exist_ok=True)
    for day, forecast in forecasts.items():
        (forecast_dir / f'{day}.json').write_text(json.dumps(forecast, allow_nan=False, separators=(',', ':')))
    # Preserve earlier issued forecasts for later scoring; never replace them with a refit.
    from daily_forecast import VERSION, valid_forecast
    for saved in (ROOT / '.cache' / 'daily-forecasts' / VERSION).glob('*.json'):
        try:
            value = json.loads(saved.read_text())
            if valid_forecast(value, saved.stem):
                shutil.copy2(saved, forecast_dir / saved.name)
        except (OSError, ValueError, TypeError):
            pass
    (output_dir / "current-day.json").write_text(
        json.dumps(current_day, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8")
    trends = build_trends(trend_reports, built_at)
    (output_dir / "operational-events.json").write_text(
        json.dumps(build_event_log(trend_reports, built_at, trends["end_date"]), ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8")
    write_entity_history(trend_reports, output_dir / 'entity-history', built_at, trends['end_date'])
    (output_dir / "trends-data.json").write_text(
        json.dumps(trends, ensure_ascii=False,
                   separators=(",", ":")), encoding="utf-8")
    # BPDB costs are independent from the Power Grid workbook archive.
    from bpdb_costs import collect
    costs = timed("BPDB costs", collect, ROOT / ".cache" / "bpdb-costs")
    (output_dir / "costs-data.json").write_text(json.dumps(costs, allow_nan=False, separators=(",", ":")))
    archive_dir = output_dir / "archive"
    archive_dir.mkdir(parents=True, exist_ok=True)
    for report_id, report in reports_by_id.items():
        if report_id not in recent_ids:
            (archive_dir / f"{report_id}.json").write_text(
                json.dumps(report, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8")

    payload = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))
    payload = payload.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    (output_dir / "live-data.js").write_text(
        "window.BEGD_STATIC_DATA=" + payload + ";\n", encoding="utf-8")

    index = (DASHBOARD / "index.html").read_text(encoding="utf-8")
    version = built_at[:19].replace("-", "").replace(":", "") + "Z"
    index = index.replace(
        '<script src="app.js?v=',
        '<script src="live-data.js?build=' + version
        + '"></script><script src="static-api.js?v=current-day-v2"></script>'
        + '<script src="app.js?v=',
        1,
    )
    def version_script(match):
        script = match.group(1)
        asset_version = hashlib.sha256((DASHBOARD / script).read_bytes()).hexdigest()[:16]
        return f'{script}?v={asset_version}'

    index = re.sub(r'([\w-]+\.js)\?v=[^"\s]+', version_script, index)
    (output_dir / "index.html").write_text(index, encoding="utf-8")
    print(f"Built {len(reports)} reports ({len(recent_ids)} recent) and hourly readings at {built_at}")
    if failures:
        print(f"Skipped {len(failures)} report(s): {', '.join(failures)}")


def write_system_loss_bundle(output_dir):
    """Annual Power Division data uses a monthly cache, independent of ERP refreshes."""
    from system_loss import collect
    bundle = collect(ROOT / ".cache" / "system-loss")
    (output_dir / "system-loss-data.json").write_text(
        json.dumps(bundle, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")


def write_news_bundle(output_dir):
    """News collection is independent of workbook and forecast calculations."""
    from grid_news import collect
    news = collect(ROOT / ".cache" / "grid-news", published_url="https://satyakibanik.github.io/Projects/begd/news-data.json")
    (output_dir / "news-data.json").write_text(json.dumps(news, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")


def write_fuel_bundle(output_dir):
    from fuel import collect
    bundle = collect(DASHBOARD / "fuel-data.json", ROOT / ".cache" / "fuel")
    (output_dir / "fuel-data.json").write_text(
        json.dumps(bundle, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", default="_site")
    args = parser.parse_args()
    output = pathlib.Path(args.output_dir).resolve()
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    shutil.copy2(ROOT / "index.html", output / "index.html")
    shutil.copy2(ROOT / "sitemap.xml", output / "sitemap.xml")
    shutil.copytree(DASHBOARD, output / "begd")
    from publication_timing import BUNDLE, CACHE
    if CACHE.is_file():
        shutil.copy2(CACHE, output / "begd" / BUNDLE)
    write_data_bundle(output / "begd")
    write_news_bundle(output / "begd")
    write_fuel_bundle(output / "begd")
    write_system_loss_bundle(output / "begd")


if __name__ == "__main__":
    faulthandler.dump_traceback_later(120, repeat=True)
    try:
        main()
    finally:
        faulthandler.cancel_dump_traceback_later()

