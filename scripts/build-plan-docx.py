#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""两遍渲染：先出 PDF 定位每个标题所在页，再回填目录页码。"""
import json
import re
import subprocess
import sys
import os

MD = sys.argv[1]
OUT = sys.argv[2]
CONVERTER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'md2docx-full.py')
WORK = '/tmp/pagemap-work'
PAGEMAP = os.path.join(WORK, 'pagemap.json')


def headings(md_path):
    items = []
    with open(md_path, encoding='utf-8') as f:
        for ln in f:
            m = re.match(r'^(#{2,3})\s+(.*)$', ln.strip())
            if m:
                items.append((len(m.group(1)), m.group(2).strip()))
    return items


def norm(s):
    # 标题里的反引号/加粗标记在 docx 里是样式而非字符，PDF 文本里不会出现，比对时先剥掉
    return re.sub(r'\s+', '', s.replace('`', '').replace('**', ''))


def pdf_pages_text(pdf):
    out = subprocess.run(['pdfinfo', pdf], capture_output=True, text=True).stdout
    pages = int(re.search(r'Pages:\s+(\d+)', out).group(1))
    texts = {}
    for p in range(1, pages + 1):
        r = subprocess.run(['pdftotext', '-f', str(p), '-l', str(p), '-layout', pdf, '-'],
                           capture_output=True, text=True)
        texts[p] = norm(r.stdout)
    return texts


def build_map(pdf, items):
    texts = pdf_pages_text(pdf)
    # 目录页本身含有全部标题文字，会让所有条目都命中同一页。
    # 找最后一个目录页（前 4 页内含"目录"字样者），从它的下一页开始定位正文标题。
    toc_pages = [p for p in range(1, min(5, len(texts) + 1)) if '目录' in texts[p]]
    cursor = (max(toc_pages) + 1) if toc_pages else 1
    mapping = {}
    for level, text in items:
        key = norm(text)
        found = None
        for p in range(cursor, len(texts) + 1):
            if key and key in texts[p]:
                found = p
                break
        if found:
            mapping[text] = found
            cursor = found
    return mapping


def main():
    os.makedirs(WORK, exist_ok=True)
    items = headings(MD)

    # pass 1：无页码
    if os.path.exists(PAGEMAP):
        os.remove(PAGEMAP)
    subprocess.run([sys.executable, CONVERTER, MD, OUT], check=True)
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', WORK, OUT],
                   check=True, capture_output=True)
    pdf1 = os.path.join(WORK, os.path.basename(OUT).replace('.docx', '.pdf'))
    mapping = build_map(pdf1, items)
    with open(PAGEMAP, 'w', encoding='utf-8') as f:
        json.dump(mapping, f, ensure_ascii=False)

    # pass 2：带页码
    subprocess.run([sys.executable, CONVERTER, MD, OUT], check=True)
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', WORK, OUT],
                   check=True, capture_output=True)
    pdf2 = os.path.join(WORK, os.path.basename(OUT).replace('.docx', '.pdf'))
    mapping2 = build_map(pdf2, items)

    # 校验页码是否稳定
    drift = [(k, mapping.get(k), mapping2.get(k)) for k in mapping
             if mapping.get(k) != mapping2.get(k)]
    print('标题总数:', len(items), '| 定位成功:', len(mapping), '| 页码漂移:', len(drift))
    for k, a, b in drift:
        print('  漂移:', k, a, '→', b)

    if drift:
        # 用第二遍的结果再刷一次，通常一轮就稳定
        with open(PAGEMAP, 'w', encoding='utf-8') as f:
            json.dump(mapping2, f, ensure_ascii=False)
        subprocess.run([sys.executable, CONVERTER, MD, OUT], check=True)
        print('已按第二遍页码重出一次。')


if __name__ == '__main__':
    main()
