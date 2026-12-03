#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""md → docx（完整方案版）：标题黑体、正文宋体、表格固定列宽、目录页、页码。"""
import re
import sys
import os
import json
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SRC = sys.argv[1]
DST = sys.argv[2]

BODY_FONT = '宋体'
HEAD_FONT = '黑体'
NAVY = RGBColor(0x1C, 0x3F, 0x81)
GREY = RGBColor(0x55, 0x55, 0x55)


def set_font(run, name, size=None, bold=None, color=None):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts')
        rpr.append(rfonts)
    rfonts.set(qn('w:eastAsia'), name)
    rfonts.set(qn('w:ascii'), 'Times New Roman' if name == BODY_FONT else name)
    rfonts.set(qn('w:hAnsi'), 'Times New Roman' if name == BODY_FONT else name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color


def add_runs(par, text, font, size, bold=False, color=None):
    tokens = re.split(r'(\*\*.+?\*\*|`.+?`)', text)
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith('**') and tok.endswith('**') and len(tok) > 4:
            set_font(par.add_run(tok[2:-2]), font, size, True, color)
        elif tok.startswith('`') and tok.endswith('`') and len(tok) > 2:
            set_font(par.add_run(tok[1:-1]), 'Consolas', max(size - 0.5, 7), bold, color)
        else:
            set_font(par.add_run(tok), font, size, bold, color)


def style_doc(doc):
    normal = doc.styles['Normal']
    normal.font.name = BODY_FONT
    normal.font.size = Pt(10.5)
    normal.element.rPr.rFonts.set(qn('w:eastAsia'), BODY_FONT)
    pf = normal.paragraph_format
    pf.line_spacing = 1.45
    pf.space_before = Pt(0)
    pf.space_after = Pt(3)


def add_page_number_footer(doc):
    for section in doc.sections:
        footer = section.footer
        p = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run()
        set_font(run, BODY_FONT, 9, False, GREY)
        fld = OxmlElement('w:fldSimple')
        fld.set(qn('w:instr'), 'PAGE')
        r = OxmlElement('w:r')
        t = OxmlElement('w:t')
        t.text = '1'
        r.append(t)
        fld.append(r)
        p._p.append(fld)


def add_table(doc, rows):
    header = rows[0]
    body = rows[1:]
    ncols = len(header)
    fs = 9 if ncols <= 5 else 8.5
    table = doc.add_table(rows=1, cols=ncols)
    table.style = 'Table Grid'
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True

    TOTAL_CM, MIN_CM = 15.2, 2.1
    raw = []
    for c in range(ncols):
        longest = max([len(r[c]) if c < len(r) else 0 for r in rows] + [4])
        raw.append(max(min(longest, 80), 5) ** 0.75)
    if MIN_CM * ncols >= TOTAL_CM:
        widths_cm = [TOTAL_CM / ncols] * ncols
    else:
        fixed, free = {}, list(range(ncols))
        while True:
            pool = TOTAL_CM - MIN_CM * len(fixed)
            s = sum(raw[i] for i in free)
            cand = {i: pool * raw[i] / s for i in free}
            small = [i for i in free if cand[i] < MIN_CM]
            if not small:
                widths_cm = [fixed.get(i, cand.get(i, MIN_CM)) for i in range(ncols)]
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
        p.paragraph_format.line_spacing = 1.1
        p.paragraph_format.space_after = Pt(0)
        add_runs(p, cell_text.strip(), HEAD_FONT, fs, True, NAVY)
    for row in body:
        cells = table.add_row().cells
        for i, cell_text in enumerate(row[:ncols]):
            cells[i].text = ''
            p = cells[i].paragraphs[0]
            p.paragraph_format.line_spacing = 1.1
            p.paragraph_format.space_after = Pt(0)
            txt = cell_text.strip()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if txt in ('✓', '✗', '—', '-') else WD_ALIGN_PARAGRAPH.LEFT
            add_runs(p, txt, BODY_FONT, fs, False)
    for i, col in enumerate(table.columns):
        col.width = widths[i]
    for row in table.rows:
        for i, cell in enumerate(row.cells):
            cell.width = widths[i]
    tblPr = table._tbl.tblPr
    tblPr.append(tblPr.makeelement(qn('w:tblLayout'), {qn('w:type'): 'fixed'}))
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

    # 预扫标题，生成目录
    toc = []
    for ln in lines:
        m = re.match(r'^(#{2,3})\s+(.*)$', ln.strip())
        if m:
            toc.append((len(m.group(1)), m.group(2).strip()))

    doc = Document()
    style_doc(doc)
    sec = doc.sections[0]
    sec.top_margin = Cm(2.4)
    sec.bottom_margin = Cm(2.2)
    sec.left_margin = Cm(2.8)
    sec.right_margin = Cm(2.8)

    # ── 封面 ──
    for _ in range(3):
        doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_runs(p, '保理热讯站', HEAD_FONT, 26, True, NAVY)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(10)
    add_runs(p, '管理员账号管理模式与全站功能更新方案', HEAD_FONT, 17, True, NAVY)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    add_runs(p, 'v2.0 完整版', HEAD_FONT, 11, False, GREY)
    for _ in range(7):
        doc.add_paragraph()
    for line in ['编制日期　2026 年 12 月 3 日',
                 '适用项目　factoring-hot-news（保理与供应链金融资讯站）',
                 '文档性质　技术方案 · 可直接作为开发任务书']:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.line_spacing = 1.8
        add_runs(p, line, BODY_FONT, 10.5, False, GREY)
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)

    # ── 目录 ──
    pagemap = {}
    pm_path = '/tmp/pagemap-work/pagemap.json'
    if os.path.exists(pm_path):
        with open(pm_path, encoding='utf-8') as f:
            pagemap = json.load(f)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(14)
    add_runs(p, '目　录', HEAD_FONT, 16, True, NAVY)
    for level, text in toc:
        p = doc.add_paragraph()
        p.paragraph_format.line_spacing = 1.35
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.tab_stops.add_tab_stop(
            Cm(15.3), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS)
        if level == 2:
            p.paragraph_format.space_before = Pt(5)
            add_runs(p, text, HEAD_FONT, 10.5, True, NAVY)
        else:
            p.paragraph_format.left_indent = Cm(0.9)
            add_runs(p, text, BODY_FONT, 9.5, False)
        page = pagemap.get(text)
        if page:
            set_font(p.add_run('\t' + str(page)), BODY_FONT, 9.5, False, GREY)
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)

    # ── 正文 ──
    i = 0
    in_code = False
    code_buf = []
    first_h1_skipped = False
    break_before = ('三、', '四、', '五、', '附录 A')

    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        if stripped.startswith('```'):
            if in_code:
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = Cm(0.5)
                p.paragraph_format.line_spacing = 1.1
                p.paragraph_format.space_before = Pt(4)
                p.paragraph_format.space_after = Pt(6)
                r = p.add_run('\n'.join(code_buf))
                set_font(r, 'Consolas', 8)
                in_code = False
                code_buf = []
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
        if re.fullmatch(r'-{3,}', stripped):
            i += 1
            continue

        m = re.match(r'^(#{1,4})\s+(.*)$', stripped)
        if m:
            level = len(m.group(1))
            text = m.group(2).strip()
            if level == 1:
                if first_h1_skipped:
                    p = doc.add_paragraph()
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    p.paragraph_format.space_before = Pt(8)
                    p.paragraph_format.space_after = Pt(14)
                    add_runs(p, text, HEAD_FONT, 18, True, NAVY)
                first_h1_skipped = True
            else:
                need_break = level == 2 and any(text.startswith(k) for k in break_before)
                if need_break:
                    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
                size = {2: 14, 3: 11.5, 4: 11}[level]
                p = doc.add_paragraph()
                p.paragraph_format.space_before = Pt(13 if level == 2 else 9)
                p.paragraph_format.space_after = Pt(5)
                p.paragraph_format.keep_with_next = True
                add_runs(p, text, HEAD_FONT, size, True, NAVY)
            i += 1
            continue

        if stripped.startswith('|') and i + 1 < len(lines) and is_sep(lines[i + 1]):
            rows = [split_row(stripped)]
            i += 2
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(split_row(lines[i]))
                i += 1
            add_table(doc, rows)
            continue

        if stripped.startswith('>'):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.5)
            p.paragraph_format.space_before = Pt(3)
            add_runs(p, stripped.lstrip('> ').strip(), BODY_FONT, 9.5, False, GREY)
            i += 1
            continue

        if re.match(r'^- \[ \]\s+', stripped):
            text = re.sub(r'^- \[ \]\s+', '', stripped)
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.85)
            p.paragraph_format.first_line_indent = Cm(-0.45)
            p.paragraph_format.space_after = Pt(2)
            add_runs(p, '□ ', BODY_FONT, 10.5)
            add_runs(p, text, BODY_FONT, 10.5)
            i += 1
            continue

        m = re.match(r'^(\d+)\.\s+(.*)$', stripped)
        if m:
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.8)
            p.paragraph_format.first_line_indent = Cm(-0.4)
            add_runs(p, f"{m.group(1)}. ", BODY_FONT, 10.5)
            add_runs(p, m.group(2), BODY_FONT, 10.5)
            i += 1
            continue

        if re.match(r'^[-*]\s+', stripped):
            text = re.sub(r'^[-*]\s+', '', stripped)
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.8)
            p.paragraph_format.first_line_indent = Cm(-0.4)
            add_runs(p, '· ', BODY_FONT, 10.5)
            add_runs(p, text, BODY_FONT, 10.5)
            i += 1
            continue

        p = doc.add_paragraph()
        p.paragraph_format.first_line_indent = Cm(0.74)
        add_runs(p, stripped, BODY_FONT, 10.5)
        i += 1

    add_page_number_footer(doc)
    doc.save(DST)
    print('saved:', DST, '| 目录条目:', len(toc))


if __name__ == '__main__':
    main()
