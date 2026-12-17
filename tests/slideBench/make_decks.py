# Makes the made-up exposure decks of the slide benchmark: python tests/slideBench/make_decks.py
# Every bank, name and figure here is invented. D = practice, L = locked (the reader is never
# changed for a miss found in an L deck).
import os
from pptx import Presentation
from pptx.util import Inches
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'decks')

def deck(name, slides):
    p = Presentation()
    for s in slides:
        sl = p.slides.add_slide(p.slide_layouts[5])
        sl.shapes.title.text = s['title']
        y = 1.4
        for t in s.get('tables', []):
            tb = sl.shapes.add_table(len(t), len(t[0]), Inches(0.5), Inches(y), Inches(9), Inches(0.3 * len(t))).table
            for i, r in enumerate(t):
                for j, c in enumerate(r): tb.cell(i, j).text = c
            y += 0.45 * len(t) + 0.3
        for x in s.get('text', []):
            b = sl.shapes.add_textbox(Inches(0.5), Inches(y), Inches(9), Inches(0.4)); b.text_frame.text = x; y += 0.45
    p.save(os.path.join(OUT, name + '.pptx'))

deck('D1', [dict(title='Capital Market Exposure as on 31 August 2026', tables=[[['Particulars', 'Amount (Rs. crore)'], ['Net worth', '9,450.50'], ['Direct capital market exposure', '812.25'], ['Aggregate capital market exposure', '1,604.00'], ['IPO investments made in FY 2026-27', '96.40'], ['IPO investments outstanding', '71.15']]])])
deck('D2', [dict(title='CME position as on 31 August 2026 (Rs. in crore)', tables=[[['Sr. No.', 'Particulars', 'Direct CME', 'Aggregate CME'], ['1', 'Limit', '20% of net worth', '40% of net worth'], ['2', 'Equity shares', '410.00', '410.00'], ['3', 'Advances against shares', '', '655.00'], ['', 'Total', '410.00', '1,065.00']]], text=['Net worth as on 31 March 2026: Rs. 7,300.00 crore'])])
deck('D3', [dict(title='CME position as on 31 August 2026', tables=[[['Sr. No.', 'Particulars', 'Direct', 'Aggregate'], ['1', 'Regulatory limit', '20% of net worth', '40% of net worth'], ['2', 'Utilised', '', ''], ['', 'Total', '', '']]], text=['Net worth as on 31 March 2026 is Rs. 7,300.00 crore'])])
deck('D4', [dict(title='IPO book', tables=[[['Sr', 'Industry', 'Outstanding (Rs. crore)', 'No. of holdings'], ['1', 'Textiles', '22.50', '2'], ['2', 'Logistics', '14.00', '1']], [['Business group', 'Outstanding (Rs. crore)'], ['Group K', '11.00']]], text=['Position as on 15 September 2026'])])
deck('D5', [dict(title='Exposure summary - Sep 2026', tables=[[['Item', 'Limit', 'Utilisation', 'Headroom'], ['Direct capital market exposure', 'Rs. 1,400 crore', 'Rs. 905 crore', 'Rs. 495 crore'], ['Aggregate capital market exposure', 'Rs. 2,800 crore', 'Rs. 1,310 crore', 'Rs. 1,490 crore']]])])
deck('D6', [dict(title='Exposure figures as on 31 August 2026', tables=[[['Item', 'Amount'], ['Net worth', '9,450.50'], ['Direct capital market exposure', '812.25']]])])

deck('L1', [dict(title='Treasury Mid Office: monthly exposure note', text=['Position as at 30 June 2026', 'All amounts are in Rs. crore'], tables=[[['Head', 'Actual'], ['Net worth of the Bank', '11,020.75'], ['Direct capital market exposure (equity, funds)', '1,145.10'], ['Aggregate capital market exposure', '2,260.00'], ['IPO book outstanding', '133.80']]])])
deck('L2', [dict(title='Capital market exposure as on June 30, 2026', text=['Amounts in Rs. crore', 'Networth as on March 31, 2026 was Rs. 5,612.40 crore'], tables=[[['S.No', 'Category', 'Direct exposure', 'Aggregate exposure'], ['', 'Ceiling', '20% of net worth', '40% of net worth'], ['a', 'Investments', '288.00', '288.00'], ['b', 'Loans to brokers', '', '350.50'], ['', 'Grand total', '288.00', '638.50']]])])
deck('L3', [dict(title='Capital market exposure as on June 30, 2026', tables=[[['S.No', 'Category', 'Direct exposure', 'Aggregate exposure'], ['', 'Ceiling', '20% of net worth', '40% of net worth'], ['a', 'Investments', '288.00', '288.00'], ['b', 'Loans to brokers', '', '350.50']]], text=['Figures in Rs. lakh'])])
deck('L4', [dict(title='Summary', tables=[[['Item', 'Value (Rs. lakh)'], ['Net worth', '5,61,240'], ['IPO investments made in FY 2026-27', '8,050']]], text=['As on 30.06.2026']), dict(title='Holdings by issuer', tables=[[['Sr. No.', 'Issuer', 'Outstanding (Rs. lakh)', 'Shares held'], ['1', 'Example Foods Limited', '1,200', '3,50,000']]])])
deck('L5', [dict(title='Exposure summary as on 30 June 2026', tables=[[['Exposure', 'Permitted', 'Used', 'Available'], ['Direct capital market exposure', 'Rs. 1,122 crore', 'Nil', 'Rs. 1,122 crore'], ['Aggregate capital market exposure', 'Rs. 2,245 crore', 'Rs. 640.5 crore', 'Rs. 1,604.5 crore']]])])
