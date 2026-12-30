import AdmZip from "adm-zip";

export const officeZip = (entries) => {
  const zip = new AdmZip();
  for (const [name, text] of Object.entries(entries)) zip.addFile(name, Buffer.from(text));
  return zip.toBuffer();
};

export const docxBomb = () => officeZip({ "word/document.xml": "<w:p/>".repeat(1_000_000) });
export const pptxBomb = () => officeZip({ "ppt/slides/slide1.xml": "<a:t/>".repeat(1_500_000) });
export const xlsxBomb = () => officeZip({ "xl/worksheets/sheet1.xml": "<c/>".repeat(5_000_000) });
