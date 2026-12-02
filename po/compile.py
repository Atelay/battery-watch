#!/usr/bin/python3
"""Compile po/*.po into <target>/<language>/LC_MESSAGES/battery-watch.mo.

Uses only the Python standard library, so a build needs no gettext tools.
"""
import ast
import pathlib
import struct
import sys

PO_DIR = pathlib.Path(__file__).resolve().parent


def parse(text):
    """Return {msgid: msgstr}; plural entries use the NUL-joined .mo form."""
    entries, entry, field = {}, {}, None

    def flush():
        if 'msgid' in entry:
            key = entry['msgid']
            if 'msgid_plural' in entry:
                key += '\0' + entry['msgid_plural']
                forms = sorted((k for k in entry if k.startswith('msgstr[')),
                               key=lambda k: int(k[7:-1]))
                value = '\0'.join(entry[k] for k in forms)
            else:
                value = entry.get('msgstr', '')
            if value.strip('\0'):
                entries[key] = value
        entry.clear()

    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        if not line.startswith('"'):
            field, _, line = line.partition(' ')
            if field == 'msgid':
                flush()
            entry[field] = ''
        entry[field] += ast.literal_eval(line)
    flush()
    return entries


def to_mo(entries):
    items = sorted((k.encode(), v.encode()) for k, v in entries.items())
    ids = strs = b''
    offsets = []
    for key, value in items:
        offsets.append((len(key), len(ids), len(value), len(strs)))
        ids += key + b'\0'
        strs += value + b'\0'
    start = 28 + 16 * len(items)
    head = struct.pack('<7I', 0x950412de, 0, len(items), 28, 28 + 8 * len(items), 0, start)
    keys = b''.join(struct.pack('<2I', kl, start + ko) for kl, ko, _, _ in offsets)
    vals = b''.join(struct.pack('<2I', vl, start + len(ids) + vo) for _, _, vl, vo in offsets)
    return head + keys + vals + ids + strs


def main(target):
    for path in sorted(PO_DIR.glob('*.po')):
        out = pathlib.Path(target, path.stem, 'LC_MESSAGES')
        out.mkdir(parents=True, exist_ok=True)
        (out / 'battery-watch.mo').write_bytes(to_mo(parse(path.read_text('utf-8'))))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: compile.py <locale directory>')
    main(sys.argv[1])
