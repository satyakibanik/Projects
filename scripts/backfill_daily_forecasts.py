"""Reconstruct missed dashboard forecasts independently of Pages publishing."""
import argparse
import datetime as dt
import faulthandler
from pathlib import Path

from daily_forecast import CATALOG, prepare_forecasts, shift, valid_forecast


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dates', default='', help='Comma-separated ISO operating dates (default: last three days)')
    parser.add_argument('--cache', type=Path, default=Path('.cache/forecast-backfill'))
    args = parser.parse_args()
    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=6))).date().isoformat()
    try:
        dates = (sorted({dt.date.fromisoformat(day.strip()).isoformat() for day in args.dates.split(',')})
                 if args.dates.strip() else [shift(today, offset) for offset in (3, 2, 1)])
    except ValueError:
        parser.error('Dates must be comma-separated YYYY-MM-DD values')
    lower = max(shift(today, 34), shift(CATALOG['window']['end'], -1))
    if any(not lower <= day < today for day in dates):
        parser.error(f'Dates must be between {lower} and {shift(today, 1)}')

    from build_pages_data import available_reports
    print(f'Backfill targets: {", ".join(dates)}', flush=True)
    results = prepare_forecasts(available_reports(), {'today_date': today}, args.cache, targets=dates)
    missing = []
    for day in dates:
        result = results.get(day, {})
        if valid_forecast(result, day):
            print(f'{day}: {result["publication_kind"]} forecast ready', flush=True)
        else:
            missing.append(f'{day}: {result.get("reason", "forecast missing")}')
    if missing:
        parser.exit(1, 'Forecasts unavailable:\n' + '\n'.join(missing) + '\n')


if __name__ == '__main__':
    faulthandler.dump_traceback_later(120, repeat=True)
    try:
        main()
    finally:
        faulthandler.cancel_dump_traceback_later()
