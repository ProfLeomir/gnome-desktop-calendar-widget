#!/usr/bin/env python3
import configparser
import glob
import hashlib
import json
import os
import re
import sqlite3
import sys

PALETTE = [
    '#7986cb',  # Lavender
    '#33b679',  # Sage
    '#8e24aa',  # Grape
    '#e67c73',  # Flamingo
    '#f6bf26',  # Banana
    '#f4511e',  # Tangerine
    '#039be5',  # Peacock
    '#616161',  # Graphite
    '#3f51b5',  # Blueberry
    '#0b8043',  # Basil
    '#d50000',  # Tomato
]


def load_sources():
    sources = {}
    home = os.path.expanduser('~')
    patterns = [
        os.path.join(home, '.config/evolution/sources/*.source'),
        os.path.join(home, '.cache/evolution/sources/*.source'),
    ]
    for pat in patterns:
        for path in glob.glob(pat):
            uid = os.path.splitext(os.path.basename(path))[0]
            cfg = configparser.ConfigParser(interpolation=None)
            try:
                cfg.read(path, encoding='utf-8')
            except Exception:
                continue
            name = cfg.get('Data Source', 'DisplayName', fallback='')
            color = cfg.get('Calendar', 'Color', fallback='')
            if uid not in sources or color:
                sources[uid] = {'name': name, 'color': color}
    return sources


def unfold_ical(text):
    return re.sub(r'\r?\n[ \t]', '', text)


def unescape_ical(val):
    return (
        val.replace('\\n', '\n')
        .replace('\\N', '\n')
        .replace('\\,', ',')
        .replace('\\;', ';')
        .replace('\\\\', '\\')
    )


def parse_vevent(raw):
    unfolded = unfold_ical(raw)
    result = {'description': '', 'location': '', 'color': '', 'summary': ''}
    in_valarm = False
    for line in unfolded.splitlines():
        upper = line.strip().upper()
        if upper == 'BEGIN:VALARM':
            in_valarm = True
            continue
        if upper == 'END:VALARM':
            in_valarm = False
            continue
        if in_valarm or ':' not in line:
            continue
        key_part, val = line.split(':', 1)
        key = key_part.split(';', 1)[0].upper()
        if key == 'DESCRIPTION':
            result['description'] = unescape_ical(val)
        elif key == 'LOCATION':
            result['location'] = unescape_ical(val)
        elif key == 'SUMMARY':
            result['summary'] = unescape_ical(val)
        elif key in ('COLOR', 'X-GOOGLE-CALENDAR-COLOR'):
            result['color'] = val.strip()
    return result


def pick_color(event_color, source_color, seed):
    if event_color and event_color.startswith('#'):
        return event_color
    if source_color and source_color.startswith('#'):
        return source_color
    idx = int(hashlib.md5(seed.encode('utf-8')).hexdigest(), 16) % len(PALETTE)
    return PALETTE[idx]


def lookup(target_uid='', target_summary=''):
    home = os.path.expanduser('~')
    sources = load_sources()
    dbs = glob.glob(os.path.join(home, '.cache/evolution/calendar/*/cache.db'))

    # Match by UID first, then by summary
    best = None
    for db_path in dbs:
        src_uid = os.path.basename(os.path.dirname(db_path))
        src = sources.get(src_uid, {})
        try:
            con = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
            cur = con.cursor()
            rows = []
            if target_uid:
                # GNOME Shell CalendarServer id may be "source_uid\nical_uid" or just "ical_uid"
                clean_uid = target_uid.splitlines()[-1].strip()
                rows = cur.execute(
                    'SELECT ECacheUID, ECacheOBJ FROM ECacheObjects WHERE ECacheUID = ? LIMIT 1',
                    (clean_uid,),
                ).fetchall()
            if not rows and target_summary:
                rows = cur.execute(
                    'SELECT ECacheUID, ECacheOBJ FROM ECacheObjects WHERE ECacheOBJ LIKE ? LIMIT 5',
                    (f'%{target_summary[:40]}%',),
                ).fetchall()
            con.close()
        except Exception:
            continue

        for uid, obj in rows:
            parsed = parse_vevent(obj or '')
            if target_summary and not target_uid and target_summary.lower() not in parsed['summary'].lower():
                continue
            color = pick_color(parsed['color'], src.get('color', ''), uid or target_summary)
            best = {
                'uid': uid,
                'summary': parsed['summary'],
                'description': parsed['description'],
                'location': parsed['location'],
                'calendarName': src.get('name', ''),
                'color': color,
            }
            return best
    return best or {}


if __name__ == '__main__':
    uid_arg = sys.argv[1] if len(sys.argv) > 1 else ''
    sum_arg = sys.argv[2] if len(sys.argv) > 2 else ''
    print(json.dumps(lookup(uid_arg, sum_arg), ensure_ascii=False))
