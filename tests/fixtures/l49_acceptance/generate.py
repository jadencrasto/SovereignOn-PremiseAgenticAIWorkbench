"""Generate the five synthetic fixtures into a new directory."""

import argparse
from datetime import datetime, timezone
from pathlib import Path

import pymupdf
from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont

EQUIPMENT = "P-501"
COMPANY = "Meridian Process Systems (fictional)"
UNIT = "Cooling Water Transfer Unit"
DATE = "2026-03-18"


def specification(output):
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_textbox(
            pymupdf.Rect(40, 40, 555, 250),
            f"{COMPANY} | {UNIT}\n"
            f"{EQUIPMENT} Technical Equipment Specification | document revision S1\n"
            f"{EQUIPMENT} normal operating pressure is 8 bar.\n"
            "The normal operating temperature range is 10 to 50 degrees Celsius.\n"
            f"{EQUIPMENT} inspection interval is 30 days.\n"
            "Inspect the seal housing and record any visible residue during each inspection.",
            fontsize=11,
        )
        page = pdf.new_page()
        x, y = (40, 270, 405), (55, 85, 115, 145, 175)
        for edge in x:
            page.draw_line((edge, y[0]), (edge, y[-1]))
        for edge in y:
            page.draw_line((x[0], edge), (x[-1], edge))
        for row, values in enumerate((
            ("Parameter", "Specification"),
            ("Rated operating pressure", "9 bar"),
            ("Maximum allowable operating pressure", "12 bar"),
            ("Normal operating temperature range", "10 to 50 degrees Celsius"),
        )):
            for column, value in enumerate(values):
                page.insert_text((x[column] + 4, y[row] + 18), value, fontsize=10)
        pdf.save(output / "P501_Technical_Specification.pdf", deflate=True, no_new_id=True)


def procedure(output):
    document = Document()
    document.core_properties.created = document.core_properties.modified = datetime(2026, 3, 18, tzinfo=timezone.utc)
    for text in (
        f"{EQUIPMENT} normal operating temperature is 122 °F.",
        f"{COMPANY} | {UNIT} | {EQUIPMENT} Maintenance Procedure | document revision M1",
        f"{EQUIPMENT} inspection interval is 45 days.",
        "Record seal-housing condition and any residue. An observation alone does not confirm a seal failure.",
        "Check the lubrication record and use the approved lubricant identified in the fictional maintenance record.",
        "Escalate persistent residue or abnormal readings for qualified review before diagnosing a fault.",
    ):
        document.add_paragraph(text)
    table = document.add_table(rows=0, cols=2)
    for item, instruction in (
        ("Check", "Record"),
        ("Lubrication", "Date and lubricant record reference"),
        ("Seal housing", "Visible residue, location and repeat observation"),
    ):
        row = table.add_row()
        row.cells[0].text, row.cells[1].text = item, instruction
    document.save(output / "P501_Maintenance_Procedure.docx")


def register(output):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Operating Register"
    for row in (
        ("Date", "Equipment", "Pressure (bar)", "Temperature (°C)", "Condition", "Operator note"),
        (DATE, EQUIPMENT, 8, 53, "Normal", "Steady-load sample flagged for review"),
        ("2026-03-17", EQUIPMENT, None, None, "Stopped", "No measurement taken"),
        ("2026-03-16", EQUIPMENT, None, None, "Standby", "No measurement taken"),
    ):
        sheet.append(row)
    workbook.save(output / "P501_Operating_Register.xlsx")


def shift_log(output):
    (output / "P501_Shift_Log.txt").write_text(
        f"{COMPANY} | {UNIT}\n"
        f"{DATE} | {EQUIPMENT} | Shift A maintenance log\n"
        "Observation: light residue was visible around the seal housing.\n"
        "Reported anomaly: the operator flagged the steady-load temperature reading for review.\n"
        "The residue observation does not establish a confirmed seal failure.\n",
        encoding="utf-8", newline="\n",
    )


def illustration(output):
    image = Image.new("RGB", (720, 420), "#edf1f3")
    draw = ImageDraw.Draw(image)
    draw.text((24, 22), f"{EQUIPMENT} | Cooling Water Transfer Unit",
              fill="#173244", font=ImageFont.load_default(size=25))
    draw.text((24, 56), "Synthetic condition illustration - Meridian Process Systems",
              fill="#314d5c", font=ImageFont.load_default(size=17))
    draw.rounded_rectangle((63, 328, 654, 363), radius=7, fill="#58636b")
    draw.rounded_rectangle((84, 187, 266, 298), radius=20, fill="#396f8e", outline="#173244", width=4)
    for x in range(105, 240, 20):
        draw.line((x, 197, x, 288), fill="#25536f", width=4)
    draw.rectangle((259, 223, 401, 268), fill="#82949c", outline="#435862", width=4)
    draw.ellipse((372, 175, 535, 312), fill="#3b837f", outline="#1f5254", width=5)
    draw.rounded_rectangle((482, 126, 638, 168), radius=9, fill="#3b837f", outline="#1f5254", width=5)
    draw.rectangle((482, 159, 521, 205), fill="#3b837f")
    draw.ellipse((361, 217, 418, 276), fill="#657d86", outline="#344d59", width=4)
    draw.ellipse((386, 279, 407, 290), fill="#9a572b")
    draw.line((395, 286, 430, 316, 563, 316), fill="#713e1e", width=2)
    draw.text((469, 294), "Visible mark", fill="#713e1e", font=ImageFont.load_default(size=16))
    draw.text((120, 307), "Motor", fill="#173244", font=ImageFont.load_default(size=17))
    draw.text((25, 379), "Illustration only. The mark does not identify a fault.",
              fill="#314d5c", font=ImageFont.load_default(size=17))
    image.save(output / "P501_Equipment_Condition.png")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New output directory")
    output = parser.parse_args().output
    output.mkdir()  # Refuse to overwrite any previously generated dataset.
    for generate in (specification, procedure, register, shift_log, illustration):
        generate(output)


if __name__ == "__main__":
    main()
