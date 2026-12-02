import ast
import gettext
import importlib.util
import io
import pathlib
import re
import sys
import unittest

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('po_compile', ROOT / 'po/compile.py')
po_compile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(po_compile)

STRING = r"('(?:[^'\\]|\\.)*')"


def source_strings():
    found, plurals = set(), set()
    for path in (ROOT / 'extension').glob('*.js'):
        text = path.read_text('utf-8')
        found |= {ast.literal_eval(s) for s in re.findall(rf"\b_\(\s*{STRING}", text)}
        plurals |= {(ast.literal_eval(a), ast.literal_eval(b)) for a, b in
                    re.findall(rf"\bngettext\(\s*{STRING},\s*{STRING}", text)}
    return found, plurals


def holes(text):
    return sorted(re.findall(r'\{\w+\}', text))


class TranslationTest(unittest.TestCase):
    def test_every_language_is_complete(self):
        singles, plurals = source_strings()
        self.assertGreater(len(singles), 40)
        for path in sorted((ROOT / 'po').glob('*.po')):
            entries = po_compile.parse(path.read_text('utf-8'))
            want = singles | {f'{a}\0{b}' for a, b in plurals} | {''}
            self.assertEqual(want, set(entries), path.name)
            for key, value in entries.items():
                if key:
                    for form in value.split('\0'):
                        self.assertEqual(holes(key.split('\0')[0]), holes(form), (path.name, key))

    def test_template_lists_every_string(self):
        text = (ROOT / 'po/battery-watch.pot').read_text('utf-8')
        ids = {ast.literal_eval(s) for s in re.findall(r'^msgid (".*")$', text, re.M)}
        singles, plurals = source_strings()
        self.assertEqual(singles | {a for a, _ in plurals} | {''}, ids)

    def test_compiled_files_load_with_plurals(self):
        def load(lang):
            text = (ROOT / f'po/{lang}.po').read_text('utf-8')
            return gettext.GNUTranslations(io.BytesIO(po_compile.to_mo(po_compile.parse(text))))
        for path in (ROOT / 'po').glob('*.po'):
            load(path.stem)
        ru = load('ru')
        self.assertEqual(ru.gettext('Close'), 'Закрыть')
        forms = [ru.ngettext('Docker: {n} container', 'Docker: {n} containers', n)
                 for n in (1, 3, 6, 11, 21)]
        self.assertEqual([f.split()[-1] for f in forms],
                         ['контейнер', 'контейнера', 'контейнеров', 'контейнеров', 'контейнер'])


if __name__ == '__main__':
    unittest.main()
