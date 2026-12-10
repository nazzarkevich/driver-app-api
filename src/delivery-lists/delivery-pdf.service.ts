import { Injectable } from '@nestjs/common';
import PDFDocument = require('pdfkit');
import { join } from 'path';
import { DeliveryParcel, DeliveryTotals } from './contracts';

export interface DeliveryPdfData {
  journey: {
    journeyNumber: string;
    departureDate: Date;
    startCountry: { isoCode: string; name: string };
    endCountry: { isoCode: string; name: string };
  };
  sections: (DeliveryTotals & {
    name: string;
    responsible: { name: string } | null;
    parcels: DeliveryParcel[];
  })[];
}
@Injectable()
export class DeliveryPdfService {
  async render(data: DeliveryPdfData): Promise<Buffer> {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 36,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    const result = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    try {
      doc.registerFont(
        'Regular',
        join(__dirname, 'fonts/NotoSans-Regular.ttf'),
      );
      doc.registerFont('Bold', join(__dirname, 'fonts/NotoSans-Bold.ttf'));
      doc.info.Title = `Рейс ${data.journey.journeyNumber} - Списки доставки`;
      const widths = [32, 180, 245, 85, 40, 70, doc.page.width - 72 - 652];
      const headers = [
        '№',
        'Одержувач',
        'Адреса',
        'Область',
        'Місць',
        'Вага',
        'До сплати',
      ];
      const bottom = doc.page.height - 48;
      let y = 36;
      let first = true;
      const names = {
        UA: 'Україна',
        GB: 'Велика Британія',
        UK: 'Велика Британія',
      };
      const country = (value: { isoCode: string; name: string }) =>
        names[value.isoCode] ?? value.name;
      const money = (value: string, currency: string) =>
        `${Number(value).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
      const wrap = (text: string, width: number) => {
        const lines: string[] = [];
        for (const paragraph of String(text).split('\n')) {
          let line = '';
          for (const word of paragraph.split(/\s+/)) {
            if (
              doc.widthOfString(`${line}${line ? ' ' : ''}${word}`) <= width
            ) {
              line += `${line ? ' ' : ''}${word}`;
              continue;
            }
            if (line) {
              lines.push(line);
              line = '';
            }
            for (const char of word) {
              if (line && doc.widthOfString(line + char) > width) {
                lines.push(line);
                line = '';
              }
              line += char;
            }
          }
          lines.push(line);
        }
        return lines;
      };
      for (const section of data.sections) {
        const page = () => {
          if (!first) doc.addPage();
          first = false;
          doc
            .save()
            .rect(0, 0, doc.page.width, doc.page.height)
            .fill('#ffffff')
            .restore();
          y = 36;
          doc
            .font('Bold')
            .fontSize(14)
            .fillColor('#24334b')
            .text(`Рейс ${data.journey.journeyNumber}`, 36, y, {
              lineBreak: false,
            });
          y += 24;
          doc
            .font('Regular')
            .fontSize(9)
            .text(
              `${country(data.journey.startCountry)} - ${country(data.journey.endCountry)} · ${new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv' }).format(data.journey.departureDate)}`,
              36,
              y,
              { lineBreak: false },
            );
          y += 22;
          doc.font('Bold').fontSize(12);
          const title = wrap(section.name, doc.page.width - 72);
          for (const line of title) {
            doc.text(line, 36, y, { lineBreak: false });
            y += 17;
          }
          doc.font('Regular').fontSize(9);
          const responsible = wrap(
            `Відповідальний: ${section.responsible?.name ?? 'Не призначено'}`,
            doc.page.width - 72,
          );
          for (const line of responsible) {
            doc.text(line, 36, y, { lineBreak: false });
            y += 13;
          }
          y += 8;
          doc
            .save()
            .rect(36, y, doc.page.width - 72, 25)
            .fill('#eaf1fb')
            .restore();
          let x = 36;
          doc.font('Bold').fontSize(8);
          headers.forEach((header, index) => {
            doc.text(header, x + 4, y + 6, {
              width: widths[index] - 8,
              lineBreak: false,
            });
            x += widths[index];
          });
          y += 30;
          doc.font('Regular').fontSize(9);
        };
        page();
        for (const [index, parcel] of section.parcels.entries()) {
          const due =
            parcel.paymentStatus === 'Paid'
              ? 'Оплачено'
              : parcel.outstandingAmount === null || !parcel.currency
                ? 'Невідомо'
                : money(parcel.outstandingAmount, parcel.currency);
          const values = [
            String(index + 1),
            `${parcel.recipientName}\n${parcel.recipientPhone ?? ''}\n${parcel.trackingNumber}`,
            parcel.address,
            parcel.region ?? '-',
            String(parcel.places),
            parcel.weightKg === null
              ? 'Невідомо'
              : `${parcel.weightKg.toLocaleString('uk-UA')} кг`,
            due,
          ];
          const cells = values.map((value, col) =>
            wrap(value, widths[col] - 8),
          );
          const lineCount = Math.max(...cells.map((lines) => lines.length));
          let offset = 0;
          while (offset < lineCount) {
            let available = Math.floor((bottom - y - 12) / 13);
            if (available < 1) {
              page();
              available = Math.floor((bottom - y - 12) / 13);
            }
            const take = Math.min(available, lineCount - offset);
            let x = 36;
            cells.forEach((lines, col) => {
              lines
                .slice(offset, offset + take)
                .forEach((line, row) =>
                  doc.text(line, x + 4, y + 4 + row * 13, { lineBreak: false }),
                );
              x += widths[col];
            });
            y += take * 13 + 12;
            doc
              .save()
              .strokeColor('#dbe5f2')
              .moveTo(36, y - 4)
              .lineTo(doc.page.width - 36, y - 4)
              .stroke()
              .restore();
            offset += take;
          }
        }
        doc.font('Regular').fontSize(9);
        const summary = `Посилок: ${section.parcelCount} · Місць: ${section.places} · Вага: ${section.weightKg === null ? 'Невідомо' : `${section.weightKg.toLocaleString('uk-UA')} кг`}${section.outstanding.map((value) => ` · ${money(value.amount, value.currency)}`).join('')}${section.hasUnknownBalance ? ' · Частина сум невідома' : ''}`;
        for (const line of wrap(summary, doc.page.width - 72)) {
          if (y + 20 > bottom) page();
          doc.text(line, 36, y + 6, { lineBreak: false });
          y += 16;
        }
      }
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const bottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc
          .font('Regular')
          .fontSize(8)
          .fillColor('#5d6d86')
          .text(
            `Сторінка ${i + 1} з ${range.count}`,
            36,
            doc.page.height - 30,
            { width: doc.page.width - 72, align: 'right', lineBreak: false },
          );
        doc.page.margins.bottom = bottomMargin;
      }
      doc.end();
    } catch (error) {
      doc.destroy(error);
    }
    return result;
  }
}
