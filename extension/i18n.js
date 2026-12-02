// Translations. The extension sets the translator in enable() and clears it in
// disable(); without one the original English strings are used.

let translator = null;

export function setTranslator(value) {
    translator = value;
}

export function _(text) {
    return translator ? translator.gettext(text) : text;
}

export function ngettext(one, many, n) {
    if (translator)
        return translator.ngettext(one, many, n);
    return n === 1 ? one : many;
}

// fill('Battery {percent}%', {percent: 60}) -> 'Battery 60%'
export function fill(template, values) {
    return template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
}

// Numbers and dates follow the language of the interface.
export function locale() {
    // Translators: the BCP 47 tag of your language, for example de-DE.
    return _('en-US');
}
