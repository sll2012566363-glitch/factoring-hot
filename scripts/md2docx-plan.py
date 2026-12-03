#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 docs/admin-and-update-plan.md 转成 docx（正文宋体、标题黑体、表格带框线）。"""
import re
import sys
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn

SRC = sys.argv[1]
DST = sys.argv[2]

BODY_FONT = '宋体'
HEAD_FONT = '黑体'
NAVY = RGBColor(0x1C, 0x3F, 0x81)


def set_font(run, name, size=None, bold=None, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn('w:eastAsia'), name)
    run._element.rPr.rFonts.set(qn('w:ascii'), 'Times New Roman' if name == BODY_FONT else name)
    run._element.rPr.rFonts.set(qn('w:hAnsi'), 'Times New Roman' if name == BODY_FONT else name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color


def add_runs(par, text, font, size, bold=False, color=None):
    """处理 **加粗** 与 `代码`，其余原样。"""
    tokens = re.split(r'(\*\*.+?\*\*|`.+?`)', text)
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith('**') and tok.endswith('**'):
            set_font(par.add_run(tok[2:-2]), font, size, True, color)
        elif tok.startswith('`') and tok.endswith('`'):
            r = par.add_run(tok[1:-1])
            set_font(r, 'Consolas', size - 0.5, bold, color)
        else:
            set_font(par.add_run(tok), font, size, bold, color)


def style_doc(doc):
    normal = doc.styles['Normal']
    normal.font.name = BODY_FONT
    normal.font.size = Pt(10.5)
    normal.element.rPr.rFonts.set(qn('w:eastAsia'), BODY_FONT)
    pf = normal.paragraph_format
    pf.line_spacing = 1.5
    pf.space_before = Pt(0)
    pf.space_after = Pt(3)
    for section in doc.sections:
        section.top_margin = Cm(2.54)
        section.bottom_margin = Cm(2.54)
        section.left_margin = Cm(3.0)
        section.right_margin = Cm(3.0)


def add_table(doc, rows):
    header = rows[0]
    body = rows[1:]
    ncols = len(header)
    fs = 9 if ncols <= 5 else 8.5
    table = doc.add_table(rows=1, cols=ncols)
    table.style = 'Table Grid'
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    # 按内容长度分配列宽（总宽约 15cm），每列不少于 1.5cm，余量按比例再分配
    TOTAL_CM = 15.0
    MIN_CM = 2.0
    raw = []
    for c in range(ncols):
        longest = max([len(r[c]) if c < len(r) else 0 for r in rows] + [4])
        raw.append(max(min(longest, 80), 5) ** 0.75)
    if MIN_CM * ncols >= TOTAL_CM:
        widths_cm = [TOTAL_CM / ncols] * ncols
    else:
        fixed = {}
        free = list(range(ncols))
        while True:
            pool = TOTAL_CM - MIN_CM * len(fixed)
            s = sum(raw[i] for i in free)
            cand = {i: pool * raw[i] / s for i in free}
            small = [i for i in free if cand[i] < MIN_CM]
            if not small:
                widths_cm = [0.0] * ncols
                for i, v in fixed.items():
                    widths_cm[i] = v
                for i in free:
                    widths_cm[i] = cand[i]
                break
            for i in small:
                fixed[i] = MIN_CM
                free.remove(i)
            if not free:
                widths_cm = [MIN_CM] * ncols
                break
    widths = [Cm(v) for v in widths_cm]
    hdr = table.rows[0].cells
    for i, cell_text in enumerate(header):
        hdr[i].text = ''
        p = hdr[i].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.line_spacing = 1.15
        p.paragraph_format.space_after = Pt(0)
        add_runs(p, cell_text.strip(), HEAD_FONT, fs, True, NAVY)
    for row in body:
        cells = table.add_row().cells
        for i, cell_text in enumerate(row[:ncols]):
            cells[i].text = ''
            p = cells[i].paragraphs[0]
            p.paragraph_format.line_spacing = 1.15
            p.paragraph_format.space_after = Pt(0)
            txt = cell_text.strip()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if txt in ('✓', '✗', '—', '-') else WD_ALIGN_PARAGRAPH.LEFT
            add_runs(p, txt, BODY_FONT, fs, False)
    for i, col in enumerate(table.columns):
        col.width = widths[i]
    for row in table.rows:
        for i, cell in enumerate(row.cells):
            cell.width = widths[i]
    # 强制固定布局，否则 Word/LibreOffice 会按内容重排，列宽设置失效
    tblPr = table._tbl.tblPr
    layout = tblPr.makeelement(qn('w:tblLayout'), {qn('w:type'): 'fixed'})
    tblPr.append(layout)
    # 跨页时表头重复、单行不被劈开
    for idx, row in enumerate(table.rows):
        trPr = row._tr.get_or_add_trPr()
        trPr.append(trPr.makeelement(qn('w:cantSplit'), {}))
        if idx == 0:
            trPr.append(trPr.makeelement(qn('w:tblHeader'), {}))
    doc.add_paragraph()


def split_row(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|'):
        s = s[:-1]
    return [c.replace('<br>', ' ') for c in s.split('|')]


def is_sep(line):
    return bool(re.fullmatch(r'\s*\|?[\s:\-|]+\|?\s*', line)) and '-' in line


def main():
    with open(SRC, encoding='utf-8') as f:
        lines = f.read().split('\n')

    doc = Document()
    style_doc(doc)

    i = 0
    in_code = False
    code_buf = []
    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        # 代码块
        if stripped.startswith('```'):
            if in_code:
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = Cm(0.6)
                p.paragraph_format.line_spacing = 1.15
                r = p.add_run('\n'.join(code_buf))
                set_font(r, 'Consolas', 8.5)
                code_buf = []
                in_code = False
            else:
                in_code = True
            i += 1
            continue
        if in_code:
            code_buf.append(raw)
            i += 1
            continue

        if not stripped:
            i += 1
            continue

        # 分隔线
        if re.fullmatch(r'-{3,}', stripped):
            i += 1
            continue

        # 标题
        m = re.match(r'^(#{1,4})\s+(.*)$', stripped)
        if m:
            level = len(m.group(1))
            text = m.group(2).strip()
            if level == 1:
                p = doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p.paragraph_format.space_before = Pt(0)
                p.paragraph_format.space_after = Pt(18)
                add_runs(p, text, HEAD_FONT, 18, True, NAVY)
            else:
                size = {2: 14, 3: 12, 4: 11}[level]
                p = doc.add_paragraph()
                p.paragraph_format.space_before = Pt(14 if level == 2 else 10)
                p.paragraph_format.space_after = Pt(6)
                p.paragraph_format.keep_with_next = True
                add_runs(p, text, HEAD_FONT, size, True, NAVY)
            i += 1
            continue

        # 表格
        if stripped.startswith('|') and i + 1 < len(lines) and is_sep(lines[i + 1]):
            rows = [split_row(stripped)]
            i += 2
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(split_row(lines[i]))
                i += 1
            add_table(doc, rows)
            continue

        # 引用
        if stripped.startswith('>'):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6)
            add_runs(p, stripped.lstrip('> ').strip(), BODY_FONT, 9.5, False, RGBColor(0x55, 0x55, 0x55))
            i += 1
            continue

        # 有序列表
        m = re.match(r'^(\d+)\.\s+(.*)$', stripped)
        if m:
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.75)
            p.paragraph_format.first_line_indent = Cm(-0.35)
            add_runs(p, f"{m.group(1)}. ", BODY_FONT, 10.5)
            add_runs(p, m.group(2), BODY_FONT, 10.5)
            i += 1
            continue

        # 无序列表
        if re.match(r'^[-*]\s+', stripped):
            text = re.sub(r'^[-*]\s+', '', stripped)
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.75)
            p.paragraph_format.first_line_indent = Cm(-0.35)
            add_runs(p, '· ', BODY_FONT, 10.5)
            add_runs(p, text, BODY_FONT, 10.5)
            i += 1
            continue

        # 普通段落
        p = doc.add_paragraph()
        p.paragraph_format.first_line_indent = Cm(0.74)
        add_runs(p, stripped, BODY_FONT, 10.5)
        i += 1

    doc.save(DST)
    print('saved:', DST)


if __name__ == '__main__':
    main()
