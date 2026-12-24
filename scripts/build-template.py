"""元の集金管理台帳(.xlsx)から、書式・数式・基本データを残して入力行だけ空にしたテンプレートを作る。
使い方: python scripts/build-template.py 元ファイル.xlsx template/ledger.xlsx [店舗一覧.txt]
3つ目を付けると、メモ帳の台帳で使う店舗の一覧(番号<タブ>店舗名)も書き出す"""
import html, re, sys, zipfile

FIRST, LAST = 8, 1374
CELL = re.compile(r'<c r="([A-Z]+)(\d+)"([^>]*?)(?:/>|>(.*?)</c>)', re.S)


def clean(m):
    col, row, attrs, body = m[1], int(m[2]), m[3], m[4] or ''
    formula = re.search(r'<f\b.*?</f>|<f\b[^>]*/>', body, re.S)
    untyped = re.sub(r'\s+t="\w+"', '', attrs)
    if formula:  # 計算結果のキャッシュは捨てて、開いたときに再計算させる
        # 行全体の参照 $1:$1048576 はGoogleスプレッドシートの行数を超えるため、同じ表の他の行と同じ $A:$N に揃える
        f = formula[0].replace('基本データ!$1:$1048576', '基本データ!$A:$N')
        return f'<c r="{col}{row}"{untyped}>{f}</c>'
    if FIRST <= row <= LAST and col != 'A':
        return f'<c r="{col}{row}"{untyped}/>'
    return m[0]


def sheet_path(zin, name):
    book = zin.read('xl/workbook.xml').decode()
    rid = re.search(rf'<sheet name="{name}"[^>]*r:id="(\w+)"', book)[1]
    rels = zin.read('xl/_rels/workbook.xml.rels').decode()
    rel = next(r for r in re.findall(r'<Relationship [^>]*>', rels) if f'Id="{rid}"' in r)
    return 'xl/' + re.search(r'Target="([^"]+)"', rel)[1]


def stores(zin):
    text = lambda s: html.unescape(''.join(re.findall(r'<t\b[^>]*>([^<]*)</t>', re.sub(r'<rPh\b.*?</rPh>', '', s, flags=re.S))))
    shared = [text(s) for s in re.findall(r'<si>(.*?)</si>', zin.read('xl/sharedStrings.xml').decode(), re.S)]
    rows = {}
    for m in CELL.finditer(zin.read(sheet_path(zin, '基本データ')).decode()):
        value = re.search(r'<v>([^<]*)</v>', m[4] or '')
        if m[1] in 'AB' and int(m[2]) >= 3 and value:
            rows.setdefault(int(m[2]), {})[m[1]] = shared[int(value[1])] if 't="s"' in m[3] else html.unescape(value[1])
    return [f"{r['A']}\t{r['B'].strip()}" for _, r in sorted(rows.items()) if len(r) == 2]


src, dst = sys.argv[1:3]
if len(sys.argv) > 3:
    with zipfile.ZipFile(src) as zin, open(sys.argv[3], 'x', encoding='utf-8-sig', newline='\r\n') as out:
        out.write('\n'.join(stores(zin)))
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
    book = zin.read('xl/workbook.xml').decode()
    sheet = sheet_path(zin, '集金一覧表')
    for name in zin.namelist():
        data = zin.read(name)
        if name == sheet:
            xml = CELL.sub(clean, data.decode())
            xml = xml.replace('topLeftCell="H64"', 'topLeftCell="H8"')
            xml = re.sub(r'activeCell="A69" sqref="[^"]*"', 'activeCell="H8" sqref="H8"', xml)
            left = [m[1] + m[2] for m in CELL.finditer(xml)
                    if FIRST <= int(m[2]) <= LAST and m[1] != 'A' and '<v>' in (m[4] or '')]
            assert not left, f'入力データが残っています: {left[:5]}'
            data = xml.encode()
        elif name == 'xl/workbook.xml':
            data = re.sub(r'<calcPr [^>]*/>', '<calcPr calcId="144525" fullCalcOnLoad="1"/>', book).encode()
        zout.writestr(name, data)
print('作成しました:', dst)
