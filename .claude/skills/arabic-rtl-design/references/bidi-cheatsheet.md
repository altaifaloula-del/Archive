# Bidi cheat-sheet

| Problem | Symptom in RTL | Fix |
|---|---|---|
| File name `طيبة_فاتورة.pdf` | Extension jumps to the wrong side | `<bdi dir="auto">` or `unicode-bidi:plaintext` |
| Negative amount `-1,250.00` | Shows as `1,250.00-` | Wrap the number in `<bdi>` with `dir="ltr"` |
| Path `فرع / 2026-11 / نوع` | Segments reorder | Isolate each segment in `<bdi>` |
| Phone `+966 5x` | `+` moves to the end | `<bdi dir="ltr">` |
| Mixed sentence `تم إرسال 3 files` | Word order flips | Do not mix languages; translate the whole sentence |

## Locale strings
```js
const fmtMoney = new Intl.NumberFormat('ar-SA-u-nu-latn',{style:'currency',currency:'SAR'});
const fmtDate  = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn',{dateStyle:'medium'});
const fmtHijri = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn',{dateStyle:'medium'});
function localISODate(d=new Date()){const z=d.getTimezoneOffset()*60000;return new Date(d-z).toISOString().slice(0,10)}
```

## Mirroring
Mirror: ← → ‹ › ⟵, back/next, breadcrumbs separators, progress bars, sliders, undo/redo, list indentation, "send" paper-plane.
Do not mirror: ▶ play, clock, ✓, search magnifier, chart value axes, phone, logos, slashes in dates.
