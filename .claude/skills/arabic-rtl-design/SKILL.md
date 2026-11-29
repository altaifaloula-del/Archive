---
name: arabic-rtl-design
description: Arabic RTL and English LTR implementation standards — dir/lang handling, logical CSS, bidi isolation of numbers, codes and filenames, Arabic typography, mirroring rules, Hijri/Gregorian dates, and translation workflow. Use when building or reviewing any bilingual screen, fixing scrambled mixed Arabic/English text, adding a language toggle, or formatting dates and numbers.
---

# Arabic RTL Design

Arabic is the primary language. English is a full peer, not an afterthought.

## Standards

1. **Document direction:** set `<html lang="ar" dir="rtl">` or `lang="en" dir="ltr"`. Switch both together, before first paint, from `localStorage['mk-lang']`.
2. **Logical CSS only:** `margin-inline-start`, `padding-inline`, `inset-inline-end`, `border-inline-start`, `text-align:start`. Grid and flex follow `dir` automatically.
3. **Bidi isolation:** wrap every LTR fragment inside RTL text in `<bdi>`, or give it `unicode-bidi:isolate`. That covers numbers with signs, dates, invoice and account codes, file names, emails, IBANs, VAT numbers and English product names. Without it, `ملف.pdf` or `-50` renders scrambled.
4. **Inputs for LTR data** (amounts, codes, IBAN, email, phone) use `dir="ltr"` with `text-align:start` (class `mk-input--ltr`).
5. **Mirroring:** mirror directional icons (back and forward arrows, chevrons, progress, undo and redo). Do **not** mirror media controls, clocks, checkmarks, charts' numeric axes, logos, or icons showing real-world objects.
6. **Numerals:** default to Western digits (0–9) for financial data, which is the Saudi business norm and what ZATCA and banks use. Offer Arabic-Indic digits only as a preference. Format with `Intl.NumberFormat('ar-SA-u-nu-latn')`.
7. **Dates:** `ar-SA` defaults to the **Hijri (Umm al-Qura)** calendar in `Intl`. For accounting, force Gregorian with `ar-SA-u-ca-gregory-nu-latn` and show Hijri as a secondary value when required. Use local dates, never `toISOString().slice(0,10)`, which is UTC and is wrong between 00:00 and 03:00 in Riyadh.
8. **Typography:** IBM Plex Sans Arabic for body text and Readex Pro for display. Line-height ≥ 1.6 for Arabic. Never use letter-spacing on Arabic, because it breaks joining. Never use italic Arabic. Minimum 14px.
9. **Strings:** no concatenation that assumes word order. Use whole-sentence templates per language: `` `إرسال ${n} ملف` `` against `` `Send ${n} file${n>1?'s':''}` ``. Handle Arabic plural forms (1, 2, 3–10, 11+) for counts where it matters.

## Procedure: making a screen bilingual

1. Extract every visible string, `aria-label`, `placeholder`, `title` and JS message into an `I18N = {ar:{…}, en:{…}}` dictionary keyed by meaning.
2. Replace literals with `t('key')`. Mark static nodes with `data-i18n="key"`.
3. Add a toggle that sets `lang` and `dir`, persists the choice, and re-renders dynamic content.
4. `grep` the CSS for `left|right` and convert it to logical properties.
5. Wrap mixed-direction values in `<bdi>`.
6. Test AR and EN at 390px and 1280px (see `ui-testing`).

## Checklist

- [ ] `lang` and `dir` are set and switch together
- [ ] No physical `left` or `right` in the CSS
- [ ] Codes, numbers, dates and file names are isolated
- [ ] LTR inputs use `dir="ltr"`
- [ ] Directional icons mirror; other icons do not
- [ ] Dates are local and Gregorian for accounting
- [ ] No hard-coded string is left in the JS (`grep -nP '[\x{0600}-\x{06FF}]' *.js`)
- [ ] English strings reviewed for natural phrasing, not literal translation

See `references/bidi-cheatsheet.md`.
