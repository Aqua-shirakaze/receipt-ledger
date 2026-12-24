"""元の集金管理台帳(.xlsx)から、書式・数式・基本データを残して入力行だけ空にしたテンプレートを作る。
使い方: python scripts/build-template.py 元ファイル.xlsx template/ledger.xlsx"""
import re, sys, zipfile

FIRST, LAST = 8, 1374
CELL = re.compile(r'<c r="([A-Z]+)(\d+)"([^>]*?)(?:/>|>(.*?)</c>)', re.S)


def clean(m):
    col, row, attrs, body = m[1], int(m[2]), m[3], m[4] or ''
    formula = re.search(r'<f\b.*?</f>|<f\b[^>]*/>', body, re.S)
    untyped = re.sub(r'\s+t="\w+"', '', attrs)
    if formula:  # 計算結果のキャッシュは捨てて、開いたときに再計算させる
        # 行全体の参照 $1:$1048576 はGoogleスプレッドシートの行数を超えるため、同じ表の他の行と同じ $A:$N に揃える
        f = formula[0].replace('基本データ!$1:$1048576', '基本データ!$A:$N')
        if col == 'G':  # 店舗番号が未記入の行に #N/A を出さない(番号の間違いでは今までどおり出る)
            f = re.sub(r'>(VLOOKUP\(\$F\d+,.*?)</f>', rf'>IF($F{row}="","",\1)</f>', f)
        return f'<c r="{col}{row}"{untyped}>{f}</c>'
    if FIRST <= row <= LAST and col != 'A':
        return f'<c r="{col}{row}"{untyped}/>'
    return m[0]


src, dst = sys.argv[1:3]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
    book = zin.read('xl/workbook.xml').decode()
    rid = re.search(r'<sheet name="集金一覧表"[^>]*r:id="(\w+)"', book)[1]
    rels = zin.read('xl/_rels/workbook.xml.rels').decode()
    rel = next(r for r in re.findall(r'<Relationship [^>]*>', rels) if f'Id="{rid}"' in r)
    sheet = 'xl/' + re.search(r'Target="([^"]+)"', rel)[1]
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
